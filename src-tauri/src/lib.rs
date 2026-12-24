use serde::Serialize;
use serde_json::json;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};

use agentcity_core::{regroup, regroup_folder, LayoutMode};

pub mod analysis;
mod agents;
mod code_search;
mod errors;
mod files;
mod git_view;
mod inspect_ml;
mod log_file;
mod openui;
mod openui_trace;
mod project_watcher;
mod records;
mod router;
mod rpc;
mod search;
mod sqlite_view;
mod speech;
mod translate;
mod turns;

// Many threads allocate at once while a city is analysed; the Windows heap makes them wait.
#[cfg(windows)]
#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;

pub struct AppState {
    db: analysis::Database,
    app_handle: AppHandle,
    openui_streams: openui::ActiveStreams,
    agent_tracker: agents::watcher::AgentTracker,
    ingest_server: agents::ingest::IngestServer,
    project_watcher: project_watcher::ProjectWatcher,
    status_cache: Arc<StatusCache>,
}

/// Which tier of `check_project_status_impl` produced the verdict. Stale
/// verdicts are served from cache, so repeated checks do no disk work.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum StaleCheck {
    /// No saved fingerprint (or git unavailable): the pre-fingerprint rule.
    Fallback,
    /// Served from the in-memory cache; no git call or file scan was made.
    Cached,
    /// `HEAD` differs from the saved fingerprint.
    HeadChanged,
    /// `git status` hash differs from the saved fingerprint.
    StatusChanged,
    /// A file is newer than the analysis start.
    FilesChanged,
    /// Everything matches; not stale.
    Clean,
}

#[derive(Debug)]
pub(crate) struct CachedVerdict {
    /// The saved fingerprint's `started_at`; a new refresh changes it and
    /// invalidates the entry by key mismatch.
    key: String,
    result: ProjectStatusResult,
    checked_at: Instant,
}

/// Clean verdicts are reused for this long so window-focus storms do not
/// rescan; stale verdicts are kept until the next completed refresh.
pub(crate) type StatusCache = Mutex<HashMap<String, CachedVerdict>>;
const CLEAN_CACHE_TTL: Duration = Duration::from_secs(5);
const AUTO_REFRESH_EVENT: &str = "project:auto-refresh";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProjectStatusResult {
    exists: bool,
    is_local: bool,
    resolved_path: Option<String>,
    stale: bool,
    reason: Option<String>,
    changed_files: usize,
    dirty_count: usize,
    head_commit: Option<String>,
    branch: Option<String>,
    analyzed_at: String,
    stale_check: StaleCheck,
}

/// Hands stored JSON to the window as it is: no second parse here, and the web
/// view reads the response body straight into objects.
async fn stored_json(
    load: impl FnOnce() -> Result<Option<String>, String> + Send + 'static,
) -> Result<tauri::ipc::Response, String> {
    let json = tokio::task::spawn_blocking(load)
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| {
            log::error!("Reading a stored snapshot failed: {error}");
            format!("snapshot load failed: {error}")
        })?;
    Ok(tauri::ipc::Response::new(json.unwrap_or_else(|| "null".to_string())))
}

/// The city of a project, without its network.
#[tauri::command]
async fn get_project_snapshot(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<tauri::ipc::Response, String> {
    let db = state.db.clone();
    stored_json(move || db.get_snapshot_slim_json(&project_id)).await
}

/// The network view's data, fetched when that view opens.
#[tauri::command]
async fn get_project_network(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<tauri::ipc::Response, String> {
    let db = state.db.clone();
    stored_json(move || db.get_snapshot_network_json(&project_id)).await
}

/// Where every file of a project goes when the city is grouped by `mode`, or those of one `folder`.
#[tauri::command]
async fn regroup_project(
    state: State<'_, AppState>,
    project_id: String,
    mode: LayoutMode,
    folder: Option<String>,
) -> Result<tauri::ipc::Response, String> {
    let db = state.db.clone();
    stored_json(move || {
        let Some(files) = db.get_snapshot_files(&project_id)? else { return Ok(None) };
        let regrouped = match folder {
            Some(folder) => regroup_folder(&files, &folder, mode),
            None => regroup(&files, mode),
        };
        serde_json::to_string(&regrouped).map(Some).map_err(|error| error.to_string())
    })
    .await
}

fn expand_local_path(input: &str) -> String {
    if input.starts_with('~') {
        dirs::home_dir()
            .map(|home| input.replacen('~', &home.to_string_lossy(), 1))
            .unwrap_or_else(|| input.to_string())
    } else {
        input.to_string()
    }
}

fn cached_repo_dir(repo_url: &str) -> Option<PathBuf> {
    let (owner, repo) = analysis::parse_github_url(repo_url).ok()?;
    analysis::pipeline::repo_cache_dir(&owner, &repo, false).ok()
}

fn git_command(repo_dir: &Path) -> tokio::process::Command {
    analysis::pipeline::process::git(repo_dir).into()
}

fn git_stdout(dir: &Path, args: &[&str]) -> Option<String> {
    let output = analysis::pipeline::process::git_without_content(dir).args(args).output().ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
    (!text.is_empty()).then_some(text)
}

/// Count status records in `git status --porcelain=v1 -z` output: rename and
/// copy records are followed by an extra NUL-separated source-path record.
fn count_status_records(bytes: &[u8]) -> usize {
    let mut count = 0;
    let mut skip_next = false;
    for record in bytes.split(|b| *b == 0) {
        if record.is_empty() {
            continue;
        }
        if skip_next {
            skip_next = false;
            continue;
        }
        if record.starts_with(b"R") || record.starts_with(b"C") {
            skip_next = true;
        }
        count += 1;
    }
    count
}

const STATUS_SCAN_SKIP: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    ".next",
    "dist",
    "build",
    "__pycache__",
    ".venv",
];

/// Walk `dir`, counting files modified after `since`, stopping at `limit`.
/// The walk mirrors what the analyzer actually indexes
/// (`collect_dir_inventory`): `.gitignore` is honored, build/vendor
/// directories are skipped, and hidden directories are skipped.
fn count_files_newer_than_with_options(
    dir: &Path,
    since: std::time::SystemTime,
    limit: usize,
    respect_gitignore: bool,
) -> usize {
    let mut builder = ignore::WalkBuilder::new(dir);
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
            if entry.file_type().is_some_and(|ft| ft.is_dir()) {
                if let Some(name) = entry.file_name().to_str() {
                    if STATUS_SCAN_SKIP.contains(&name) || name.starts_with('.') {
                        return false;
                    }
                }
            }
            true
        });
    let mut found = 0;
    for entry in builder.build().flatten() {
        if !entry.file_type().is_some_and(|ft| ft.is_file()) {
            continue;
        }
        if entry
            .metadata()
            .ok()
            .and_then(|meta| meta.modified().ok())
            .is_some_and(|mtime| mtime > since)
        {
            found += 1;
            if found >= limit {
                break;
            }
        }
    }
    found
}

