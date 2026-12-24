use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;

use super::db::Database;
use super::github;
use agentcity_core::discovery::{
    is_probably_binary, is_supported_extension, is_supported_filename, should_skip_dir,
    should_skip_file,
};
use agentcity_core::layout::{CitySnapshot, SourceTreeEntry};
use agentcity_core::parser;

pub mod cancellation;
pub mod git_fingerprint;
use git_fingerprint::GitFingerprint;
use cancellation::{is_cancelled, mark as mark_cancelled, track, Tracked};
pub(crate) mod process;
pub mod repo_place;

#[allow(dead_code)]
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AnalysisProgress {
    pub stage: String,
    pub progress: f64,
    pub message: String,
    pub error: Option<String>,
    pub completed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AnalyzeResult {
    pub success: bool,
    pub project_id: Option<String>,
    pub snapshot: Option<CitySnapshot>,
    pub error: Option<String>,
}

/// Where a GitHub repo is kept: `<folder>/<owner>/<repo>`. Nested rather than
/// `owner-repo`, which let `a-b/c` and `a/b-c` collide. Names are limited to
/// GitHub's character set so they can't climb out of the cache (`..`).
pub fn repo_cache_dir(owner: &str, repo: &str, for_download: bool) -> Result<PathBuf, String> {
    let valid = |name: &str| {
        !name.is_empty()
            && name != "."
            && name != ".."
            && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
    };
    if !valid(owner) || !valid(repo) {
        return Err(format!("Not a valid GitHub repository: {owner}/{repo}"));
    }
    repo_place::find(owner, repo, for_download)
}

/// One HTTP client policy: connect within 15s, finish within `total`, HTTP/1.1
/// for reliable macOS TLS/ALPN behaviour, so a stalled request can't leave an
/// analysis or GitHub login stuck.
pub fn http_client(total: std::time::Duration) -> reqwest::Client {
    reqwest::Client::builder()
        .http1_only()
        .user_agent("Agentcity-Desktop")
        .connect_timeout(std::time::Duration::from_secs(15))
        .timeout(total)
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
}

pub fn cancel_analysis(db: &Database, project_id: &str) -> Result<(), String> {
    mark_cancelled(project_id);
    // The repo cache (`repos/<owner>/<repo>`) is shared with other projects of
    // the same repo and the code viewer, so it is left alone. The archive
    // staging dir cleans itself up on failure (see `extract_tar_archive`).
    db.delete_project(project_id)
}

const UNDISPLAYABLE_FILE_CONTENT: &str = "[File content cannot be shown]";

fn relative_path(base_dir: &Path, path: &Path) -> String {
    path.strip_prefix(base_dir)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

fn report_progress(
    db: &Database,
    project_id: &str,
    progress: f64,
    stage: &str,
    message: &str,
    files_discovered: i64,
    files_parsed: i64,
) {
    if let Err(error) = db.update_project_progress(
        project_id,
        progress,
        stage,
        message,
        files_discovered,
        files_parsed,
    ) {
        log::warn!("Failed to store analysis progress: {}", error);
    }
}

fn fail_project(
    db: &Database,
    project_id: &str,
    message: impl Into<String>,
    files_discovered: i64,
    files_parsed: i64,
) -> AnalyzeResult {
    let message = message.into();
    log::error!("Analysis failed: {}", message);

    if let Err(error) = db.update_project_status(project_id, "FAILED", 0, 0, Some(&message)) {
        log::error!("Failed to store analysis failure: {}", error);
    }
    report_progress(
        db,
        project_id,
        100.0,
        "error",
        &message,
        files_discovered,
        files_parsed,
    );

    AnalyzeResult {
        success: false,
        project_id: Some(project_id.to_string()),
        snapshot: None,
        error: Some(message),
    }
}

/// Single-pass directory traversal optionally respecting `.gitignore` that collects both
/// parseable source file paths (skipping hidden dot-dirs) and the full
/// source-tree inventory (keeping dot-dirs like `.github` while skipping heavy
/// build/vendor directories and symlinks).
#[cfg(test)]
fn collect_dir_inventory(base_dir: &Path) -> (Vec<PathBuf>, Vec<SourceTreeEntry>) {
    collect_dir_inventory_with_options(base_dir, true)
}

pub(crate) fn collect_dir_inventory_with_options(
    base_dir: &Path,
    respect_gitignore: bool,
) -> (Vec<PathBuf>, Vec<SourceTreeEntry>) {
    let mut builder = ignore::WalkBuilder::new(base_dir);
    builder
        .hidden(false)
        .git_ignore(respect_gitignore)
        .git_global(false)
        .git_exclude(respect_gitignore)
        .require_git(false)
        .parents(false)
        .follow_links(false)
        .filter_entry(|entry| {
            if entry.depth() == 0 {
                return true;
            }
            // Never follow or emit symlinks (avoids cycles and outside-repo reads).
            if entry.file_type().is_some_and(|ft| ft.is_symlink()) {
                return false;
            }
            // Heavy build/vendor folders stay visible as collapsed entries; skip their children.
            if let Some(parent_name) = entry
                .path()
                .parent()
                .and_then(|p| p.file_name())
                .and_then(|n| n.to_str())
            {
                if entry.depth() > 1 && should_skip_dir(parent_name) {
                    return false;
                }
            }
            true
        });

    // Every folder is a slow round trip on Windows, so all threads read them.
    let found = std::sync::Mutex::new((Vec::new(), Vec::new()));
    builder.build_parallel().run(|| {
        Box::new(|entry| {
            if let Some((source_file, entry)) = entry.ok().and_then(|entry| inventory_entry(base_dir, &entry)) {
                let mut found = found.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
                found.0.extend(source_file);
                found.1.push(entry);
            }
            ignore::WalkState::Continue
        })
    });
    let (mut source_files, mut entries) = found.into_inner().unwrap_or_else(|poisoned| poisoned.into_inner());
    source_files.sort();
    entries.sort_by(|a: &SourceTreeEntry, b| a.path.cmp(&b.path));
    (source_files, entries)
}

/// What the city keeps of one entry of a folder: the path to parse, if it is source, and its
/// place in the file tree. `None` for the folder itself, links and names that are not Unicode.
fn inventory_entry(base_dir: &Path, entry: &ignore::DirEntry) -> Option<(Option<PathBuf>, SourceTreeEntry)> {
    let file_type = entry.file_type().filter(|kind| entry.depth() > 0 && (kind.is_dir() || kind.is_file()))?;
    let path = entry.path();
    path.file_name()?.to_str()?;
    let parsed = file_type.is_file() && is_source(path);
    let relative = relative_path(base_dir, path);
    let source = (parsed && !in_hidden_folder(&relative)).then(|| path.to_path_buf());
    Some((source, SourceTreeEntry { path: relative, is_file: file_type.is_file(), parsed }))
}

fn is_source(path: &Path) -> bool {
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
    (is_supported_extension(ext) || is_supported_filename(name)) && !should_skip_file(path)
}

fn in_hidden_folder(relative: &str) -> bool {
    relative.rsplit_once('/').is_some_and(|(parent, _)| parent.starts_with('.') || parent.contains("/."))
}

/// Files bigger than this are kept in the city but not read (model weights,
/// databases, generated bundles), so one huge file can't exhaust memory.
const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;

fn is_tsconfig_name(name: &str) -> bool {
    name == "tsconfig.json"
        || name == "tsconfig.base.json"
        || (name.starts_with("tsconfig.") && name.ends_with(".json"))
        || name == "jsconfig.json"
}

fn read_source_text(path: &Path) -> Option<String> {
    let file = match std::fs::File::open(path) {
        Ok(f) => f,
        Err(e) => {
            log::warn!("Skipping {}: {}", path.display(), e);
            return None;
        }
    };
    if file.metadata().map(|m| m.len() > MAX_FILE_BYTES).unwrap_or(false) {
        return Some(UNDISPLAYABLE_FILE_CONTENT.to_string());
    }
    let mut bytes = Vec::new();
    if let Err(e) = std::io::Read::take(file, MAX_FILE_BYTES + 1).read_to_end(&mut bytes) {
        log::warn!("Skipping {}: {}", path.display(), e);
        return None;
    }
    Some(source_text(bytes))
}

fn source_text(bytes: Vec<u8>) -> String {
    if bytes.len() as u64 > MAX_FILE_BYTES || is_probably_binary(&bytes) {
        return UNDISPLAYABLE_FILE_CONTENT.to_string();
    }
    String::from_utf8(bytes).unwrap_or_else(|_| UNDISPLAYABLE_FILE_CONTENT.to_string())
}

/// A parsed file, and its text if it configures how others are resolved: true for a tsconfig,
/// false for a build.zig.zon.
type ParsedSource = (parser::ParsedFile, Option<(bool, String, String)>);

fn parse_source(parser: &mut parser::AnalysisParser, relative: String, content: String) -> ParsedSource {
    let parsed_file = parser.parse_file(&relative, &content);
    let name = relative.rsplit('/').next().unwrap_or(&relative);
    let extra_config = if is_tsconfig_name(name) {
        Some((true, relative, content))
    } else if name == "build.zig.zon" {
        Some((false, relative, content))
    } else {
        None
    };
    (parsed_file, extra_config)
}

/// Files that were parsed while the repository still downloaded, by their path in it.
type ParsedEarly = HashMap<String, ParsedSource>;

fn safe_archive_path(name: &str) -> Option<PathBuf> {
    let path = PathBuf::from(name);
    let mut components = path.components();
    components.next()?;

    let mut relative = PathBuf::new();
    for component in components {
        match component {
            std::path::Component::Normal(part) => relative.push(part),
            _ => return None,
        }
    }

    if relative.as_os_str().is_empty() {
        None
    } else {
        Some(relative)
    }
}

/// Caps on a downloaded repo archive, so a huge or malicious one (a gzip bomb,
/// lying size headers) can't exhaust memory or disk.
const MAX_ARCHIVE_BYTES: u64 = 1024 * 1024 * 1024;
const MAX_EXTRACTED_BYTES: u64 = 4 * 1024 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES: usize = 200_000;
/// Entries past this are truncated: they are far over `MAX_FILE_BYTES`, so
/// analysis never reads them anyway; they only need to exist in the tree.
const MAX_ENTRY_BYTES: u64 = 64 * 1024 * 1024;

/// A sibling path `<name>.<suffix>-<nanos>`. Unlike `with_extension`, keeps
/// dotted repo names (`next.js`) intact instead of replacing their last part.
fn sibling_temp_path(path: &Path, suffix: &str) -> PathBuf {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(format!(".{suffix}-{nanos}"));
    path.with_file_name(name)
}

/// Unpacks a `.tar.gz` while it still arrives, and returns the commit it was made from, which
/// git names in the first entry, and its source files parsed.
fn extract_tar_archive(reader: impl Read, destination: &Path) -> Result<(Option<String>, ParsedEarly), String> {
    // Extract next to the destination, then swap it in, so readers never see a
    // half-written repo and a failed extraction leaves the old cache intact.
    let staging = sibling_temp_path(destination, "extract");
    let result = extract_into(reader, &staging).and_then(|unpacked| {
        repo_place::check_replaceable(destination)?;
        if destination.exists() {
            let old = sibling_temp_path(destination, "old");
            std::fs::rename(destination, &old).map_err(|e| {
                format!("Failed to clear cached repo {}: {}", destination.display(), e)
            })?;
            // Seconds for a large repo on Windows, and nobody needs to wait for it.
            std::thread::spawn(move || std::fs::remove_dir_all(old));
        }
        std::fs::rename(&staging, destination)
            .map_err(|e| format!("Failed to move extracted repo into place: {}", e))?;
        Ok(unpacked)
    });
    if result.is_err() {
        let _ = std::fs::remove_dir_all(&staging);
    }
    result
}

/// Creating a file is slow on Windows, where each one is also scanned, so all threads write.
/// They parse too: it takes about as long as the download, which leaves them little to do.
fn extract_into(reader: impl Read, destination: &Path) -> Result<(Option<String>, ParsedEarly), String> {
    std::fs::create_dir_all(destination)
        .map_err(|e| format!("Failed to create repo cache {}: {}", destination.display(), e))?;

    let (files, waiting) = std::sync::mpsc::sync_channel::<(PathBuf, Vec<u8>)>(64);
    let waiting = std::sync::Mutex::new(waiting);
    let failed = AtomicBool::new(false);
    let write_waiting = || {
        let mut result = Ok(());
        let mut parser = parser::AnalysisParser::new();
        let mut parsed = Vec::new();
        loop {
            let next = waiting.lock().unwrap_or_else(|e| e.into_inner()).recv();
            let Ok((path, content)) = next else { return result.map(|()| parsed) };
            // After a failure the rest is only taken away, so the reader never waits for room.
            if result.is_ok() {
                result = write_new(&path, &mut content.as_slice());
                failed.fetch_or(result.is_err(), Ordering::Relaxed);
                let relative = relative_path(destination, &path);
                if is_source(&path) && !in_hidden_folder(&relative) {
                    parsed.push((relative.clone(), parse_source(&mut parser, relative, source_text(content))));
                }
            }
        }
    };
    std::thread::scope(|scope| {
        let threads = std::thread::available_parallelism().map_or(4, usize::from);
        let writers: Vec<_> = (0..threads).map(|_| scope.spawn(write_waiting)).collect();
        // Takes `files` along, so the writers end when it does.
        let commit = read_entries(reader, destination, files, &failed);
        let mut parsed = ParsedEarly::new();
        for writer in writers {
            parsed.extend(writer.join().map_err(|_| "Archive extraction panicked".to_string())??);
        }
        Ok((commit?, parsed))
    })
}

/// Hands every small file of the archive to `files` and writes the few big ones itself.
fn read_entries(
    reader: impl Read,
    destination: &Path,
    files: std::sync::mpsc::SyncSender<(PathBuf, Vec<u8>)>,
    failed: &AtomicBool,
) -> Result<Option<String>, String> {
    let unreadable = |e: std::io::Error| format!("Failed to read repo archive: {}", e);
    let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(reader).take(MAX_EXTRACTED_BYTES));
    let mut commit = None;
    for (index, entry) in archive.entries().map_err(unreadable)?.enumerate() {
        if index >= MAX_ARCHIVE_ENTRIES {
            return Err(format!("Repository archive has too many files (limit {})", MAX_ARCHIVE_ENTRIES));
        }
        if failed.load(Ordering::Relaxed) {
            break;
        }
        let mut entry = entry.map_err(unreadable)?;
        let kind = entry.header().entry_type();
        if kind.is_pax_global_extensions() {
            let mut about = String::new();
            entry.take(1024).read_to_string(&mut about).map_err(unreadable)?;
            commit = about
                .split_once("comment=")
                .and_then(|(_, text)| text.lines().next())
                .filter(|text| text.len() == 40 && text.bytes().all(|b| b.is_ascii_hexdigit()))
                .map(str::to_string);
            continue;
        }
        let Some(path) = safe_archive_path(&String::from_utf8_lossy(&entry.path_bytes())) else {
            continue;
        };
        let path = destination.join(path);
        if kind.is_dir() {
            std::fs::create_dir_all(&path)
                .map_err(|e| format!("Failed to create {}: {}", path.display(), e))?;
        } else if kind.is_symlink() {
            // Never a real link, which could point out of the folder: a file that says where to.
            let target = entry.link_name_bytes().map(|name| name.into_owned()).unwrap_or_default();
            let _ = files.send((path, target));
        } else if entry.size() > MAX_FILE_BYTES {
            write_new(&path, &mut entry.take(MAX_ENTRY_BYTES))?;
        } else {
            let mut content = Vec::with_capacity(entry.size() as usize);
            entry.read_to_end(&mut content).map_err(unreadable)?;
            let _ = files.send((path, content));
        }
    }
    // To the very end, where gzip keeps its checksum.
    std::io::copy(&mut archive.into_inner(), &mut std::io::sink()).map_err(unreadable)?;
    Ok(commit)
}

fn write_new(path: &Path, content: &mut impl Read) -> Result<(), String> {
    let mut created = std::fs::File::create_new(path);
    if created.as_ref().is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound) {
        if let Some(folder) = path.parent() {
            let _ = std::fs::create_dir_all(folder);
        }
        created = std::fs::File::create_new(path);
    }
    match created {
        // `Readme` and `README` are one file here. Two threads must not both write it.
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Ok(()),
        created => created
            .and_then(|mut file| std::io::copy(content, &mut file))
            .map(|_| ())
            .map_err(|e| format!("Failed to write {}: {}", path.display(), e)),
    }
}