/// Lazy, change-driven staleness check. The cheapest test runs first
/// and the check stops at the first sign of change; the verdict is cached per
/// project under the saved fingerprint's `started_at`, so a stale verdict is
/// served without any git call or walk until the next completed refresh, and
/// a clean verdict is reused for `CLEAN_CACHE_TTL` so repeated window focus
/// does not rescan. The watcher's change handler flips cached verdicts
/// directly.
fn check_project_status_impl(
    project: &analysis::db::ProjectRecord,
    saved_fp: Option<analysis::pipeline::git_fingerprint::GitFingerprint>,
    cache: &StatusCache,
    now: Instant,
) -> ProjectStatusResult {
    let repo_url = project.repo_url.trim();
    let is_remote = repo_url.starts_with("http://")
        || repo_url.starts_with("https://")
        || repo_url.starts_with("git@")
        || analysis::parse_github_url(repo_url).is_ok();

    let analyzed_at = project.updated_at.clone();
    let analyzed_sys = chrono::DateTime::parse_from_rfc3339(&project.updated_at)
        .ok()
        .map(|dt| std::time::SystemTime::from(dt) + std::time::Duration::from_secs(2));

    let dir_opt: Option<PathBuf> = if !is_remote {
        let p = PathBuf::from(expand_local_path(repo_url));
        if p.is_dir() {
            Some(dunce::canonicalize(&p).unwrap_or(p))
        } else {
            None
        }
    } else {
        cached_repo_dir(repo_url).filter(|d| d.is_dir())
    };

    if !is_remote && dir_opt.is_none() {
        return ProjectStatusResult {
            exists: false,
            is_local: true,
            resolved_path: None,
            stale: true,
            reason: Some("Repository folder not found on disk".to_string()),
            changed_files: 0,
            dirty_count: 0,
            head_commit: None,
            branch: None,
            analyzed_at,
            stale_check: StaleCheck::Fallback,
        };
    }

    let Some(dir) = dir_opt else {
        // Remote GitHub repo without a local cache folder (can still be refreshed from GitHub)
        return ProjectStatusResult {
            exists: true,
            is_local: false,
            resolved_path: None,
            stale: false,
            reason: None,
            changed_files: 0,
            dirty_count: 0,
            head_commit: None,
            branch: None,
            analyzed_at,
            stale_check: StaleCheck::Fallback,
        };
    };

    let resolved_path = Some(files::to_posix(&dir));

    // Tier 1: cached verdict. Keyed by the saved fingerprint's start time; a
    // completed refresh changes the key, so the entry invalidates itself.
    let key = saved_fp
        .as_ref()
        .map(|fp| fp.started_at.clone())
        .filter(|started| !started.is_empty());
    if let Some(key) = key.as_deref() {
        if let Ok(guard) = cache.lock() {
            if let Some(verdict) = guard.get(&project.id) {
                if verdict.key == key
                    && (verdict.result.stale
                        || now.duration_since(verdict.checked_at) < CLEAN_CACHE_TTL)
                {
                    let mut result = verdict.result.clone();
                    result.stale_check = StaleCheck::Cached;
                    return result;
                }
            }
        }
    }

    // One `status` call feeds both the fingerprint digest and the displayed
    // dirty count; one `rev-parse HEAD` feeds the tier comparison and display.
    let status_bytes = analysis::pipeline::process::git(&dir)
        .args(["status", "--porcelain=v1", "-z"])
        .output()
        .ok()
        .filter(|out| out.status.success())
        .map(|out| out.stdout);
    let head_now = git_stdout(&dir, &["rev-parse", "HEAD"]);
    let dirty_count = status_bytes
        .as_deref()
        .map(count_status_records)
        .unwrap_or(0);
    let branch = git_stdout(&dir, &["rev-parse", "--abbrev-ref", "HEAD"])
        .filter(|name| name != "HEAD")
        .or_else(|| git_stdout(&dir, &["symbolic-ref", "--short", "HEAD"]));
    let head_commit = head_now
        .as_ref()
        .map(|sha| sha.chars().take(7).collect::<String>());

    // Tiers 2–4 run only with a saved fingerprint and a readable git repo.
    if let (Some(saved), Some(status_bytes), Some(key)) =
        (saved_fp.as_ref(), status_bytes.as_deref(), key.as_ref())
    {
        let current = (
            head_now.clone(),
            analysis::pipeline::git_fingerprint::status_hash(status_bytes),
        );

        let (stale, reason, changed_files, tier) = if current.0 != saved.head {
            // Tier 2: one comparison decides it, no file scan.
            (
                true,
                Some("New commits since last analysis".to_string()),
                0,
                StaleCheck::HeadChanged,
            )
        } else if current.1 != saved.status_hash {
            // Tier 3: status digest differs, no file scan.
            (
                true,
                Some("Git status changed since last analysis".to_string()),
                0,
                StaleCheck::StatusChanged,
            )
        } else {
            // Tier 4: git looks unchanged; walk against the analysis *start*,
            // not completion, so an edit made while the analysis ran counts.
            let since = chrono::DateTime::parse_from_rfc3339(&saved.started_at)
                .ok()
                .map(std::time::SystemTime::from)
                .or(analyzed_sys)
                .unwrap_or(std::time::SystemTime::UNIX_EPOCH);
            let respect_gitignore = project.respect_gitignore;
            if count_files_newer_than_with_options(&dir, since, 1, respect_gitignore) > 0 {
                (
                    true,
                    Some("Files modified since last analysis".to_string()),
                    1,
                    StaleCheck::FilesChanged,
                )
            } else {
                (false, None, 0, StaleCheck::Clean)
            }
        };

        let result = ProjectStatusResult {
            exists: true,
            is_local: !is_remote,
            resolved_path,
            stale,
            reason,
            changed_files,
            dirty_count,
            head_commit,
            branch,
            analyzed_at,
            stale_check: tier,
        };
        if let Ok(mut guard) = cache.lock() {
            guard.insert(
                project.id.clone(),
                CachedVerdict {
                    key: key.clone(),
                    result: result.clone(),
                    checked_at: now,
                },
            );
        }
        return result;
    }

    // Fallback tier: no saved fingerprint (pre-upgrade projects) or git could
    // not be read. The pre-fingerprint rule, uncached.
    let respect_gitignore = project.respect_gitignore;
    let changed_files = analyzed_sys
        .map(|since| count_files_newer_than_with_options(&dir, since, 200, respect_gitignore))
        .unwrap_or(0);
    let stale = analysis::pipeline::git_fingerprint::compute_project_staleness(
        changed_files,
        dirty_count,
        None,
        None,
    );
    let reason = if changed_files > 0 {
        let count_str = if changed_files >= 200 {
            "200+".to_string()
        } else {
            changed_files.to_string()
        };
        let noun = if changed_files == 1 { "file" } else { "files" };
        Some(format!("{count_str} {noun} modified since last analysis"))
    } else if stale && dirty_count > 0 {
        let noun = if dirty_count == 1 {
            "uncommitted change"
        } else {
            "uncommitted changes"
        };
        Some(format!("{dirty_count} {noun} in working tree"))
    } else {
        None
    };

    ProjectStatusResult {
        exists: true,
        is_local: !is_remote,
        resolved_path,
        stale,
        reason,
        changed_files,
        dirty_count,
        head_commit,
        branch,
        analyzed_at,
        stale_check: StaleCheck::Fallback,
    }
}

/// Canonical folder for reading files in either an analysed local project or
/// a cached GitHub checkout.
pub(crate) fn readable_project_root_path(
    db: &analysis::Database,
    repo_url: &str,
) -> Result<PathBuf, String> {
    if PathBuf::from(expand_local_path(repo_url)).is_dir() {
        return files::local_project_root(db, repo_url);
    }
    if let Some(cached) = cached_repo_dir(repo_url).and_then(|dir| dunce::canonicalize(&dir).ok()) {
        return Ok(cached);
    }
    Err(format!("Project files are not available locally: {repo_url}"))
}

fn is_path_in_known_project(db: &analysis::Database, canonical: &Path) -> bool {
    for project in db.get_projects_by_user("local").unwrap_or_default() {
        let local = PathBuf::from(expand_local_path(&project.repo_url));
        if let Ok(root) = dunce::canonicalize(&local) {
            if canonical.starts_with(&root) {
                return true;
            }
        }
        if let Some(cached) = cached_repo_dir(&project.repo_url).and_then(|d| dunce::canonicalize(&d).ok()) {
            if canonical.starts_with(&cached) {
                return true;
            }
        }
    }
    false
}

fn percent_decode_path(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hi = (bytes[i + 1] as char).to_digit(16);
            let lo = (bytes[i + 2] as char).to_digit(16);
            if let (Some(h), Some(l)) = (hi, lo) {
                out.push(((h << 4) | l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn parse_byte_range(header: &str, total: u64) -> Option<(u64, u64)> {
    let spec = header.trim().strip_prefix("bytes=")?;
    let first = spec.split(',').next()?.trim();
    let (start_s, end_s) = first.split_once('-')?;
    if total == 0 {
        return None;
    }
    if start_s.is_empty() {
        let suffix: u64 = end_s.parse().ok()?;
        if suffix == 0 {
            return None;
        }
        let start = total.saturating_sub(suffix);
        return Some((start, total - 1));
    }
    let start: u64 = start_s.parse().ok()?;
    if start >= total {
        return None;
    }
    let end = if end_s.is_empty() {
        total - 1
    } else {
        end_s.parse::<u64>().ok()?.min(total - 1)
    };
    (start <= end).then_some((start, end))
}

fn handle_media_request(
    app: &AppHandle,
    request: tauri::http::Request<Vec<u8>>,
) -> tauri::http::Response<Vec<u8>> {
    use std::io::{Read, Seek, SeekFrom};

    let bad = |status: u16, msg: &str| {
        tauri::http::Response::builder()
            .status(status)
            .header("Content-Type", "text/plain; charset=utf-8")
            .body(msg.as_bytes().to_vec())
            .unwrap()
    };

    let raw_path = percent_decode_path(request.uri().path());
    // On Windows, URI paths arrive as "/C:/path/..."; strip the leading slash.
    #[cfg(windows)]
    let raw_path = raw_path.strip_prefix('/').unwrap_or(&raw_path).to_string();

    let Ok(canonical) = dunce::canonicalize(&raw_path) else {
        return bad(404, "File not found");
    };
    if !canonical.is_file() {
        return bad(404, "Not a file");
    }
    if canonical
        .components()
        .any(|c| c.as_os_str() == ".git")
        || !files::is_safe_media_extension(&canonical)
    {
        return bad(403, "Unsupported media type");
    }

    let opened_ok = app
        .try_state::<files::OpenedFiles>()
        .is_some_and(|opened| opened.is_allowed(&canonical));
    let cache_ok = !opened_ok && canonical.starts_with(files::archive_cache_dir());
    let project_ok = !opened_ok
        && !cache_ok
        && app
            .try_state::<AppState>()
            .is_some_and(|state| is_path_in_known_project(&state.db, &canonical));

    if !opened_ok && !cache_ok && !project_ok {
        return bad(403, "Forbidden");
    }

    let Ok(mut file) = std::fs::File::open(&canonical) else {
        return bad(404, "Could not open file");
    };
    let Ok(meta) = file.metadata() else {
        return bad(500, "Could not read metadata");
    };
    let total = meta.len();
    let mime = files::mime_for_path(&canonical);
    let csp = if mime == "application/pdf" {
        "default-src 'none'; object-src 'self'; style-src 'unsafe-inline'"
    } else {
        "default-src 'none'; sandbox"
    };

    if let Some(range_hdr) = request
        .headers()
        .get("range")
        .and_then(|v| v.to_str().ok())
    {
        let Some((start, end)) = parse_byte_range(range_hdr, total) else {
            return tauri::http::Response::builder()
                .status(416)
                .header("Content-Range", format!("bytes */{total}"))
                .body(Vec::new())
                .unwrap();
        };
        // Cap a single chunk at 4 MiB so large videos stream smoothly without huge allocations.
        const MAX_CHUNK: u64 = 4 * 1024 * 1024;
        let end = end.min(start.saturating_add(MAX_CHUNK - 1)).min(total - 1);
        let len = (end - start + 1) as usize;
        let mut buf = vec![0u8; len];
        if file.seek(SeekFrom::Start(start)).is_err() || file.read_exact(&mut buf).is_err() {
            return bad(500, "Failed to read media range");
        }
        return tauri::http::Response::builder()
            .status(206)
            .header("Content-Type", mime)
            .header("X-Content-Type-Options", "nosniff")
            .header("Content-Security-Policy", csp)
            .header("Accept-Ranges", "bytes")
            .header("Content-Range", format!("bytes {start}-{end}/{total}"))
            .header("Content-Length", len.to_string())
            .body(buf)
            .unwrap();
    }

    // Full response (for images, small audio, or non-Range clients).
    const MAX_FULL: u64 = 64 * 1024 * 1024;
    if total > MAX_FULL {
        return bad(413, "File requires byte-range streaming");
    }
    let mut buf = Vec::with_capacity(total.min(MAX_FULL) as usize);
    if file.take(MAX_FULL + 1).read_to_end(&mut buf).is_err() {
        return bad(500, "Failed to read file");
    }
    if buf.len() as u64 > MAX_FULL {
        return bad(413, "File requires byte-range streaming");
    }
    tauri::http::Response::builder()
        .status(200)
        .header("Content-Type", mime)
        .header("X-Content-Type-Options", "nosniff")
        .header("Content-Security-Policy", csp)
        .header("Accept-Ranges", "bytes")
        .header("Content-Length", buf.len().to_string())
        .body(buf)
        .unwrap()
}

/// Files passed on a command line (a file association on Windows and Linux, or
/// `agentcity file.md`), relative to `cwd`. The first argument is the program.
fn paths_from_args(args: impl IntoIterator<Item = String>, cwd: &Path) -> Vec<PathBuf> {
    args.into_iter()
        .skip(1)
        .filter(|arg| !arg.starts_with('-'))
        .map(|arg| cwd.join(arg))
        .collect()
}

/// Allow the files to be read, tell the frontend, and bring the window forward.
fn open_files(app: &AppHandle, paths: impl IntoIterator<Item = PathBuf>) {
    let opened = app.state::<files::OpenedFiles>();
    let mut any = false;
    for path in paths {
        any |= opened.add(&path);
    }
    if any {
        let _ = app.emit("opened-files", ());
        show_main_window(app);
    }
}

fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
/// Hide Apple's Writing Tools button that pops up beside selected text.
/// Neither Tauri nor wry exposes `WKWebViewConfiguration.writingToolsBehavior`,
/// so its getter is replaced to answer `NSWritingToolsBehaviorNone` (-1)
/// before any webview is made. A no-op on macOS without Writing Tools.
#[cfg(target_os = "macos")]
fn disable_writing_tools() {
    use objc2::runtime::{AnyClass, Imp, Sel};
    use objc2::sel;

    extern "C-unwind" fn behavior_none(_this: *mut std::ffi::c_void, _cmd: Sel) -> isize {
        -1
    }
    let Some(class) = AnyClass::get(c"WKWebViewConfiguration") else { return };
    let selector = sel!(writingToolsBehavior);
    if class.instance_method(selector).is_none() {
        return;
    }
    // SAFETY: same signature as the method it replaces (NSInteger, self, _cmd).
    unsafe {
        let imp: Imp = std::mem::transmute(behavior_none as extern "C-unwind" fn(*mut std::ffi::c_void, Sel) -> isize);
        objc2::ffi::class_replaceMethod(class as *const AnyClass as *mut AnyClass, selector, imp, c"q@:".as_ptr());
    }
}

/// Keep the "Ask Siri" row out of the menu that opens on selected text. macOS 27 puts it on top
/// of every context menu, and AppKit has no public switch for it: `NSMenu` asks itself whether to
/// make the row, so that answer becomes no. A no-op where the question does not exist.
#[cfg(target_os = "macos")]
fn hide_ask_siri() {
    use objc2::runtime::{AnyClass, Bool, Imp, Sel};
    use objc2::sel;

    extern "C-unwind" fn no(_this: *mut std::ffi::c_void, _cmd: Sel) -> Bool {
        Bool::NO
    }
    let Some(class) = AnyClass::get(c"NSMenu") else { return };
    let Some(method) = class.instance_method(sel!(_assistantFieldShouldBeCreated)) else { return };
    // SAFETY: same signature as the method it replaces (BOOL, self, _cmd).
    unsafe {
        let imp: Imp = std::mem::transmute(no as extern "C-unwind" fn(*mut std::ffi::c_void, Sel) -> Bool);
        method.set_implementation(imp);
    }
}

/// macOS stops a window's web process when memory runs out, which leaves the window blank.
/// Loads the page again, or the first page if this one keeps stopping.
#[cfg(target_os = "macos")]
fn recover_window(webview: &tauri::Webview) {
    static LAST: Mutex<Option<Instant>> = Mutex::new(None);
    let page = webview.url().ok();
    let place = page.as_ref().map(|url| url.path().to_string()).unwrap_or_default();
    errors::record(
        errors::Source::Crash,
        "The window stopped, most likely because memory ran out, and was loaded again.",
        &place,
    );

    let again = LAST
        .lock()
        .ok()
        .and_then(|mut last| last.replace(Instant::now()))
        .is_some_and(|at| at.elapsed() < Duration::from_secs(60));
    let _ = match page {
        Some(mut url) if again => {
            url.set_path("/");
            url.set_query(None);
            webview.navigate(url)
        }
        _ => webview.reload(),
    };
}

/// Has WebView2 draw on the fast graphics card of a PC that has two. Chromium ignores the city's
/// `powerPreference` on Windows, and WebView2 reads its arguments only when the app starts.
/// On battery Windows keeps its own, thriftier choice. With one card this changes nothing.
#[cfg(windows)]
fn use_fast_graphics<R: tauri::Runtime>(context: &mut tauri::Context<R>) {
    // The kernel's SYSTEM_POWER_STATUS: the first byte is 0 on battery.
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetSystemPowerStatus(status: *mut [u32; 3]) -> i32;
    }
    let mut status = [u32::MAX; 3];
    // SAFETY: the array has the size and alignment of SYSTEM_POWER_STATUS.
    let known = unsafe { GetSystemPowerStatus(&mut status) } != 0;
    if known && status[0].to_le_bytes()[0] == 0 {
        return;
    }
    for window in &mut context.config_mut().app.windows {
        // Setting arguments drops wry's own, so the first two are repeated here.
        window.additional_browser_args = Some(
            "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection \
             --autoplay-policy=no-user-gesture-required --force_high_performance_gpu"
                .into(),
        );
    }
}

pub fn run() {
    errors::start();
    #[cfg_attr(not(windows), allow(unused_mut))]
    let mut context = tauri::generate_context!();
    #[cfg(windows)]
    use_fast_graphics(&mut context);
    #[cfg(target_os = "macos")]
    {
        disable_writing_tools();
        hide_ask_siri();
    }

    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.on_web_content_process_terminate(recover_window);
    let app = builder
        // First, so a second launch hands its files to this one and exits before
        // anything else starts (it would otherwise mark our running jobs failed).
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            let paths = paths_from_args(args, Path::new(&cwd));
            if paths.is_empty() {
                show_main_window(app);
            } else {
                open_files(app, paths);
            }
        }))
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .register_uri_scheme_protocol("codecity-media", |ctx, request| {
            handle_media_request(ctx.app_handle(), request)
        })
        .manage(files::OpenedFiles::default())
        .setup(|app| {
            let db = analysis::Database::new()?;
            analysis::pipeline::repo_place::load(&db);
            match db.reap_interrupted_jobs() {
                Ok(0) => {}
                Ok(n) => log::warn!("Marked {n} interrupted analyses as failed"),
                Err(error) => log::warn!("Could not reap interrupted jobs: {error}"),
            }
            match db.prune_agent_history() {
                Ok((0, 0)) => {}
                Ok((sessions, cursors)) => {
                    log::info!("Pruned {sessions} expired agent sessions and {cursors} stale cursors");
                }
                Err(error) => log::warn!("Could not prune agent history: {error}"),
            }
            let handle = app.handle().clone();
            let agent_tracker = agents::watcher::AgentTracker::start(&db, handle.clone());
            let ingest_server = agents::ingest::IngestServer::new(db.clone(), Some(handle.clone()));
            let ingest_boot = ingest_server.clone();
            tauri::async_runtime::spawn(async move {
                ingest_boot.start_if_enabled().await;
            });
            let status_cache: Arc<StatusCache> = Arc::new(Mutex::new(HashMap::new()));
            let watcher_cache = Arc::clone(&status_cache);
            let watcher_handle = handle.clone();
            let on_change = Arc::new(move |project_id: String| {
                // Push, don't poll: flip the cached verdict so status checks
                // never walk the tree while the watcher runs, then notify UI.
                if let Ok(mut guard) = watcher_cache.lock() {
                    if let Some(verdict) = guard.get_mut(&project_id) {
                        verdict.result.stale = true;
                        verdict.result.stale_check = StaleCheck::FilesChanged;
                        verdict.result.reason =
                            Some("Files modified since last analysis".to_string());
                    }
                }
                let _ = watcher_handle.emit(AUTO_REFRESH_EVENT, json!({ "projectId": project_id }));
            });
            let project_watcher = project_watcher::ProjectWatcher::new(
                analysis::pipeline::git_fingerprint::status_fingerprint_in_dir,
                on_change,
            );
            app.manage(AppState {
                db,
                app_handle: handle.clone(),
                openui_streams: openui::ActiveStreams::default(),
                agent_tracker,
                ingest_server,
                project_watcher,
                status_cache,
            });
            if let Ok(cwd) = std::env::current_dir() {
                open_files(&handle, paths_from_args(std::env::args(), &cwd));
            }
            #[cfg(debug_assertions)]
            if let Some(window) = app.get_webview_window("main") {
                window.open_devtools();
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![rpc::rpc, get_project_snapshot, get_project_network, regroup_project])
        .build(context)
        .expect("error while building tauri application");

    app.run(|_app, _event| {
        #[cfg(target_os = "macos")]
        match _event {
            // Finder "Open With", a file association or a drop on the Dock icon
            tauri::RunEvent::Opened { urls } => {
                open_files(_app, urls.into_iter().filter_map(|url| url.to_file_path().ok()));
            }
            tauri::RunEvent::Reopen { has_visible_windows: false, .. } => show_main_window(_app),
            _ => {}
        }
    });
}

#[cfg(test)]
mod check_project_status_tests {
    use super::{check_project_status_impl, StaleCheck, StatusCache};
    use crate::analysis::pipeline::git_fingerprint;
    use std::collections::HashMap;
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::sync::Mutex;
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
    fn git(dir: &Path, args: &[&str]) {
        let ok = std::process::Command::new("git")
            .args(args)
            .current_dir(dir)
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
        assert!(ok, "git {args:?} failed in {}", dir.display());
    }

    fn temp_repo(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "agentcity_status_{}_{}_{}",
            tag,
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.subsec_nanos())
                .unwrap_or(0)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        git(&dir, &["init", "-q"]);
        git(&dir, &["config", "user.email", "t@t.local"]);
        git(&dir, &["config", "user.name", "Test"]);
        fs::write(dir.join("a.txt"), "hello\n").unwrap();
        git(&dir, &["add", "a.txt"]);
        git(&dir, &["commit", "-q", "--no-verify", "-m", "init"]);
        dir
    }

    fn record(dir: &Path, tag: &str) -> crate::analysis::db::ProjectRecord {
        let now = chrono::Utc::now().to_rfc3339();
        crate::analysis::db::ProjectRecord {
            id: format!("proj_{tag}_{}", std::process::id()),
            name: tag.to_string(),
            repo_url: dir.to_string_lossy().to_string(),
            visibility: "PRIVATE".to_string(),
            status: "COMPLETED".to_string(),
            file_count: 1,
            line_count: 1,
            progress: 100.0,
            progress_stage: String::new(),
            progress_message: String::new(),
            files_discovered: 1,
            files_parsed: 1,
            user_id: "local".to_string(),
            error: None,
            created_at: now.clone(),
            respect_gitignore: true,
            updated_at: now,
        }
    }

    /// Writes a file that is clearly newer than everything before it. Linux
    /// stamps files in steps of a few milliseconds, so two quick writes can
    /// carry the same time.
    fn write_later(path: PathBuf, text: &str) {
        fs::write(&path, text).unwrap();
        let later = std::time::SystemTime::now() + Duration::from_secs(1);
        fs::File::options().write(true).open(path).unwrap().set_modified(later).unwrap();
    }

    fn fresh_cache() -> StatusCache {
        Mutex::new(HashMap::new())
    }

    #[test]
    fn check_project_status_dirty_tree_is_not_stale_after_refresh() {
        // The shipped regression: uncommitted edits must not read as stale
        // right after `analysis.refresh`, because the fingerprint captured at
        // analysis start already includes them.
        let dir = temp_repo("dirty_ok");
        fs::write(dir.join("a.txt"), "edited\n").unwrap();
        let saved = git_fingerprint::capture(&dir).expect("capture");
        let project = record(&dir, "dirty_ok");

        let result = check_project_status_impl(&project, Some(saved), &fresh_cache(), Instant::now());
        assert!(!result.stale, "dirty tree after refresh must not be stale: {:?}", result.reason);
        assert_eq!(result.stale_check, StaleCheck::Clean);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn check_project_status_edit_after_fingerprint_reports_files_changed() {
        // A rewrite with identical content leaves HEAD and the status digest
        // unchanged (git compares contents), but the mtime is newer than the
        // analysis start: only tier 4's walk can see it.
        let dir = temp_repo("files");
        let saved = git_fingerprint::capture(&dir).expect("capture");

        write_later(dir.join("a.txt"), "hello\n");
        let project = record(&dir, "files");

        let result = check_project_status_impl(&project, Some(saved), &fresh_cache(), Instant::now());
        assert!(result.stale);
        assert_eq!(result.stale_check, StaleCheck::FilesChanged);
        assert_eq!(result.changed_files, 1, "walk stops at the first newer file");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn check_project_status_edit_to_gitignored_file_is_not_files_changed() {
        // Mirror of `collect_dir_inventory`, which now honors `.gitignore`:
        // gitignored files are excluded from the snapshot, so edits to them
        // must not mark the project stale.
        let dir = temp_repo("ignored_edit");
        fs::write(dir.join(".gitignore"), "ignored.txt\n").unwrap();
        git(&dir, &["add", ".gitignore"]);
        git(&dir, &["commit", "-q", "--no-verify", "-m", "ignore"]);
        let saved = git_fingerprint::capture(&dir).expect("capture");
        write_later(dir.join("ignored.txt"), "x\n");
        let project = record(&dir, "ignored_edit");

        let result = check_project_status_impl(&project, Some(saved), &fresh_cache(), Instant::now());
        assert!(!result.stale, "edit to gitignored file must not be stale: {:?}", result.reason);
        assert_eq!(result.stale_check, StaleCheck::Clean);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn check_project_status_edit_inside_hidden_dir_is_not_files_changed() {
        // Mirror image: files inside hidden directories are never parsed
        // by the analyzer (`in_hidden_dir`), so an mtime-only rewrite
        // there (same content, HEAD/status unchanged) is not a change.
        let dir = temp_repo("hidden_edit");
        fs::create_dir_all(dir.join(".hidden")).unwrap();
        fs::write(dir.join(".hidden/keep.txt"), "x\n").unwrap();
        git(&dir, &["add", ".hidden/keep.txt"]);
        git(&dir, &["commit", "-q", "--no-verify", "-m", "hidden"]);
        let saved = git_fingerprint::capture(&dir).expect("capture");
        write_later(dir.join(".hidden/keep.rs"), "fn main() {}\n");
        // Remove again so git status stays clean; only mtimes could differ.
        fs::remove_file(dir.join(".hidden/keep.rs")).unwrap();
        write_later(dir.join(".hidden/keep.txt"), "x\n");
        let project = record(&dir, "hidden_edit");

        let result = check_project_status_impl(&project, Some(saved), &fresh_cache(), Instant::now());
        assert!(!result.stale, "hidden-dir rewrite must not read stale: {:?}", result.reason);
        assert_eq!(result.stale_check, StaleCheck::Clean);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn check_project_status_new_commit_decides_before_walk() {
        let dir = temp_repo("head");
        let saved = git_fingerprint::capture(&dir).expect("capture");
        fs::write(dir.join("b.txt"), "new\n").unwrap();
        git(&dir, &["add", "b.txt"]);
        git(&dir, &["commit", "-q", "--no-verify", "-m", "second"]);
        let project = record(&dir, "head");

        let result = check_project_status_impl(&project, Some(saved), &fresh_cache(), Instant::now());
        assert!(result.stale);
        assert_eq!(result.stale_check, StaleCheck::HeadChanged);
        assert_eq!(result.reason.as_deref(), Some("New commits since last analysis"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn check_project_status_new_untracked_file_decides_status_changed() {
        let dir = temp_repo("status");
        let saved = git_fingerprint::capture(&dir).expect("capture");
        fs::write(dir.join("loose.txt"), "untracked\n").unwrap();
        let project = record(&dir, "status");

        let result = check_project_status_impl(&project, Some(saved), &fresh_cache(), Instant::now());
        assert!(result.stale);
        assert_eq!(result.stale_check, StaleCheck::StatusChanged);
        assert_eq!(
            result.reason.as_deref(),
            Some("Git status changed since last analysis")
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn check_project_status_stale_verdict_is_cached_until_new_fingerprint() {
        let dir = temp_repo("cached");
        let saved = git_fingerprint::capture(&dir).expect("capture");
        fs::write(dir.join("loose.txt"), "untracked\n").unwrap();
        let project = record(&dir, "cached");
        let cache = fresh_cache();

        let first = check_project_status_impl(&project, Some(saved.clone()), &cache, Instant::now());
        assert_eq!(first.stale_check, StaleCheck::StatusChanged);

        // Revert the change; the stale verdict is still served, no scanning.
        fs::remove_file(dir.join("loose.txt")).unwrap();
        let second = check_project_status_impl(&project, Some(saved.clone()), &cache, Instant::now());
        assert!(second.stale);
        assert_eq!(second.stale_check, StaleCheck::Cached);

        // A new refresh (new fingerprint key) resets the cache by itself.
        let saved2 = git_fingerprint::capture(&dir).expect("capture2");
        assert_ne!(saved.started_at, saved2.started_at);
        let third = check_project_status_impl(&project, Some(saved2), &cache, Instant::now());
        assert!(!third.stale);
        assert_eq!(third.stale_check, StaleCheck::Clean);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn check_project_status_clean_verdict_reuses_ttl_then_recomputes() {
        let dir = temp_repo("ttl");
        let saved = git_fingerprint::capture(&dir).expect("capture");
        let project = record(&dir, "ttl");
        let cache = fresh_cache();
        let t0 = Instant::now();

        let first = check_project_status_impl(&project, Some(saved.clone()), &cache, t0);
        assert_eq!(first.stale_check, StaleCheck::Clean);
        let within = check_project_status_impl(
            &project,
            Some(saved.clone()),
            &cache,
            t0 + Duration::from_secs(1),
        );
        assert_eq!(within.stale_check, StaleCheck::Cached, "clean verdict reused < 5s");
        let after = check_project_status_impl(
            &project,
            Some(saved),
            &cache,
            t0 + Duration::from_secs(6),
        );
        assert_eq!(after.stale_check, StaleCheck::Clean, "recomputed past the TTL");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn check_project_status_without_saved_fingerprint_uses_fallback_rule() {
        let dir = temp_repo("fallback");
        fs::write(dir.join("a.txt"), "edited\n").unwrap();
        let project = record(&dir, "fallback");

        let result = check_project_status_impl(&project, None, &fresh_cache(), Instant::now());
        assert!(result.stale, "dirty tree + no fingerprint → old rule says stale");
        assert_eq!(result.stale_check, StaleCheck::Fallback);
        assert!(result
            .reason
            .as_deref()
            .is_some_and(|r| r.contains("working tree")));
        let _ = fs::remove_dir_all(&dir);
    }
}

#[cfg(all(test, target_os = "macos"))]
mod menu_tests {
    use objc2::runtime::{AnyClass, Bool, Sel};
    use objc2::sel;

    #[test]
    fn menus_have_no_ask_siri_row() {
        super::hide_ask_siri();
        let class = AnyClass::get(c"NSMenu").expect("AppKit is loaded");
        let selector = sel!(_assistantFieldShouldBeCreated);
        // macOS before 27 does not have the row
        let Some(method) = class.instance_method(selector) else { return };
        // SAFETY: the replacement reads neither of its arguments.
        let answer = unsafe {
            std::mem::transmute::<objc2::runtime::Imp, extern "C-unwind" fn(*mut std::ffi::c_void, Sel) -> Bool>(method.implementation())
        };
        assert!(!answer(std::ptr::null_mut(), selector).as_bool());
    }
}