/// What the download has brought so far, read as one file.
struct Arriving {
    chunks: tokio::sync::mpsc::Receiver<std::io::Result<Vec<u8>>>,
    chunk: std::io::Cursor<Vec<u8>>,
}

impl Read for Arriving {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        loop {
            let read = self.chunk.read(buf)?;
            if read > 0 || buf.is_empty() {
                return Ok(read);
            }
            match self.chunks.blocking_recv() {
                Some(next) => self.chunk = std::io::Cursor::new(next?),
                None => return Ok(0),
            }
        }
    }
}

/// One lock per cached repo, so two analyses of the same repo don't replace
/// `repos/<owner>/<repo>` while the other is downloading or reading it.
fn repo_lock(owner: &str, repo: &str) -> Arc<tokio::sync::Mutex<()>> {
    static LOCKS: once_cell::sync::Lazy<std::sync::Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>> =
        once_cell::sync::Lazy::new(Default::default);
    let mut locks = LOCKS.lock().unwrap_or_else(|e| e.into_inner());
    locks
        .entry(format!("{owner}/{repo}").to_ascii_lowercase())
        .or_default()
        .clone()
}

async fn download_repo_archive(
    repo_url: &str,
    github_token: Option<&str>,
) -> Result<(PathBuf, Option<GitFingerprint>, ParsedEarly), String> {
    let (owner, repo) = github::parse_github_url(repo_url).map_err(|e| e.to_string())?;

    let archive_dir = repo_cache_dir(&owner, &repo, true)?;
    let archive_url = format!(
        "https://api.github.com/repos/{}/{}/tarball/HEAD",
        owner, repo
    );

    log::info!("Downloading repo archive: {}", repo_url);

    let client = http_client(std::time::Duration::from_secs(600));
    let mut request = client
        .get(&archive_url)
        .header("User-Agent", "Agentcity-Desktop")
        .header("Accept", "application/vnd.github+json");

    if let Some(token) = github_token {
        request = request.bearer_auth(token);
    }

    let mut response = request
        .send()
        .await
        .map_err(|e| format!("Failed to download repo archive: {}", e))?;

    if !response.status().is_success() {
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return Err(format!(
                "Repository not found: {}/{}. Check the URL, or sign in if this is a private repository.",
                owner, repo
            ));
        }

        if response.status() == reqwest::StatusCode::FORBIDDEN
            || response.status() == reqwest::StatusCode::UNAUTHORIZED
        {
            return Err(format!(
                "GitHub could not access {}/{}. Sign in again or check your repository permissions.",
                owner, repo
            ));
        }

        return Err(format!(
            "GitHub archive download failed: {}",
            response.status()
        ));
    }

    let (arrived, chunks) = tokio::sync::mpsc::channel(256);
    let destination = archive_dir.clone();
    let unpacked = tokio::task::spawn_blocking(move || {
        extract_tar_archive(Arriving { chunks, chunk: Default::default() }, &destination)
    });
    let mut size: u64 = 0;
    loop {
        let chunk = match response.chunk().await {
            Ok(None) => break,
            Ok(Some(chunk)) => {
                size += chunk.len() as u64;
                if size > MAX_ARCHIVE_BYTES {
                    Err(std::io::Error::other(format!("it is larger than {} MB", MAX_ARCHIVE_BYTES / (1024 * 1024))))
                } else {
                    Ok(chunk.to_vec())
                }
            }
            Err(e) => Err(std::io::Error::other(e)),
        };
        let last = chunk.is_err();
        // Unpacking may have failed and stopped listening; its result says why.
        if arrived.send(chunk).await.is_err() || last {
            break;
        }
    }
    drop(arrived);
    let (commit, parsed) = unpacked.await.map_err(|e| format!("Archive extraction panicked: {}", e))??;
    let fingerprint = commit.map(|head| GitFingerprint {
        head: Some(head),
        status_hash: String::new(),
        started_at: chrono::Utc::now().to_rfc3339(),
    });
    Ok((archive_dir, fingerprint, parsed))
}

/// Standard base64 (with padding), for the git Basic auth header.
fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
        for i in 0..4 {
            if i <= chunk.len() {
                out.push(TABLE[((n >> (18 - 6 * i)) & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

/// A git command authenticated with `token` through the environment
/// (`GIT_CONFIG_*` → `http.extraHeader`), so the token never appears in argv
/// (visible in `ps`) or in `.git/config`.
fn git_command(token: Option<&str>) -> tokio::process::Command {
    let mut cmd = process::command("git");
    cmd.env("GIT_TERMINAL_PROMPT", "0");
    if let Some(token) = token {
        let basic = base64_encode(format!("x-access-token:{token}").as_bytes());
        cmd.env("GIT_CONFIG_COUNT", "1")
            .env("GIT_CONFIG_KEY_0", "http.https://github.com/.extraHeader")
            .env("GIT_CONFIG_VALUE_0", format!("Authorization: Basic {basic}"));
    }
    cmd
}

/// Git's stderr with any trace of the token removed, safe to show or store.
fn redact_token(text: &str, token: Option<&str>) -> String {
    match token {
        Some(token) if !token.is_empty() => {
            let basic = base64_encode(format!("x-access-token:{token}").as_bytes());
            text.replace(token, "***").replace(&basic, "***")
        }
        _ => text.to_string(),
    }
}

/// Clone a GitHub repo to local cache, or use existing clone
async fn clone_repo(repo_url: &str, github_token: Option<&str>) -> Result<PathBuf, String> {
    let (owner, repo) = github::parse_github_url(repo_url).map_err(|e| e.to_string())?;

    let clone_dir = repo_cache_dir(&owner, &repo, true)?;

    // A cached folder without .git is a downloaded archive, not a clone: clone fresh.
    if clone_dir.exists() && !clone_dir.join(".git").exists() {
        std::fs::remove_dir_all(&clone_dir)
            .map_err(|e| format!("Failed to clear {}: {}", clone_dir.display(), e))?;
    }

    // If already cloned, pull latest
    if clone_dir.exists() {
        log::info!(
            "Repo already cloned, pulling latest: {}",
            clone_dir.display()
        );
        let output = git_command(github_token)
            .args(["pull", "--ff-only"])
            .current_dir(&clone_dir)
            .output()
            .await
            .map_err(|e| format!("Failed to run git pull: {}", e))?;

        if !output.status.success() {
            log::warn!("git pull failed, using existing clone");
        }

        return Ok(clone_dir);
    }

    let clone_url = format!("https://github.com/{}/{}.git", owner, repo);
    log::info!("Cloning repo: {}", repo_url);

    let output = run_fast_git_clone(&clone_url, &clone_dir, github_token).await?;

    if !output.status.success() {
        // Retry without the token (it may be stale while the repo is public).
        let stderr = if github_token.is_some() {
            let _ = std::fs::remove_dir_all(&clone_dir);
            let retry = run_fast_git_clone(&clone_url, &clone_dir, None).await?;
            if retry.status.success() {
                return Ok(clone_dir);
            }
            retry.stderr
        } else {
            output.stderr
        };
        let stderr = redact_token(&String::from_utf8_lossy(&stderr), github_token);
        return Err(format_git_clone_error(&owner, &repo, &stderr));
    }

    Ok(clone_dir)
}

async fn run_fast_git_clone(
    clone_url: &str,
    clone_dir: &Path,
    github_token: Option<&str>,
) -> Result<std::process::Output, String> {
    git_command(github_token)
        .args([
            "clone",
            "--depth",
            "1",
            "--single-branch",
            "--no-tags",
            "--",
            clone_url,
        ])
        .arg(clone_dir)
        .output()
        .await
        .map_err(|e| format!("Failed to run git clone: {}", e))
}

fn format_git_clone_error(owner: &str, repo: &str, stderr: &str) -> String {
    let lower = stderr.to_lowercase();

    if lower.contains("repository not found") || lower.contains("not found") {
        return format!(
            "Repository not found: {}/{}. Check the URL, or sign in if this is a private repository.",
            owner, repo
        );
    }

    if lower.contains("authentication failed")
        || lower.contains("could not read username")
        || lower.contains("permission denied")
        || lower.contains("access denied")
    {
        return format!(
            "GitHub could not access {}/{}. Sign in again or check your repository permissions.",
            owner, repo
        );
    }

    if lower.contains("could not resolve host") || lower.contains("failed to connect") {
        return "Could not reach GitHub. Check your internet connection and try again.".to_string();
    }

    format!(
        "Could not download {}/{}. Git reported: {}",
        owner,
        repo,
        stderr.trim()
    )
}

/// The repo's folder, the commit it is at, when known, and what is already parsed.
async fn download_or_clone_repo(
    repo_url: &str,
    github_token: Option<&str>,
) -> Result<(PathBuf, Option<GitFingerprint>, ParsedEarly), String> {
    let (owner, repo) = github::parse_github_url(repo_url).map_err(|e| e.to_string())?;
    let target = repo_cache_dir(&owner, &repo, true)?;
    repo_place::check_replaceable(&target)?;
    if let Some(folder) = target.parent() {
        std::fs::create_dir_all(folder)
            .map_err(|e| format!("Could not save to {}: {e}", folder.display()))?;
    }
    let downloaded = match download_repo_archive(repo_url, github_token).await {
        Ok(downloaded) => downloaded,
        Err(download_error) => {
            if download_error.starts_with("Repository not found:")
                || download_error.starts_with("GitHub could not access")
            {
                return Err(download_error);
            }

            log::warn!(
                "Repo archive download failed, falling back to git clone: {}",
                download_error
            );
            repo_place::check_replaceable(&target)?;
            let dir = clone_repo(repo_url, github_token).await?;
            let fingerprint = git_fingerprint::capture(&dir);
            (dir, fingerprint, ParsedEarly::new())
        }
    };
    repo_place::note(&downloaded.0)?;
    repo_place::drop_cached(&owner, &repo);
    Ok(downloaded)
}

/// The newest commit of a repo's default branch.
pub async fn newest_commit(repo_url: &str, github_token: Option<&str>) -> Result<String, String> {
    let (owner, repo) = github::parse_github_url(repo_url).map_err(|e| e.to_string())?;
    let mut request = http_client(std::time::Duration::from_secs(20))
        .get(format!("https://api.github.com/repos/{owner}/{repo}/commits/HEAD"))
        .header("User-Agent", "Agentcity-Desktop")
        .header("Accept", "application/vnd.github.sha");
    if let Some(token) = github_token {
        request = request.bearer_auth(token);
    }
    let response = request.send().await.and_then(|r| r.error_for_status()).map_err(|e| e.to_string())?;
    Ok(response.text().await.map_err(|e| e.to_string())?.trim().to_string())
}

/// Detect if input is a GitHub URL or a local path
fn is_github_url(input: &str) -> bool {
    let trimmed = input.trim();
    trimmed.contains("github.com")
        || trimmed.matches('/').count() == 1
            && !trimmed.starts_with('/')
            && !trimmed.starts_with('.')
            && !PathBuf::from(trimmed).exists()
}

/// Unified analyze entry point: auto-detects GitHub URL vs local path
///
/// - GitHub URL (e.g. "https://github.com/owner/repo", "owner/repo") → git clone + analyze
/// - Local path (e.g. "/Users/me/projects/myapp", "~/code/repo") → analyze directly
pub async fn analyze(
    db: &Database,
    input: &str,
    visibility: Option<&str>,
    github_token: Option<&str>,
) -> AnalyzeResult {
    let input = input.trim();
    let visibility = normalize_visibility(visibility);

    // Expand tilde
    let expanded = if input.starts_with('~') {
        dirs::home_dir()
            .map(|h| input.replacen('~', &h.to_string_lossy(), 1))
            .unwrap_or_else(|| input.to_string())
    } else {
        input.to_string()
    };

    let local_path = PathBuf::from(&expanded);

    // If it's an existing local directory, analyze directly
    if local_path.is_dir() && !is_whole_disk(&local_path) {
        return analyze_from_dir(db, &local_path, &expanded, visibility).await;
    }

    // Otherwise treat as GitHub URL → clone then analyze
    if is_github_url(input) {
        return analyze_github(db, input, visibility, github_token).await;
    }

    // Neither a valid dir nor a GitHub URL
    AnalyzeResult {
        success: false,
        project_id: None,
        snapshot: None,
        error: Some(not_a_project(input, &expanded)),
    }
}

/// Why what the user typed or chose cannot become a city, and what to do instead.
fn not_a_project(input: &str, expanded: &str) -> String {
    let path = Path::new(expanded);
    if input.is_empty() {
        "Choose a folder, or paste the link of a GitHub repository.".to_string()
    } else if path.is_dir() {
        "This is a whole disk. Choose the folder of one project.".to_string()
    } else if path.is_file() {
        "This is a file. Choose the folder it is in.".to_string()
    } else if input.contains("://") || input.starts_with("git@") {
        "Only links to GitHub work. For other sites, download the project and open its folder.".to_string()
    } else if input.starts_with(['/', '~', '.']) {
        "There is no folder here. It may have been moved or deleted.".to_string()
    } else {
        "This is not a folder or a GitHub repository. A link looks like github.com/owner/name.".to_string()
    }
}

/// The top of a disk, such as `/` or a drive.
fn is_whole_disk(path: &Path) -> bool {
    dunce::canonicalize(path).is_ok_and(|path| path.parent().is_none())
}

pub fn enqueue_analyze(
    db: &Database,
    input: &str,
    visibility: Option<&str>,
    github_token: Option<String>,
) -> AnalyzeResult {
    enqueue_analyze_with_options(db, input, visibility, github_token, true)
}

pub fn enqueue_analyze_with_options(
    db: &Database,
    input: &str,
    visibility: Option<&str>,
    github_token: Option<String>,
    respect_gitignore: bool,
) -> AnalyzeResult {
    let mut input = input.trim();
    let visibility = normalize_visibility(visibility);
    // One address for a project, however it was written, so it gets one city
    let address: String;

    let expanded = expand_input_path(input);
    let local_path = PathBuf::from(&expanded);

    let (name, source) = if local_path.is_absolute() && local_path.is_dir() && !is_whole_disk(&local_path) {
        // Without the slash at its end
        address = local_path.components().collect::<PathBuf>().to_string_lossy().into_owned();
        input = &address;
        let name = local_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("local")
            .to_string();
        (name, QueuedSource::Local(address.clone()))
    } else if is_github_url(input) {
        let (owner, repo) = match github::parse_github_url(input) {
            Ok(result) => result,
            Err(error) => {
                return AnalyzeResult {
                    success: false,
                    project_id: None,
                    snapshot: None,
                    error: Some(error.to_string()),
                };
            }
        };
        address = format!("https://github.com/{owner}/{repo}");
        input = &address;
        (format!("{owner}/{repo}"), QueuedSource::GitHub(input.to_string()))
    } else {
        return AnalyzeResult {
            success: false,
            project_id: None,
            snapshot: None,
            error: Some(not_a_project(input, &expanded)),
        };
    };

    while let Ok(Some(dup)) = db.find_duplicate(input, "local") {
        match dup.status.as_str() {
            "PENDING" | "PROCESSING" => {
                return AnalyzeResult {
                    success: true,
                    project_id: Some(dup.id),
                    snapshot: None,
                    error: None,
                };
            }
            // Its city and chats stay until the new one is saved.
            "COMPLETED" => {
                return enqueue_refresh_with_options(
                    db,
                    &dup.id,
                    github_token,
                    Some(respect_gitignore),
                );
            }
            _ => {
                if db.delete_project(&dup.id).is_err() {
                    break;
                }
            }
        }
    }

    let project = match db
        .create_project(&name, input, visibility, "PENDING", "local")
        .and_then(|project| keep_gitignore_choice(db, project, respect_gitignore))
    {
        Ok(project) => project,
        Err(error) => {
            return AnalyzeResult {
                success: false,
                project_id: None,
                snapshot: None,
                error: Some(format!("Failed to create project: {}", error)),
            };
        }
    };

    report_progress(db, &project.id, 1.0, "queued", "Queued", 0, 0);

    let project_id = project.id.clone();
    let tracked = track(&project_id);
    tokio::spawn(async move {
        let worker_db = match Database::new() {
            Ok(db) => db,
            Err(error) => {
                log::error!("Failed to open database for queued analysis: {}", error);
                return;
            }
        };

        run_queued_analysis(&worker_db, project, source, github_token.as_deref(), tracked, None)
            .await;
    });

    AnalyzeResult {
        success: true,
        project_id: Some(project_id),
        snapshot: None,
        error: None,
    }
}

pub fn enqueue_refresh(
    db: &Database,
    project_id: &str,
    github_token: Option<String>,
) -> AnalyzeResult {
    enqueue_refresh_with_options(db, project_id, github_token, None)
}

pub fn enqueue_refresh_with_options(
    db: &Database,
    project_id: &str,
    github_token: Option<String>,
    respect_gitignore: Option<bool>,
) -> AnalyzeResult {
    let existing = match db.get_project(project_id) {
        Ok(Some(project)) => project,
        Ok(None) => {
            return AnalyzeResult {
                success: false,
                project_id: None,
                snapshot: None,
                error: Some("Project not found".to_string()),
            };
        }
        Err(error) => {
            return AnalyzeResult {
                success: false,
                project_id: None,
                snapshot: None,
                error: Some(format!("Failed to load project: {}", error)),
            };
        }
    };

    let expanded = expand_input_path(&existing.repo_url);
    let local_path = PathBuf::from(&expanded);
    let source = if local_path.is_dir() {
        QueuedSource::Local(expanded)
    } else if is_github_url(&existing.repo_url) {
        QueuedSource::GitHub(existing.repo_url.clone())
    } else {
        return AnalyzeResult {
            success: false,
            project_id: None,
            snapshot: None,
            error: Some(format!(
                "\"{}\" was moved or deleted. Choose where it is now with Change folder.",
                existing.repo_url
            )),
        };
    };

    // A refresh of this repo is already running: follow it instead of
    // starting a second one.
    if let Ok(Some(dup)) = db.find_duplicate(&existing.repo_url, &existing.user_id) {
        if dup.id != existing.id && matches!(dup.status.as_str(), "PENDING" | "PROCESSING") {
            return AnalyzeResult {
                success: true,
                project_id: Some(dup.id),
                snapshot: None,
                error: None,
            };
        }
    }

    let project = match db
        .create_project(
            &existing.name,
            &existing.repo_url,
            &existing.visibility,
            "PENDING",
            &existing.user_id,
        )
        .and_then(|project| {
            keep_gitignore_choice(db, project, respect_gitignore.unwrap_or(existing.respect_gitignore))
        })
    {
        Ok(project) => project,
        Err(error) => {
            return AnalyzeResult {
                success: false,
                project_id: None,
                snapshot: None,
                error: Some(format!("Failed to create refresh project: {}", error)),
            };
        }
    };

    report_progress(db, &project.id, 1.0, "queued", "Queued refresh", 0, 0);

    let project_id = project.id.clone();
    let tracked = track(&project_id);
    let superseded = existing.id;
    tokio::spawn(async move {
        let worker_db = match Database::new() {
            Ok(db) => db,
            Err(error) => {
                log::error!("Failed to open database for queued refresh: {}", error);
                return;
            }
        };

        run_queued_analysis(
            &worker_db,
            project,
            source,
            github_token.as_deref(),
            tracked,
            Some(superseded),
        )
        .await;
    });

    AnalyzeResult {
        success: true,
        project_id: Some(project_id),
        snapshot: None,
        error: None,
    }
}

enum QueuedSource {
    GitHub(String),
    Local(String),
}

fn expand_input_path(input: &str) -> String {
    if input.starts_with('~') {
        dirs::home_dir()
            .map(|h| input.replacen('~', &h.to_string_lossy(), 1))
            .unwrap_or_else(|| input.to_string())
    } else {
        input.to_string()
    }
}

/// Run a queued job. `_tracked` keeps it cancellable until this returns.
/// `supersedes` is the project a refresh replaces, once the refreshed snapshot
/// is saved.
async fn run_queued_analysis(
    db: &Database,
    project: super::db::ProjectRecord,
    source: QueuedSource,
    github_token: Option<&str>,
    _tracked: Tracked,
    supersedes: Option<String>,
) {
    if is_cancelled(&project.id) {
        return;
    }

    // Capture what the analyzer is about to see, before any file is read. The
    // fingerprint is persisted only when the run reaches COMPLETED (see
    // `parse_and_save`), so a failed or cancelled run leaves the previous one.
    let start_fp = match &source {
        QueuedSource::Local(path) => git_fingerprint::capture(Path::new(path)),
        QueuedSource::GitHub(_) => None,
    };

    if let Err(error) = db.update_project_status(&project.id, "PROCESSING", 0, 0, None) {
        log::error!("Failed to mark queued analysis as processing: {}", error);
        return;
    }

    let result = match source {
        QueuedSource::GitHub(repo_url) => {
            run_github_analysis(db, &project, &repo_url, github_token).await
        }
        QueuedSource::Local(path) => {
            report_progress(db, &project.id, 12.0, "scan", "Scanning local folder", 0, 0);
            parse_and_save(db, &project, Path::new(&path), start_fp.as_ref()).await
        }
    };

    if let (true, Some(old_id)) = (result.success, supersedes) {
        if let Err(message) = replace_project(db, &old_id, &project.id) {
            let _ = fail_project(db, &project.id, message, 0, 0);
        }
    }
}

/// Replaces `old_id` by `new_id`. On an error nothing has moved, and the caller marks
/// `new_id` failed, so the window keeps showing the old project with its agents' steps.
fn replace_project(db: &Database, old_id: &str, new_id: &str) -> Result<(), String> {
    db.replace_project(old_id, new_id)
        .map_err(|error| format!("Could not replace the previous version, which is kept: {error}"))
}

fn normalize_visibility(visibility: Option<&str>) -> &str {
    match visibility {
        Some("PUBLIC") => "PUBLIC",
        _ => "PRIVATE",
    }
}

/// Analyze a GitHub repo: download archive (or clone fallback) → read local files → parse → layout → save
async fn analyze_github(
    db: &Database,
    repo_url: &str,
    visibility: &str,
    github_token: Option<&str>,
) -> AnalyzeResult {
    let (owner, repo) = match github::parse_github_url(repo_url) {
        Ok(result) => result,
        Err(e) => {
            return AnalyzeResult {
                success: false,
                project_id: None,
                snapshot: None,
                error: Some(e.to_string()),
            }
        }
    };

    let name = format!("{}/{}", owner, repo);

    // Check for cached result
    let mut superseded = None;
    if let Ok(Some(dup)) = db.find_duplicate(repo_url, "local") {
        if dup.status == "COMPLETED" {
            if let Ok(Some(snapshot)) = db.get_snapshot(&dup.id) {
                return AnalyzeResult {
                    success: true,
                    project_id: Some(dup.id),
                    snapshot: Some(snapshot),
                    error: None,
                };
            }
        }
        superseded = Some(dup.id);
    }

    // Create project record
    let project = match db.create_project(&name, repo_url, visibility, "PROCESSING", "local") {
        Ok(p) => p,
        Err(e) => {
            return AnalyzeResult {
                success: false,
                project_id: None,
                snapshot: None,
                error: Some(format!("Failed to create project: {}", e)),
            }
        }
    };
    if let Some(old_id) = superseded {
        if let Err(message) = replace_project(db, &old_id, &project.id) {
            return fail_project(db, &project.id, message, 0, 0);
        }
    }

    let _tracked = track(&project.id);
    run_github_analysis(db, &project, repo_url, github_token).await
}

async fn run_github_analysis(
    db: &Database,
    project: &super::db::ProjectRecord,
    repo_url: &str,
    github_token: Option<&str>,
) -> AnalyzeResult {
    if is_cancelled(&project.id) {
        return cancelled_result(&project.id);
    }

    report_progress(
        db,
        &project.id,
        8.0,
        "download",
        "Downloading repository archive",
        0,
        0,
    );
    let (owner, repo) = match github::parse_github_url(repo_url) {
        Ok(parts) => parts,
        Err(e) => return fail_project(db, &project.id, e.to_string(), 0, 0),
    };
    // Hold the repo's cache lock from download until its files are read, so a
    // concurrent analysis of the same repo can't swap the folder underneath.
    let lock = repo_lock(&owner, &repo);
    let _cache_guard = lock.lock().await;

    // Download the repo locally first so analysis runs against the filesystem.
    let (repo_dir, fingerprint, parsed_early) = match download_or_clone_repo(repo_url, github_token).await {
        Ok(downloaded) => downloaded,
        Err(e) => {
            return fail_project(db, &project.id, e.to_string(), 0, 0);
        }
    };

    if is_cancelled(&project.id) {
        return cancelled_result(&project.id);
    }

    report_progress(
        db,
        &project.id,
        35.0,
        "downloaded",
        "Repository downloaded and extracted",
        0,
        0,
    );

    // Parse from the downloaded directory
    let inputs = match read_dir_inputs(db, project, &repo_dir).await {
        Ok(inputs) => inputs,
        Err(result) => return *result,
    };
    drop(_cache_guard);
    save_parsed(db, project, inputs, parsed_early, fingerprint.as_ref()).await
}

/// Analyze a local directory directly: no cloning needed
async fn analyze_from_dir(
    db: &Database,
    dir: &Path,
    dir_str: &str,
    visibility: &str,
) -> AnalyzeResult {
    let name = dir
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("local")
        .to_string();

    // Check for cached result
    let mut superseded = None;
    if let Ok(Some(dup)) = db.find_duplicate(dir_str, "local") {
        if dup.status == "COMPLETED" {
            if let Ok(Some(snapshot)) = db.get_snapshot(&dup.id) {
                return AnalyzeResult {
                    success: true,
                    project_id: Some(dup.id),
                    snapshot: Some(snapshot),
                    error: None,
                };
            }
        }
        superseded = Some(dup.id);
    }

    // Create project record
    let project = match db.create_project(&name, dir_str, visibility, "PROCESSING", "local") {
        Ok(p) => p,
        Err(e) => {
            return AnalyzeResult {
                success: false,
                project_id: None,
                snapshot: None,
                error: Some(format!("Failed to create project: {}", e)),
            }
        }
    };
    if let Some(old_id) = superseded {
        if let Err(message) = replace_project(db, &old_id, &project.id) {
            return fail_project(db, &project.id, message, 0, 0);
        }
    }

    let _tracked = track(&project.id);
    report_progress(db, &project.id, 12.0, "scan", "Scanning local folder", 0, 0);

    // Same rule as `run_queued_analysis`: capture before reading, persist on
    // the COMPLETED path only.
    let start_fp = git_fingerprint::capture(dir);
    parse_and_save(db, &project, dir, start_fp.as_ref()).await
}

fn cancelled_result(project_id: &str) -> AnalyzeResult {
    AnalyzeResult {
        success: false,
        project_id: Some(project_id.to_string()),
        snapshot: None,
        error: Some("Analysis cancelled".to_string()),
    }
}

/// Base folder, source file paths, and the full tree of a folder.
type DirInputs = (PathBuf, Vec<PathBuf>, Vec<SourceTreeEntry>);

fn keep_gitignore_choice(
    db: &Database,
    mut project: super::db::ProjectRecord,
    respect: bool,
) -> Result<super::db::ProjectRecord, String> {
    db.set_respect_gitignore(&project.id, respect)?;
    project.respect_gitignore = respect;
    Ok(project)
}

/// Walk `dir` once on a blocking thread to collect inventory.
async fn read_dir_inputs(
    db: &Database,
    project: &super::db::ProjectRecord,
    dir: &Path,
) -> Result<DirInputs, Box<AnalyzeResult>> {
    if is_cancelled(&project.id) {
        return Err(Box::new(cancelled_result(&project.id)));
    }

    report_progress(
        db,
        &project.id,
        42.0,
        "scan",
        "Collecting source files",
        0,
        0,
    );

    log::info!("Reading {}", project.repo_url);
    let dir_owned = dir.to_path_buf();
    let respect_gitignore = project.respect_gitignore;
    tokio::task::spawn_blocking(move || {
        let (paths, tree) = collect_dir_inventory_with_options(&dir_owned, respect_gitignore);
        (dir_owned, paths, tree)
    })
    .await
    .map_err(|e| Box::new(fail_project(db, &project.id, format!("Reading files failed: {e}"), 0, 0)))
}

/// Shared: read files from dir, parse, compute layout, save to DB
async fn parse_and_save(
    db: &Database,
    project: &super::db::ProjectRecord,
    dir: &Path,
    start_fp: Option<&GitFingerprint>,
) -> AnalyzeResult {
    match read_dir_inputs(db, project, dir).await {
        Ok(inputs) => save_parsed(db, project, inputs, ParsedEarly::new(), start_fp).await,
        Err(result) => *result,
    }
}

/// How often the loader hears how many files are parsed.
const PARSE_REPORT_EVERY: std::time::Duration = std::time::Duration::from_millis(250);

async fn save_parsed(
    db: &Database,
    project: &super::db::ProjectRecord,
    (base_dir, file_paths, source_tree): DirInputs,
    parsed_early: ParsedEarly,
    start_fp: Option<&GitFingerprint>,
) -> AnalyzeResult {
    let files_discovered = file_paths.len() as i64;
    let started = std::time::Instant::now();

    if file_paths.is_empty() {
        let msg = "No supported source files found";
        return fail_project(db, &project.id, msg, 0, 0);
    }

    let mut parsed = Vec::with_capacity(file_paths.len());
    let mut tsconfigs: Vec<(String, String)> = Vec::new();
    let mut zon_files: Vec<(String, String)> = Vec::new();

    // One batch for all threads: smaller ones each wait for their slowest file.
    let done = Arc::new(AtomicUsize::new(0));
    let (done_by_threads, project_id) = (Arc::clone(&done), project.id.clone());
    let parsed_early = std::sync::Mutex::new(parsed_early);
    let mut parsing = tokio::task::spawn_blocking(move || {
        file_paths
            .par_iter()
            .map_init(parser::AnalysisParser::new, |parser_inst, abs_path| {
                if is_cancelled(&project_id) {
                    return None;
                }
                let relative = relative_path(&base_dir, abs_path);
                let early = parsed_early.lock().unwrap_or_else(|e| e.into_inner()).remove(&relative);
                let parsed = early.or_else(|| Some(parse_source(parser_inst, relative, read_source_text(abs_path)?)));
                done_by_threads.fetch_add(1, Ordering::Relaxed);
                parsed
            })
            .collect::<Vec<_>>()
    });
    let results = loop {
        let files_parsed = done.load(Ordering::Relaxed) as i64;
        report_progress(
            db,
            &project.id,
            55.0 + files_parsed as f64 / files_discovered as f64 * 20.0,
            "parse",
            &format!("Parsing files ({}/{})", files_parsed, files_discovered),
            files_discovered,
            files_parsed,
        );
        match tokio::time::timeout(PARSE_REPORT_EVERY, &mut parsing).await {
            Err(_) => continue,
            Ok(Ok(results)) => break results,
            Ok(Err(e)) => {
                return fail_project(
                    db,
                    &project.id,
                    format!("Parsing files failed: {e}"),
                    files_discovered,
                    files_parsed,
                )
            }
        }
    };
    if is_cancelled(&project.id) {
        return cancelled_result(&project.id);
    }

    for (parsed_file, extra_config) in results.into_iter().flatten() {
        if let Some((is_ts, rel, content)) = extra_config {
            if is_ts {
                tsconfigs.push((rel, content));
            } else {
                zon_files.push((rel, content));
            }
        }
        parsed.push(parsed_file);
    }
    let files_parsed = parsed.len() as i64;

    if parsed.is_empty() {
        return fail_project(db, &project.id, "No readable source files found", 0, 0);
    }
    let parsed_at = started.elapsed();

    report_progress(
        db,
        &project.id,
        76.0,
        "resolve",
        "Resolving imports across folders",
        files_discovered,
        files_parsed,
    );

    if is_cancelled(&project.id) {
        return cancelled_result(&project.id);
    }

    let aliases = parser::TsConfigAliases::from_tsconfigs(&tsconfigs);
    if aliases.rule_count() > 0 {
        log::info!(
            "Loaded {} tsconfig path alias rule(s) from {} tsconfig file(s)",
            aliases.rule_count(),
            tsconfigs.len()
        );
    }
    let zig_deps = parser::ZigDeps::from_zon_files(&zon_files);
    if zig_deps.entry_count() > 0 {
        log::info!(
            "Loaded {} Zig dep declaration(s) from {} build.zig.zon file(s)",
            zig_deps.entry_count(),
            zon_files.len()
        );
    }
    let parsed = match tokio::task::spawn_blocking(move || {
        parser::resolve_internal_imports_full(&mut parsed, &aliases, &zig_deps);
        parsed
    })
    .await
    {
        Ok(parsed) => parsed,
        Err(e) => {
            return fail_project(
                db,
                &project.id,
                format!("Resolving imports failed: {e}"),
                files_discovered,
                files_parsed,
            )
        }
    };
    let files_parsed = parsed.len() as i64;
    let resolved_at = started.elapsed();

    report_progress(
        db,
        &project.id,
        78.0,
        "layout",
        &format!("Creating city layout from {} parsed files", files_parsed),
        files_discovered,
        files_parsed,
    );

    if is_cancelled(&project.id) {
        return cancelled_result(&project.id);
    }

    let snapshot = match tokio::task::spawn_blocking(move || {
        agentcity_core::layout::create_snapshot_with_mode_and_source_tree(
            parsed,
            vec![],
            agentcity_core::layout::LayoutMode::Folder,
            source_tree,
        )
    })
    .await
    {
        Ok(snapshot) => snapshot,
        Err(e) => {
            return fail_project(
                db,
                &project.id,
                format!("Creating the city layout failed: {e}"),
                files_discovered,
                files_parsed,
            )
        }
    };

    let laid_out_at = started.elapsed();
    report_progress(
        db,
        &project.id,
        92.0,
        "save",
        "Saving analysis snapshot",
        files_discovered,
        files_parsed,
    );

    let db_clone = db.clone();
    let pid = project.id.clone();
    let (total_files, total_lines) = (snapshot.stats.total_files, snapshot.stats.total_lines);
    let saved = tokio::task::spawn_blocking(move || db_clone.save_snapshot(&pid, snapshot))
        .await
        .unwrap_or_else(|e| Err(e.to_string()));
    if let Err(error) = saved {
        return fail_project(
            db,
            &project.id,
            format!("Failed to save analysis snapshot: {}", error),
            files_discovered,
            files_parsed,
        );
    }

    // Late cancel check: a cancel landing during layout/snapshot-save must
    // not complete the run or persist the start fingerprint.
    if is_cancelled(&project.id) {
        return cancelled_result(&project.id);
    }

    if let Err(error) = db.update_project_status(
        &project.id,
        "COMPLETED",
        total_files as i64,
        total_lines as i64,
        None,
    ) {
        return fail_project(
            db,
            &project.id,
            format!("Failed to mark analysis complete: {}", error),
            files_discovered,
            files_parsed,
        );
    }

    // Persist the fingerprint captured at run start ONLY after the
    // COMPLETED write succeeded. Re-capturing here would hide edits made
    // while the analysis ran. A persist failure leaves the
    // project on the no-fingerprint fallback rule, never a wrong baseline.
    if let Some(fp) = start_fp {
        if let Err(error) = db.set_project_git_fingerprint(&project.id, fp) {
            log::warn!("Failed to save git fingerprint for {}: {}", project.id, error);
        }
    }

    log::info!(
        "Analyzed {}: {total_files} files, {total_lines} lines in {:.1?} (parse {:.1?}, imports {:.1?}, layout {:.1?}, save {:.1?})",
        project.repo_url,
        started.elapsed(),
        parsed_at,
        resolved_at - parsed_at,
        laid_out_at - resolved_at,
        started.elapsed() - laid_out_at,
    );
    report_progress(
        db,
        &project.id,
        100.0,
        "complete",
        "Analysis complete",
        files_discovered,
        files_parsed,
    );

    AnalyzeResult {
        success: true,
        project_id: Some(project.id.clone()),
        // Saved; the window loads it when the project opens.
        snapshot: None,
        error: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = sibling_temp_path(&std::env::temp_dir().join(name), "test");
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn staging_path_keeps_dotted_repo_name() {
        let path = sibling_temp_path(Path::new("/cache/vercel/next.js"), "extract");
        let name = path.file_name().unwrap().to_str().unwrap();
        assert!(name.starts_with("next.js.extract-"), "{name}");
        assert_eq!(path.parent(), Some(Path::new("/cache/vercel")));
    }

    #[test]
    fn base64_matches_known_vectors() {
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(base64_encode(b"x-access-token:abc"), "eC1hY2Nlc3MtdG9rZW46YWJj");
    }

    #[test]
    fn token_is_redacted_from_git_output() {
        let stderr = "fatal: could not read from https://x-access-token:ghp_secret@github.com/a/b";
        let redacted = redact_token(stderr, Some("ghp_secret"));
        assert!(!redacted.contains("ghp_secret"));
        assert_eq!(redact_token("plain", None), "plain");
    }

    #[tokio::test]
    async fn a_refresh_replaces_the_city_but_keeps_its_chats() {
        let dir = temp_dir("agentcity-refresh");
        std::fs::write(dir.join("main.rs"), "fn main() {}").unwrap();
        let url = dir.to_string_lossy().into_owned();
        let db = Database::new_in_memory().unwrap();
        let old = db.create_project("app", &url, "PRIVATE", "COMPLETED", "local").unwrap();
        let chat = db.create_openui_thread(&old.id, "How does it start?").unwrap();

        let refreshed = db.create_project("app", &url, "PRIVATE", "PENDING", "local").unwrap();
        let id = refreshed.id.clone();
        run_queued_analysis(
            &db,
            refreshed,
            QueuedSource::Local(url.clone()),
            None,
            track(&id),
            Some(old.id.clone()),
        )
        .await;

        assert!(db.get_project(&old.id).unwrap().is_none());
        assert!(db.get_snapshot(&id).unwrap().is_some());
        assert_eq!(db.list_openui_threads(&id).unwrap()[0].id, chat.id);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Sends one hook step for `url` the way the hook server does, and says whether it
    /// was stored.
    fn send_hook(db: &Database, url: &str, tool: &str) -> bool {
        let payload = serde_json::from_value(serde_json::json!({
            "agentId": "claude", "sessionId": "s1", "cwd": url, "filePath": "main.rs", "toolName": tool,
        }))
        .unwrap();
        let projects = db.local_project_roots().unwrap();
        crate::agents::ingest::persist_incoming_event(db, None, None, &projects, &payload).unwrap()
    }

    /// The steps the window shows for `url`, as their tool names.
    fn shown_steps(db: &Database, url: &str) -> Vec<String> {
        let id = db.project_id_for_repo_url(url).unwrap().unwrap();
        let sessions = crate::agents::sessions_history(db, &id, None).unwrap();
        sessions.iter().flat_map(|s| s.events.iter().map(|e| e.tool_name.clone())).collect()
    }

    /// Steps sent by a hook are in no log, so a refresh must not lose them: not those
    /// from before it, and not those that arrive while it runs. The hooks here really
    /// arrive while it runs, from another thread, as they do from the hook server.
    #[test]
    fn a_refresh_keeps_the_agent_steps_sent_by_hooks() {
        let dir = temp_dir("agentcity-refresh-hooks");
        // Enough files that the refresh takes a while.
        for i in 0..400 {
            std::fs::write(dir.join(format!("m{i}.rs")), format!("fn f{i}() {{}}\n").repeat(40)).unwrap();
        }
        let url = dir.to_string_lossy().into_owned();
        let db = Database::new_in_memory().unwrap();
        let old = db.create_project("app", &url, "PRIVATE", "COMPLETED", "local").unwrap();
        assert!(send_hook(&db, &url, "Before"));
        let refreshed = db.create_project("app", &url, "PRIVATE", "PENDING", "local").unwrap();
        let id = refreshed.id.clone();

        let done = std::sync::atomic::AtomicBool::new(false);
        let (sent, states) = std::thread::scope(|scope| {
            let hooks = scope.spawn(|| {
                let (mut sent, mut states) = (Vec::new(), std::collections::BTreeSet::new());
                while !done.load(std::sync::atomic::Ordering::SeqCst) {
                    let state = db.get_project(&id).unwrap().map(|p| p.status);
                    let tool = format!("During{}", sent.len());
                    assert!(send_hook(&db, &url, &tool));
                    sent.push(tool);
                    states.insert(state.unwrap_or_else(|| "gone".into()));
                    std::thread::sleep(std::time::Duration::from_millis(1));
                }
                (sent, states)
            });
            let runtime = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().unwrap();
            runtime.block_on(run_queued_analysis(
                &db,
                refreshed,
                QueuedSource::Local(url.clone()),
                None,
                track(&id),
                Some(old.id.clone()),
            ));
            done.store(true, std::sync::atomic::Ordering::SeqCst);
            hooks.join().unwrap()
        });

        assert!(states.contains("PROCESSING"), "no hook arrived while the refresh ran: {states:?}");
        assert_eq!(db.project_id_for_repo_url(&url).unwrap().as_deref(), Some(id.as_str()));
        let mut expected = vec!["Before".to_string()];
        expected.extend(sent);
        assert_eq!(shown_steps(&db, &url), expected, "each step kept once, in order");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// The hook server matches a step to a project, then writes it. A refresh can replace
    /// that project in between; the step must go to the new one, not fail.
    #[test]
    fn a_hook_step_matched_to_the_replaced_project_is_kept() {
        let dir = temp_dir("agentcity-refresh-race");
        let url = dir.to_string_lossy().into_owned();
        let db = Database::new_in_memory().unwrap();
        let old = db.create_project("app", &url, "PRIVATE", "COMPLETED", "local").unwrap();
        let matched_before = db.local_project_roots().unwrap();
        let new = db.create_project("app", &url, "PRIVATE", "COMPLETED", "local").unwrap();
        db.replace_project(&old.id, &new.id).unwrap();

        let payload = serde_json::from_value(serde_json::json!({
            "agentId": "claude", "sessionId": "s1", "cwd": url, "filePath": "main.rs", "toolName": "Edit",
        }))
        .unwrap();
        let stored =
            crate::agents::ingest::persist_incoming_event(&db, None, None, &matched_before, &payload);

        assert_eq!(stored, Ok(true));
        assert_eq!(shown_steps(&db, &url), ["Edit"]);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// If the old project cannot be replaced, the window must keep showing it and its
    /// steps, not the refreshed one, which has none of them.
    #[tokio::test]
    async fn a_refresh_that_cannot_replace_the_old_project_keeps_showing_it() {
        let dir = temp_dir("agentcity-refresh-stuck");
        std::fs::write(dir.join("main.rs"), "fn main() {}").unwrap();
        let url = dir.to_string_lossy().into_owned();
        let db = Database::new_in_memory().unwrap();
        let old = db.create_project("app", &url, "PRIVATE", "COMPLETED", "local").unwrap();
        assert!(send_hook(&db, &url, "Read"));
        let refreshed = db.create_project("app", &url, "PRIVATE", "PENDING", "local").unwrap();
        let id = refreshed.id.clone();
        // Stands in for any failure inside the replacement, such as a full disk.
        db.execute_batch_for_test(
            "CREATE TRIGGER stuck BEFORE DELETE ON projects BEGIN SELECT RAISE(ABORT, 'disk full'); END;",
        );

        run_queued_analysis(&db, refreshed, QueuedSource::Local(url.clone()), None, track(&id), Some(old.id.clone()))
            .await;

        assert_eq!(db.project_id_for_repo_url(&url).unwrap().as_deref(), Some(old.id.as_str()));
        assert_eq!(shown_steps(&db, &url), ["Read"]);
        let failed = db.get_project(&id).unwrap().unwrap();
        assert_eq!(failed.status, "FAILED");
        assert!(failed.error.unwrap_or_default().contains("disk full"));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn walks_skip_symlink_cycles() {
        let dir = temp_dir("agentcity-symlink-cycle");
        std::fs::create_dir_all(dir.join("src")).unwrap();
        std::fs::write(dir.join("src/main.rs"), "fn main() {}").unwrap();
        std::os::unix::fs::symlink(&dir, dir.join("src/loop")).unwrap();
        std::os::unix::fs::symlink(dir.join("src/main.rs"), dir.join("link.rs")).unwrap();

        let (files, tree) = collect_dir_inventory(&dir);
        assert_eq!(files, vec![dir.join("src/main.rs")]);
        assert!(tree.iter().all(|e| !e.path.contains("loop") && e.path != "link.rs"));

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn extraction_truncates_huge_entries_and_skips_unsafe_paths() {
        let commit = "0123456789abcdef0123456789abcdef01234567";
        let mut tar = tar::Builder::new(flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast()));
        let mut add = |name: &str, kind: tar::EntryType, size: u64, content: &mut dyn Read| {
            let mut header = tar::Header::new_gnu();
            // Not `set_path`, which refuses the unsafe one.
            header.as_gnu_mut().unwrap().name[..name.len()].copy_from_slice(name.as_bytes());
            header.set_entry_type(kind);
            header.set_size(size);
            if kind.is_symlink() {
                header.set_link_name("../../secret").unwrap();
            }
            header.set_cksum();
            tar.append(&header, content).unwrap();
        };
        let about = format!("52 comment={commit}\n");
        add("pax_global_header", tar::EntryType::XGlobalHeader, about.len() as u64, &mut about.as_bytes());
        add("repo-abc/small.txt", tar::EntryType::Regular, 5, &mut &b"hello"[..]);
        add("repo-abc/src/main.rs", tar::EntryType::Regular, 12, &mut &b"fn main() {}"[..]);
        add("repo-abc/.github/hidden.rs", tar::EntryType::Regular, 12, &mut &b"fn main() {}"[..]);
        add("repo-abc/../escape.txt", tar::EntryType::Regular, 4, &mut &b"nope"[..]);
        add("repo-abc/link", tar::EntryType::Symlink, 0, &mut std::io::empty());
        let big = MAX_ENTRY_BYTES + 1024 * 1024;
        add("repo-abc/big.bin", tar::EntryType::Regular, big, &mut std::io::repeat(0).take(big));
        let archive = tar.into_inner().unwrap().finish().unwrap();

        let root = temp_dir("agentcity-tar");
        let dest = root.join("next.js");
        // A download that breaks off leaves nothing behind.
        assert!(extract_tar_archive(&archive[..archive.len() - 20], &dest).is_err());
        assert_eq!(std::fs::read_dir(&root).unwrap().count(), 0);
        let (found, parsed) = extract_tar_archive(archive.as_slice(), &dest).unwrap();
        assert_eq!(found.as_deref(), Some(commit));
        // What is parsed early is what the city would read from the folder, but for the big one.
        let (sources, _) = collect_dir_inventory(&dest);
        let mut early: Vec<_> = parsed.into_keys().map(|path| dest.join(path)).collect();
        early.push(dest.join("big.bin"));
        early.sort();
        assert_eq!(early, sources);

        assert_eq!(std::fs::read_to_string(dest.join("link")).unwrap(), "../../secret");
        assert!(!dest.join("link").is_symlink());
        assert_eq!(std::fs::read_to_string(dest.join("small.txt")).unwrap(), "hello");
        assert_eq!(std::fs::metadata(dest.join("big.bin")).unwrap().len(), MAX_ENTRY_BYTES);
        assert!(!root.join("escape.txt").exists());
        // Only the swapped-in repo remains; no staging leftovers.
        assert_eq!(std::fs::read_dir(&root).unwrap().count(), 1);

        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn gitignore_excludes_root_and_nested_ignored_paths() {
        let dir = temp_dir("agentcity-gitignore");
        std::fs::create_dir_all(dir.join("src/nested")).unwrap();
        std::fs::create_dir_all(dir.join("scratch/deep")).unwrap();
        std::fs::create_dir_all(dir.join("trash/old")).unwrap();
        std::fs::create_dir_all(dir.join(".hidden")).unwrap();

        std::fs::write(dir.join(".gitignore"), "/scratch/\n/trash/\n").unwrap();
        std::fs::write(dir.join("src/.gitignore"), "generated.rs\n").unwrap();
        std::fs::write(dir.join("src/main.rs"), "fn main() {}").unwrap();
        std::fs::write(dir.join("src/generated.rs"), "fn gen() {}").unwrap();
        std::fs::write(dir.join("src/nested/lib.rs"), "pub fn ok() {}").unwrap();
        std::fs::write(dir.join("scratch/deep/noise.py"), "x = 1").unwrap();
        std::fs::write(dir.join("trash/old/stale.md"), "# old").unwrap();
        std::fs::write(dir.join(".hidden/secret.rs"), "fn h() {}").unwrap();

        let (source_files, entries) = collect_dir_inventory(&dir);
        let rel_sources: Vec<String> = source_files
            .iter()
            .map(|p| relative_path(&dir, p))
            .collect();
        assert!(rel_sources.contains(&"src/main.rs".to_string()));
        assert!(rel_sources.contains(&"src/nested/lib.rs".to_string()));
        assert!(!rel_sources.iter().any(|p| p.starts_with("scratch/")));
        assert!(!rel_sources.iter().any(|p| p.starts_with("trash/")));
        assert!(!rel_sources.iter().any(|p| p.ends_with("generated.rs")));
        assert!(!rel_sources.iter().any(|p| p.starts_with(".hidden/")));

        assert!(!entries.iter().any(|e| e.path.starts_with("scratch")));
        assert!(!entries.iter().any(|e| e.path.starts_with("trash")));
        assert!(!entries.iter().any(|e| e.path.ends_with("generated.rs")));
        assert!(entries.iter().any(|e| e.path == "src/main.rs"));

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn gitignore_false_includes_ignored_files_while_keeping_safety() {
        let dir = temp_dir("agentcity-gitignore-off");
        std::fs::create_dir_all(dir.join("src")).unwrap();
        std::fs::create_dir_all(dir.join("scratch")).unwrap();
        std::fs::create_dir_all(dir.join("node_modules/pkg")).unwrap();

        std::fs::write(dir.join(".gitignore"), "/scratch/\n").unwrap();
        std::fs::write(dir.join("src/main.rs"), "fn main() {}").unwrap();
        std::fs::write(dir.join("scratch/notes.md"), "# kept when off").unwrap();
        std::fs::write(dir.join("node_modules/pkg/index.js"), "module.exports = {}").unwrap();

        let (sources_on, entries_on) = collect_dir_inventory_with_options(&dir, true);
        assert!(!sources_on.iter().any(|p| p.ends_with("notes.md")));
        assert!(!entries_on.iter().any(|e| e.path == "scratch/notes.md"));

        let (sources_off, entries_off) = collect_dir_inventory_with_options(&dir, false);
        assert!(sources_off.iter().any(|p| p.ends_with("notes.md")));
        assert!(entries_off.iter().any(|e| e.path == "scratch/notes.md"));
        // Heavy build/vendor folder children remain skipped even with gitignore off.
        assert!(!entries_off.iter().any(|e| e.path.starts_with("node_modules/")));

        std::fs::remove_dir_all(&dir).unwrap();
    }
}
