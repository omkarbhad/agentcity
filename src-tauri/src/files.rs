//! File editing for local projects: write, create, delete (to the OS Trash) and
//! rename, always confined to the project's folder. Also the list of single
//! files the user opened with Agentcity from the OS.
//!
//! Errors are plain strings because the UI shows them to the user as-is.

use std::collections::HashSet;
use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

use crate::analysis;

pub const MAX_WRITE_BYTES: usize = 5 * 1024 * 1024;
/// The viewer reads whole files into memory; refuse anything bigger.
pub const MAX_READ_BYTES: u64 = 10 * 1024 * 1024;

/// Largest document read whole for a viewer that needs all of it, such as the JSON tree.
const MAX_DOCUMENT_BYTES: u64 = 50 * 1024 * 1024;

/// A text file, refused when it is not a regular file or is over `MAX_READ_BYTES`.
pub fn read_text(path: &Path) -> Result<String, String> {
    read_text_within(path, MAX_READ_BYTES)
}

/// A document to look at but not edit, so it may be larger than `read_text` allows.
pub fn read_document(path: &Path) -> Result<String, String> {
    read_text_within(path, MAX_DOCUMENT_BYTES)
}

fn read_text_within(path: &Path, limit: u64) -> Result<String, String> {
    let meta = std::fs::metadata(path).map_err(|error| format!("Failed to read {}: {error}", path.display()))?;
    if !meta.is_file() {
        return Err(format!("Not a file: {}", path.display()));
    }
    if meta.len() > limit {
        return Err(format!(
            "File is too large to open ({:.1} MB; the limit is {} MB).",
            meta.len() as f64 / (1024.0 * 1024.0),
            limit / (1024 * 1024)
        ));
    }
    std::fs::read_to_string(path).map_err(|error| match error.kind() {
        std::io::ErrorKind::InvalidData => "This file is not text, or uses an old text encoding, so it can't be shown here.".to_string(),
        _ => format!("Failed to read {}: {error}", path.display()),
    })
}

/// Files the user opened with Agentcity from the OS: Finder "Open With" or a file
/// association, the command line, a second launch, or the native file dialog.
/// Only these can be read outside an analysed project. The frontend can read and
/// list them but never add one, so a compromised page can't widen the set.
#[derive(Default)]
pub struct OpenedFiles(Mutex<Opened>);

#[derive(Default)]
struct Opened {
    allowed: HashSet<PathBuf>,
    /// Root folders of files opened from the OS, so the Explorer sidebar can
    /// browse sibling/project files without opening the whole filesystem.
    allowed_roots: HashSet<PathBuf>,
    /// Opened but not yet shown; the frontend takes these when it is ready.
    pending: Vec<String>,
}

/// A path as the frontend gets it: with `/` on Windows too, so it splits the same everywhere.
/// Windows takes both kinds of slash when the path comes back.
pub(crate) fn to_posix(path: &Path) -> String {
    let text = path.to_string_lossy();
    if cfg!(windows) {
        text.replace('\\', "/")
    } else {
        text.into_owned()
    }
}

/// Find the natural workspace root for an opened file: the nearest enclosing
/// `.git` directory (stopping before the user's home or filesystem root), or
/// the file's own parent folder when it isn't in a git repo; NEVER `$HOME`,
/// filesystem root `/`, or shared OS directories (`Desktop`, `Downloads`, `Documents`, etc.).
fn opened_file_root(canonical_file: &Path) -> Option<PathBuf> {
    let parent = canonical_file.parent()?;
    parent.parent()?;
    let home = dirs::home_dir().and_then(|h| dunce::canonicalize(&h).ok());
    if home.as_deref() == Some(parent) {
        return None;
    }

    let mut cur = Some(parent);
    while let Some(dir) = cur {
        if dir.parent().is_none() {
            break;
        }
        if home.as_deref() == Some(dir) {
            break;
        }
        if dir.join(".git").exists() {
            return Some(dir.to_path_buf());
        }
        cur = dir.parent();
    }

    // Refuse auto-widening to top-level shared OS folders directly under $HOME.
    if let Some(ref home_dir) = home {
        if parent.parent() == Some(home_dir.as_path()) {
            const SHARED_HOME_DIRS: &[&str] = &[
                "Desktop",
                "Downloads",
                "Documents",
                "Library",
                "Pictures",
                "Movies",
                "Music",
                "Public",
                "Applications",
            ];
            if parent
                .file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| SHARED_HOME_DIRS.iter().any(|d| d.eq_ignore_ascii_case(n)))
            {
                return None;
            }
        }
    }

    Some(parent.to_path_buf())
}

/// Explicit passive media/image allowlist for `codecity-media://`.
/// Never serves active web content (HTML, SVG, JS) or config/secret files.
pub fn is_safe_media_extension(path: &Path) -> bool {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    matches!(
        ext.as_str(),
        "png"
            | "jpg"
            | "jpeg"
            | "gif"
            | "webp"
            | "avif"
            | "ico"
            | "bmp"
            | "svg"
            | "pdf"
            | "mp4"
            | "webm"
            | "mov"
            | "m4v"
            | "ogv"
            | "mp3"
            | "wav"
            | "ogg"
            | "m4a"
            | "flac"
            | "aac"
            | "opus"
    )
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedTreeEntry {
    pub path: String,
    pub is_file: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub lazy: bool,
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileStat {
    pub size: u64,
    pub mime: String,
    pub is_binary: bool,
    /// Too large for the editor; viewers read it from disk as it scrolls instead.
    pub too_large: bool,
    pub absolute_path: String,
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedFileTree {
    pub root: String,
    pub root_name: String,
    pub active_relative: String,
    pub entries: Vec<OpenedTreeEntry>,
    pub truncated: bool,
}

const MAX_OPENED_TREE_ENTRIES: usize = 25_000;

/// MIME type inferred from file extension for media streaming and file stats.
pub fn mime_for_path(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "ogv" => "video/ogg",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" | "opus" => "audio/ogg",
        "m4a" | "aac" => "audio/mp4",
        "flac" => "audio/flac",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "ico" => "image/x-icon",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        "html" | "htm" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" | "cjs" => "text/javascript; charset=utf-8",
        "json" | "jsonc" | "webmanifest" => "application/json; charset=utf-8",
        "ipynb" => "application/x-ipynb+json; charset=utf-8",
        "pdf" => "application/pdf",
        "wasm" => "application/wasm",
        "zip" => "application/zip",
        "md" | "markdown" | "mdx" => "text/markdown; charset=utf-8",
        _ => "application/octet-stream",
    }
}

/// Inspect a file's size, MIME type, and whether its leading bytes look binary.
pub fn stat_file(canonical: &Path) -> Result<FileStat, String> {
    let meta = std::fs::metadata(canonical)
        .map_err(|error| format!("Failed to stat {}: {error}", canonical.display()))?;
    if !meta.is_file() {
        return Err(format!("Not a file: {}", canonical.display()));
    }
    let mime = mime_for_path(canonical).to_string();
    let is_binary = if mime.starts_with("video/")
        || mime.starts_with("audio/")
        || (mime.starts_with("image/") && mime != "image/svg+xml")
        || mime == "application/pdf"
        || mime == "application/wasm"
        || mime == "application/zip"
    {
        true
    } else {
        let mut buf = [0u8; 4096];
        let n = std::fs::File::open(canonical)
            .and_then(|mut f| std::io::Read::read(&mut f, &mut buf))
            .unwrap_or(0);
        buf[..n].contains(&0)
    };
    Ok(FileStat {
        size: meta.len(),
        mime,
        is_binary,
        too_large: meta.len() > MAX_READ_BYTES,
        absolute_path: to_posix(canonical),
    })
}

/// Resolve a relative directory or file inside `root` for read-only browsing
/// (still rejects `..`, absolute paths, and symlink escapes outside `root`).
pub fn resolve_readable_in_root(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let trimmed = relative.trim();
    if trimmed.is_empty() || trimmed == "." {
        return Ok(root.to_path_buf());
    }
    if trimmed.contains('\0') || trimmed.contains('\\') {
        return Err(format!("Invalid path: {relative}"));
    }
    let mut joined = root.to_path_buf();
    for component in Path::new(trimmed).components() {
        match component {
            Component::Normal(name) => joined.push(name),
            Component::CurDir => {}
            Component::ParentDir => {
                return Err(format!("Path may not contain '..': {relative}"))
            }
            Component::RootDir | Component::Prefix(_) => {
                return Err(format!("Path must be relative: {relative}"))
            }
        }
    }
    let canonical = dunce::canonicalize(&joined)
        .map_err(|error| format!("Cannot resolve {relative}: {error}"))?;
    if !canonical.starts_with(root) {
        return Err(format!("Path leaves the project folder: {relative}"));
    }
    Ok(canonical)
}

/// List immediate children of `relative_dir` inside `root` (for lazy-expanding
/// heavy folders like `node_modules`, `.git`, `target`, or `.next`).
pub fn list_dir_entries(root: &Path, relative_dir: &str) -> Result<Vec<OpenedTreeEntry>, String> {
    let target = resolve_readable_in_root(root, relative_dir)?;
    if !target.is_dir() {
        return Err(format!("Not a directory: {relative_dir}"));
    }
    let prefix = relative_dir.trim().trim_matches('/');
    let mut entries = Vec::new();
    let rd = std::fs::read_dir(&target)
        .map_err(|error| format!("Failed to read directory {relative_dir}: {error}"))?;
    for child in rd.flatten() {
        let Ok(ft) = child.file_type() else { continue };
        let is_file = ft.is_file();
        let is_dir = ft.is_dir();
        if !is_file && !is_dir {
            continue;
        }
        let name = child.file_name().to_string_lossy().into_owned();
        let path = if prefix.is_empty() {
            name
        } else {
            format!("{prefix}/{name}")
        };
        entries.push(OpenedTreeEntry {
            path,
            is_file,
            lazy: is_dir,
        });
        if entries.len() >= 2_000 {
            break;
        }
    }
    entries.sort_by(|a, b| a.is_file.cmp(&b.is_file).then_with(|| a.path.cmp(&b.path)));
    Ok(entries)
}

fn is_heavy_dir(name: &str) -> bool {
    name.eq_ignore_ascii_case(".git") || agentcity_core::discovery::should_skip_dir(name)
}

fn path_is_inside_allowed_root(canonical: &Path, roots: &HashSet<PathBuf>) -> bool {
    roots.iter().any(|root| canonical.starts_with(root))
}

impl OpenedFiles {
    /// Record a file the OS handed us. Returns false for anything that isn't a file.
    pub fn add(&self, path: &Path) -> bool {
        let Ok(path) = dunce::canonicalize(path) else { return false };
        if !path.is_file() {
            return false;
        }
        let root = opened_file_root(&path);
        let Ok(mut opened) = self.0.lock() else { return false };
        opened.pending.push(to_posix(&path));
        opened.allowed.insert(path);
        if let Some(root) = root {
            opened.allowed_roots.insert(root);
        }
        true
    }

    pub fn take_pending(&self) -> Vec<String> {
        self.0.lock().map(|mut opened| std::mem::take(&mut opened.pending)).unwrap_or_default()
    }

    pub fn is_allowed(&self, canonical: &Path) -> bool {
        self.0
            .lock()
            .map(|opened| {
                opened.allowed.contains(canonical)
                    || path_is_inside_allowed_root(canonical, &opened.allowed_roots)
            })
            .unwrap_or(false)
    }

    pub fn root_for(&self, canonical: &Path) -> Option<PathBuf> {
        self.0
            .lock()
            .ok()
            .and_then(|opened| {
                opened
                    .allowed_roots
                    .iter()
                    .filter(|r| canonical.starts_with(r))
                    .max_by_key(|r| r.as_os_str().len())
                    .cloned()
            })
            .or_else(|| opened_file_root(canonical))
    }

    pub fn read(&self, path: &str) -> Result<String, String> {
        let canonical = dunce::canonicalize(path)
            .map_err(|error| format!("Failed to open {path}: {error}"))?;
        if !self.is_allowed(&canonical) {
            return Err(format!("This file was not opened with Agentcity: {path}"));
        }
        read_text(&canonical)
    }

    /// Build the directory tree around an opened file for the Explorer sidebar.
    /// Zero files are skipped: gitignored files are included, and heavy build/vendor
    /// directories are emitted as `lazy: true` so they can be expanded on click.
    pub fn tree(&self, path: &str) -> Result<OpenedFileTree, String> {
        let canonical = dunce::canonicalize(path)
            .map_err(|error| format!("Failed to open {path}: {error}"))?;
        if !self.is_allowed(&canonical) {
            return Err(format!("This file was not opened with Agentcity: {path}"));
        }
        let root = self
            .root_for(&canonical)
            .ok_or_else(|| format!("Cannot determine folder for {path}"))?;

        let active_relative = canonical
            .strip_prefix(&root)
            .map(|p| p.to_string_lossy().replace('\\', "/"))
            .unwrap_or_default();

        let root_name = root
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| root.to_string_lossy().into_owned());

        let mut entries = Vec::new();
        let mut truncated = false;

        fn walk_dir(
            root: &Path,
            dir: &Path,
            entries: &mut Vec<OpenedTreeEntry>,
            truncated: &mut bool,
        ) {
            let Ok(rd) = std::fs::read_dir(dir) else { return };
            let mut children: Vec<_> = rd.flatten().collect();
            children.sort_by_key(|e| e.file_name());
            for child in children {
                if entries.len() >= MAX_OPENED_TREE_ENTRIES {
                    *truncated = true;
                    return;
                }
                let Ok(ft) = child.file_type() else { continue };
                let is_file = ft.is_file();
                let is_dir = ft.is_dir();
                if !is_file && !is_dir {
                    continue;
                }
                let child_path = child.path();
                let Ok(rel) = child_path.strip_prefix(root) else { continue };
                let rel_str = rel.to_string_lossy().replace('\\', "/");
                if rel_str.is_empty() {
                    continue;
                }
                let name = child.file_name().to_string_lossy().into_owned();
                if is_dir && is_heavy_dir(&name) {
                    entries.push(OpenedTreeEntry {
                        path: rel_str,
                        is_file: false,
                        lazy: true,
                    });
                    continue;
                }
                entries.push(OpenedTreeEntry {
                    path: rel_str,
                    is_file,
                    lazy: false,
                });
                if is_dir {
                    walk_dir(root, &child_path, entries, truncated);
                }
            }
        }

        walk_dir(&root, &root, &mut entries, &mut truncated);

        Ok(OpenedFileTree {
            root: to_posix(&root),
            root_name,
            active_relative,
            entries,
            truncated,
        })
    }
}

pub const GITHUB_READ_ONLY: &str =
    "This project is a GitHub download; files are read-only. Analyze a local folder to edit.";

/// The canonical folder of an analysed local project, or why it can't be edited.
pub fn local_project_root(db: &analysis::Database, repo_url: &str) -> Result<PathBuf, String> {
    let known = db
        .get_projects_by_user("local")
        .unwrap_or_default()
        .iter()
        .any(|project| project.repo_url == repo_url);
    let folder = PathBuf::from(crate::expand_local_path(repo_url));

    if !(known && folder.is_dir()) && analysis::parse_github_url(repo_url).is_ok() {
        return Err(GITHUB_READ_ONLY.to_string());
    }
    if !known {
        return Err(format!("Not an analysed project: {repo_url}"));
    }
    if !folder.is_dir() {
        return Err(format!(
            "Project folder not found: {repo_url}. It may have been moved or deleted."
        ));
    }
    dunce::canonicalize(&folder)
        .map_err(|error| format!("Cannot open project folder {repo_url}: {error}"))
}

/// Resolve `relative` inside `root` (already canonical) for editing.
///
/// Rejects absolute paths, `..`, anything under `.git/`, and anything whose
/// existing part resolves (through symlinks) outside `root`. The path does not
/// need to exist: the nearest existing ancestor is resolved and the rest is
/// appended. The final component is kept as-is (not followed), so deleting or
/// renaming a symlink acts on the link, but if it exists its target must also
/// be inside `root`.
pub fn resolve_in_root(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let invalid = || format!("Invalid file path: {relative}");
    if relative.trim().is_empty() || relative.contains('\0') || relative.contains('\\') {
        return Err(invalid());
    }
    let mut names = Vec::new();
    for component in Path::new(relative).components() {
        match component {
            Component::Normal(name) => names.push(name),
            Component::CurDir => {}
            Component::ParentDir => {
                return Err(format!("File path may not contain '..': {relative}"))
            }
            Component::RootDir | Component::Prefix(_) => {
                return Err(format!("File path must be relative to the project: {relative}"))
            }
        }
    }
    let Some((last, parents)) = names.split_last() else {
        return Err(invalid());
    };

    let inside = |path: &Path| -> Result<(), String> {
        let rest = path
            .strip_prefix(root)
            .map_err(|_| format!("File path leaves the project folder: {relative}"))?;
        if rest
            .components()
            .any(|c| c.as_os_str().to_string_lossy().eq_ignore_ascii_case(".git"))
        {
            return Err(format!("Files inside .git/ can't be edited: {relative}"));
        }
        Ok(())
    };

    let mut dir = root.to_path_buf();
    let mut exists = true;
    for name in parents {
        dir.push(name);
        if exists && std::fs::symlink_metadata(&dir).is_ok() {
            dir = dunce::canonicalize(&dir)
                .map_err(|error| format!("Cannot resolve {relative}: {error}"))?;
        } else {
            exists = false;
        }
        inside(&dir)?;
    }

    let full = dir.join(last);
    inside(&full)?;
    if exists && std::fs::symlink_metadata(&full).is_ok() {
        let target = dunce::canonicalize(&full)
            .map_err(|error| format!("Cannot resolve {relative}: {error}"))?;
        inside(&target)?;
    }
    Ok(full)
}

fn check_size(content: &str) -> Result<(), String> {
    if content.len() > MAX_WRITE_BYTES {
        return Err(format!(
            "File is too large to save ({:.1} MB; the limit is 5 MB).",
            content.len() as f64 / (1024.0 * 1024.0)
        ));
    }
    Ok(())
}

pub fn write(root: &Path, file_path: &str, content: &str) -> Result<(), String> {
    check_size(content)?;
    let path = resolve_in_root(root, file_path)?;
    if !path.is_file() {
        return Err(format!("File not found: {file_path}"));
    }
    std::fs::write(&path, content).map_err(|error| format!("Could not save {file_path}: {error}"))
}

pub fn create(root: &Path, file_path: &str, content: &str) -> Result<(), String> {
    check_size(content)?;
    let path = resolve_in_root(root, file_path)?;
    if std::fs::symlink_metadata(&path).is_ok() {
        return Err(format!("A file or folder named {file_path} already exists."));
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|error| format!("Could not create folders for {file_path}: {error}"))?;
    }
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .map_err(|error| match error.kind() {
            std::io::ErrorKind::AlreadyExists => {
                format!("A file or folder named {file_path} already exists.")
            }
            _ => format!("Could not create {file_path}: {error}"),
        })?;
    file.write_all(content.as_bytes())
        .map_err(|error| format!("Could not write {file_path}: {error}"))
}

pub fn create_dir(root: &Path, dir_path: &str) -> Result<(), String> {
    let path = resolve_in_root(root, dir_path)?;
    if std::fs::symlink_metadata(&path).is_ok() {
        return Err(format!("A file or folder named {dir_path} already exists."));
    }
    std::fs::create_dir_all(&path)
        .map_err(|error| format!("Could not create folder {dir_path}: {error}"))
}

fn unique_copy_path(parent: &Path, file_name: &str, is_dir: bool) -> PathBuf {
    let (stem, ext) = if is_dir {
        (file_name.to_string(), String::new())
    } else if let Some(idx) = file_name.rfind('.') {
        if idx == 0 {
            (file_name.to_string(), String::new())
        } else {
            (file_name[..idx].to_string(), file_name[idx..].to_string())
        }
    } else {
        (file_name.to_string(), String::new())
    };
    let first = parent.join(format!("{stem}-copy{ext}"));
    if std::fs::symlink_metadata(&first).is_err() {
        return first;
    }
    let mut n = 2usize;
    loop {
        let candidate = parent.join(format!("{stem}-copy-{n}{ext}"));
        if std::fs::symlink_metadata(&candidate).is_err() {
            return candidate;
        }
        n += 1;
    }
}

fn copy_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    let meta = std::fs::symlink_metadata(src)
        .map_err(|error| format!("Could not inspect {}: {error}", src.display()))?;
    if meta.is_symlink() {
        // The link is copied, not what it points to, so a copy never pulls in files from elsewhere.
        let target = std::fs::read_link(src)
            .map_err(|error| format!("Could not read the link {}: {error}", src.display()))?;
        #[cfg(unix)]
        let made = std::os::unix::fs::symlink(&target, dst);
        #[cfg(windows)]
        let made = if src.is_dir() {
            std::os::windows::fs::symlink_dir(&target, dst)
        } else {
            std::os::windows::fs::symlink_file(&target, dst)
        };
        return made.map_err(|error| format!("Could not copy the link {}: {error}", src.display()));
    }
    if meta.is_dir() {
        std::fs::create_dir_all(dst)
            .map_err(|error| format!("Could not create folder {}: {error}", dst.display()))?;
        for entry in std::fs::read_dir(src)
            .map_err(|error| format!("Could not read folder {}: {error}", src.display()))?
        {
            let entry = entry.map_err(|error| format!("Could not read entry: {error}"))?;
            copy_recursive(&entry.path(), &dst.join(entry.file_name()))?;
        }
        Ok(())
    } else {
        if let Some(parent) = dst.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|error| format!("Could not create parent folder: {error}"))?;
        }
        std::fs::copy(src, dst)
            .map(|_| ())
            .map_err(|error| format!("Could not copy {}: {error}", src.display()))
    }
}

/// Copies `src` to `dst`, which must not exist yet. A copy that fails halfway is removed again.
fn copy_new(src: &Path, dst: &Path) -> Result<(), String> {
    copy_recursive(src, dst).inspect_err(|_| {
        let _ = if dst.is_dir() { std::fs::remove_dir_all(dst) } else { std::fs::remove_file(dst) };
    })
}

/// Where a copy of `src` goes in `dest`: under its own name, or the next free one.
fn free_copy_path(src: &Path, dest: &Path) -> Result<PathBuf, String> {
    let meta = std::fs::symlink_metadata(src).map_err(|_| format!("File or folder not found: {}", src.display()))?;
    let name = src
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| format!("Invalid path: {}", src.display()))?;
    let direct = dest.join(name);
    Ok(if std::fs::symlink_metadata(&direct).is_err() {
        direct
    } else {
        unique_copy_path(dest, name, meta.is_dir())
    })
}

fn rel_from_root(root: &Path, path: &Path) -> String {
    let canon_root = dunce::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
    path.strip_prefix(&canon_root)
        .or_else(|_| path.strip_prefix(root))
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

pub fn duplicate(root: &Path, rel_path: &str) -> Result<String, String> {
    if rel_path.trim().is_empty() {
        return Err("Cannot duplicate the project root.".into());
    }
    let src = resolve_in_root(root, rel_path)?;
    let meta = std::fs::symlink_metadata(&src)
        .map_err(|_| format!("File or folder not found: {rel_path}"))?;
    let parent = src
        .parent()
        .ok_or_else(|| format!("Cannot duplicate {rel_path}."))?;
    let file_name = src
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| format!("Invalid path: {rel_path}"))?;
    let dst = unique_copy_path(parent, file_name, meta.is_dir());
    copy_new(&src, &dst)?;
    Ok(rel_from_root(root, &dst))
}

pub fn copy_into(root: &Path, from_paths: &[String], dest_dir: &str) -> Result<Vec<String>, String> {
    let dest = if dest_dir.trim().is_empty() {
        dunce::canonicalize(root).unwrap_or_else(|_| root.to_path_buf())
    } else {
        resolve_in_root(root, dest_dir)?
    };
    if !dest.is_dir() {
        return Err(format!("Destination folder not found: {dest_dir}"));
    }
    let canon_dest = dunce::canonicalize(&dest).unwrap_or_else(|_| dest.clone());
    let mut created = Vec::new();
    for rel in from_paths {
        if rel.trim().is_empty() {
            return Err("Cannot copy the project root.".into());
        }
        let src = resolve_in_root(root, rel)?;
        let meta = std::fs::symlink_metadata(&src)
            .map_err(|_| format!("File or folder not found: {rel}"))?;
        let canon_src = dunce::canonicalize(&src).unwrap_or_else(|_| src.clone());
        if meta.is_dir() && canon_dest.starts_with(&canon_src) {
            return Err(format!("Can't copy {rel} into itself."));
        }
        let dst = free_copy_path(&src, &dest)?;
        copy_new(&src, &dst)?;
        created.push(rel_from_root(root, &dst));
    }
    Ok(created)
}

pub fn reveal_in_os(root: &Path, rel_path: &str) -> Result<(), String> {
    let target = if rel_path.trim().is_empty() {
        dunce::canonicalize(root).unwrap_or_else(|_| root.to_path_buf())
    } else {
        resolve_in_root(root, rel_path)?
    };
    if std::fs::symlink_metadata(&target).is_err() {
        return Err(format!("Path not found: {rel_path}"));
    }
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = std::process::Command::new("open");
        c.arg("-R").arg(&target);
        c
    };
    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = std::process::Command::new("explorer");
        // Explorer wants the quotes around the path only, not around the whole argument.
        std::os::windows::process::CommandExt::raw_arg(&mut c, format!("/select,\"{}\"", target.display()));
        c
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut cmd = {
        let open_target = if target.is_dir() {
            &target
        } else {
            target.parent().unwrap_or(&target)
        };
        let mut c = std::process::Command::new("xdg-open");
        c.arg(open_target);
        c
    };
    cmd.spawn()
        .map(|_| ())
        .map_err(|error| format!("Could not reveal {rel_path}: {error}"))
}

pub fn delete(root: &Path, file_path: &str) -> Result<(), String> {
    let path = resolve_in_root(root, file_path)?;
    if std::fs::symlink_metadata(&path).is_err() {
        return Err(format!("File not found: {file_path}"));
    }
    #[cfg(target_os = "macos")]
    let context = {
        use trash::macos::{DeleteMethod, TrashContextExtMacos};
        let mut context = trash::TrashContext::default();
        // NSFileManager needs no Finder automation permission and makes no sound.
        context.set_delete_method(DeleteMethod::NsFileManager);
        context
    };
    #[cfg(not(target_os = "macos"))]
    let context = trash::TrashContext::default();
    context
        .delete(&path)
        .map_err(|error| format!("Could not move {file_path} to the Trash: {error}"))
}

/// The item at an absolute path. Links above it are followed, but an item that is a link stays that link:
/// moving or deleting it must not touch what it points to. Refuses `/` and the home folder.
fn local_item(raw: &str) -> Result<PathBuf, String> {
    let path = Path::new(raw);
    if std::fs::symlink_metadata(path).is_err() {
        return Err(format!("Path not found: {raw}"));
    }
    let resolve = |p: &Path| dunce::canonicalize(p).map_err(|error| format!("Path not found: {raw} ({error})"));
    let item = match (path.parent(), path.file_name()) {
        (Some(parent), Some(name)) => resolve(parent)?.join(name),
        _ => resolve(path)?,
    };
    if item.parent().is_none() {
        return Err("The top folder of the disk stays where it is.".into());
    }
    if dirs::home_dir().and_then(|h| dunce::canonicalize(&h).ok()).as_ref() == Some(&item) {
        return Err("Your home folder stays where it is.".into());
    }
    Ok(item)
}

/// Copies local files and folders into `dest_dir`; a taken name gets "-copy". Returns the new paths.
pub fn copy_local_paths(paths: &[String], dest_dir: &str) -> Result<Vec<String>, String> {
    let dest = dunce::canonicalize(dest_dir).map_err(|error| format!("Folder not found: {dest_dir} ({error})"))?;
    if !dest.is_dir() {
        return Err(format!("{dest_dir} is not a folder."));
    }
    let items = paths.iter().map(|raw| local_item(raw)).collect::<Result<Vec<_>, _>>()?;
    if let Some(item) = items.iter().find(|item| dest.starts_with(item)) {
        return Err(format!("Can't copy {} into itself.", item.file_name().unwrap_or_default().to_string_lossy()));
    }
    let mut created = Vec::new();
    for item in items {
        let dst = free_copy_path(&item, &dest)?;
        copy_new(&item, &dst)?;
        created.push(to_posix(&dst));
    }
    Ok(created)
}

/// Makes a new folder in `parent` with the first free name ("untitled folder", "untitled folder 2") and
/// returns its path.
pub fn create_local_folder(parent: &str) -> Result<String, String> {
    let parent = dunce::canonicalize(parent).map_err(|error| format!("Folder not found: {parent} ({error})"))?;
    for n in 1..1000 {
        let name = if n == 1 { "untitled folder".to_string() } else { format!("untitled folder {n}") };
        let path = parent.join(name);
        match std::fs::create_dir(&path) {
            Ok(()) => return Ok(to_posix(&path)),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(format!("Could not create a folder here: {error}")),
        }
    }
    Err("Could not find a free name for the folder.".into())
}

/// Moves one or more absolute local paths (files or folders) to the OS Trash.
/// Refuses to trash `/` or the user's home directory as a safety guard.
pub fn trash_local_paths(paths: &[String]) -> Result<Vec<String>, String> {
    // Check everything first, so one bad path does not leave the job half done.
    let items = paths.iter().map(|raw| local_item(raw)).collect::<Result<Vec<_>, _>>()?;
    #[cfg(target_os = "macos")]
    let context = {
        use trash::macos::{DeleteMethod, TrashContextExtMacos};
        let mut context = trash::TrashContext::default();
        context.set_delete_method(DeleteMethod::NsFileManager);
        context
    };
    #[cfg(not(target_os = "macos"))]
    let context = trash::TrashContext::default();
    for (raw, item) in paths.iter().zip(&items) {
        context
            .delete(item)
            .map_err(|error| format!("Could not move {raw} to the Trash: {error}"))?;
    }
    Ok(paths.to_vec())
}

pub fn rename(root: &Path, from_path: &str, to_path: &str) -> Result<(), String> {
    let from = resolve_in_root(root, from_path)?;
    let to = resolve_in_root(root, to_path)?;
    if std::fs::symlink_metadata(&from).is_err() {
        return Err(format!("File not found: {from_path}"));
    }
    if to.starts_with(&from) && to != from {
        return Err(format!("Can't move {from_path} into itself."));
    }
    if std::fs::symlink_metadata(&to).is_ok() {
        // A case-only rename on a case-insensitive disk sees the file itself.
        let same = dunce::canonicalize(&from).ok() == dunce::canonicalize(&to).ok();
        if !same || from == to {
            return Err(format!("A file or folder named {to_path} already exists."));
        }
    }
    if let Some(parent) = to.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|error| format!("Could not create folders for {to_path}: {error}"))?;
    }
    std::fs::rename(&from, &to)
        .map_err(|error| format!("Could not rename {from_path} to {to_path}: {error}"))
}

/// Renames a local file or folder inside its parent directory and returns the new absolute path.
/// Refuses to rename `/` or the user's home directory, and rejects path separators in `new_name`.
pub fn rename_local_path(raw_path: &str, new_name: &str) -> Result<String, String> {
    let trimmed = new_name.trim();
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        return Err("Enter a valid file or folder name.".into());
    }
    if trimmed.contains('/') || trimmed.contains('\\') || trimmed.contains('\0') {
        return Err("Name cannot contain slashes.".into());
    }
    let canonical = local_item(raw_path)?;
    let parent = canonical.parent().unwrap_or(&canonical);
    let to = parent.join(trimmed);
    if to == canonical {
        return Ok(to_posix(&canonical));
    }
    if std::fs::symlink_metadata(&to).is_ok() {
        let same = dunce::canonicalize(&canonical).ok() == dunce::canonicalize(&to).ok();
        if !same {
            return Err(format!("An item named \"{trimmed}\" already exists here."));
        }
    }
    std::fs::rename(&canonical, &to)
        .map_err(|error| format!("Could not rename to {trimmed}: {error}"))?;
    Ok(to_posix(&to))
}

/// Moves local files and folders into `dest_dir` (drag and drop in the file manager).
/// Nothing is overwritten: an item whose name is already taken in `dest_dir` stops the move
/// before anything changes. Returns the new absolute paths.
pub fn move_local_paths(paths: &[String], dest_dir: &str) -> Result<Vec<String>, String> {
    let dest = dunce::canonicalize(dest_dir)
        .map_err(|error| format!("Folder not found: {dest_dir} ({error})"))?;
    if !dest.is_dir() {
        return Err(format!("{dest_dir} is not a folder."));
    }
    // Check everything first so a bad item doesn't leave a half-done move.
    let mut plan = Vec::new();
    for raw in paths {
        let from = local_item(raw)?;
        let name = from.file_name().unwrap_or_default();
        if dest.starts_with(&from) {
            return Err(format!("Can't move {} into itself.", name.to_string_lossy()));
        }
        if from.parent() == Some(dest.as_path()) {
            continue; // already there
        }
        let to = dest.join(name);
        if std::fs::symlink_metadata(&to).is_ok() {
            return Err(format!(
                "\"{}\" already exists in {}.",
                name.to_string_lossy(),
                dest.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default()
            ));
        }
        if plan.iter().any(|(_, t): &(PathBuf, PathBuf)| t == &to) {
            return Err(format!("Two items are named \"{}\".", name.to_string_lossy()));
        }
        plan.push((from, to));
    }

    let mut moved = Vec::new();
    for (from, to) in plan {
        std::fs::rename(&from, &to).map_err(|error| {
            let name = from.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            if error.raw_os_error() == Some(18) {
                format!("Can't move {name} to another drive yet. Copy it instead.")
            } else {
                format!("Could not move {name}: {error}")
            }
        })?;
        moved.push(to_posix(&to));
    }
    Ok(moved)
}

/// Writes UTF-8 text content to an existing local regular file.
pub fn write_local_file(raw_path: &str, content: &str) -> Result<(), String> {
    let target = Path::new(raw_path);
    let meta = std::fs::metadata(target)
        .map_err(|error| format!("Could not access {raw_path}: {error}"))?;
    if !meta.is_file() {
        return Err(format!("Refusing to overwrite non-file path: {raw_path}"));
    }
    let canonical = dunce::canonicalize(target).unwrap_or_else(|_| target.to_path_buf());
    std::fs::write(&canonical, content.as_bytes())
        .map_err(|error| format!("Could not save {raw_path}: {error}"))
}

/// Write a new file next to existing ones (e.g. a translated `README.es.md`).
/// Fails if something is already at `raw_path`, so nothing is overwritten.
pub fn create_local_file(raw_path: &str, content: &str) -> Result<(), String> {
    use std::io::Write;
    let target = Path::new(raw_path);
    let parent = target
        .parent()
        .filter(|p| p.is_dir())
        .is_some();
    if !parent {
        return Err(format!("The folder for {raw_path} does not exist"));
    }
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(target)
        .map_err(|error| match error.kind() {
            std::io::ErrorKind::AlreadyExists => format!("{raw_path} already exists"),
            _ => format!("Could not create {raw_path}: {error}"),
        })?;
    file.write_all(content.as_bytes())
        .map_err(|error| format!("Could not save {raw_path}: {error}"))
}

/// Maximum size for a discovered project icon / favicon (256 KiB).
const MAX_PROJECT_ICON_BYTES: u64 = 256 * 1024;

/// Tier 1 candidate icon/favicon paths in priority order (square app icons first).
const PROJECT_ICON_CANDIDATES: &[&str] = &[
    "src-tauri/icons/128x128.png",
    "src-tauri/icons/icon.png",
    "src/app/icon.png",
    "src/app/icon.svg",
    "app/icon.png",
    "app/icon.svg",
    "src/app/favicon.ico",
    "app/favicon.ico",
    "public/favicon.svg",
    "public/favicon.png",
    "public/apple-touch-icon.png",
    "public/favicon.ico",
    "public/logo.svg",
    "public/logo.png",
    "public/icon.svg",
    "public/icon.png",
    "public/brand/app-icon.png",
    "public/brand/logo-mark.svg",
    "assets/icon.png",
    "assets/icon.svg",
    "assets/logo.png",
    "assets/logo.svg",
    "static/favicon.svg",
    "static/favicon.png",
    "static/favicon.ico",
    "docs/logo.png",
    "docs/logo.svg",
    "build/icon.png",
    "resources/icon.png",
    "logo.png",
    "logo.svg",
    "icon.png",
    "icon.svg",
    "favicon.svg",
    "favicon.png",
    "favicon.ico",
];

fn project_icon_mime(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    match ext.as_str() {
        "png" => Some("image/png"),
        "svg" => Some("image/svg+xml"),
        "ico" => Some("image/x-icon"),
        "webp" => Some("image/webp"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        _ => None,
    }
}

pub(crate) fn encode_base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 { TABLE[((n >> 6) & 63) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[(n & 63) as usize] as char } else { '=' });
    }
    out
}

fn read_icon_data_uri(root: &Path, relative: &str) -> Option<String> {
    let clean = relative
        .trim()
        .trim_start_matches("./")
        .trim_start_matches('/');
    if clean.is_empty() || clean.starts_with("http://") || clean.starts_with("https://") || clean.starts_with("data:") {
        return None;
    }
    let clean = clean.split(['?', '#']).next().unwrap_or(clean);
    let canonical = resolve_readable_in_root(root, clean).ok()?;
    let mime = project_icon_mime(&canonical)?;
    let meta = std::fs::metadata(&canonical).ok()?;
    if !meta.is_file() || meta.len() == 0 || meta.len() > MAX_PROJECT_ICON_BYTES {
        return None;
    }
    let bytes = std::fs::read(&canonical).ok()?;
    if bytes.is_empty() || bytes.len() as u64 > MAX_PROJECT_ICON_BYTES {
        return None;
    }
    Some(format!("data:{mime};base64,{}", encode_base64(&bytes)))
}

fn extract_html_icon_hrefs(html: &str) -> Vec<String> {
    let mut out = Vec::new();
    let lower = html.to_ascii_lowercase();
    let mut pos = 0;
    while let Some(idx) = lower[pos..].find("<link") {
        let start = pos + idx;
        let Some(end_rel) = lower[start..].find('>') else { break };
        let tag_lower = &lower[start..start + end_rel];
        let tag_orig = &html[start..start + end_rel];
        if tag_lower.contains("rel=\"icon\"")
            || tag_lower.contains("rel='icon'")
            || tag_lower.contains("shortcut icon")
            || tag_lower.contains("apple-touch-icon")
        {
            if let Some(href_idx) = tag_lower.find("href=") {
                let after = tag_orig[href_idx + 5..].trim_start();
                let val = if let Some(rest) = after.strip_prefix('"') {
                    rest.split('"').next()
                } else if let Some(rest) = after.strip_prefix('\'') {
                    rest.split('\'').next()
                } else {
                    after.split_whitespace().next()
                };
                if let Some(href) = val {
                    if !href.is_empty() {
                        out.push(href.to_string());
                    }
                }
            }
        }
        pos = start + end_rel + 1;
    }
    out
}

/// Discover a project's own logo or favicon (Tier 1 well-known paths, then
/// Tier 2 manifest.json / index.html / package.json) and return it as a safe
/// `data:<mime>;base64,...` URI (<= 256 KiB), or `None` to fall back to the
/// deterministic monogram badge.
pub fn find_project_icon(root: &Path) -> Option<String> {
    // Tier 1: well-known framework & app icon paths
    for candidate in PROJECT_ICON_CANDIDATES {
        if let Some(uri) = read_icon_data_uri(root, candidate) {
            return Some(uri);
        }
    }

    // Tier 2a: web app manifest icons[]
    for manifest_rel in ["public/manifest.json", "public/site.webmanifest", "manifest.json", "site.webmanifest"] {
        if let Ok(canonical) = resolve_readable_in_root(root, manifest_rel) {
            if let Ok(raw) = read_text(&canonical) {
                if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                    if let Some(icons) = val.get("icons").and_then(|v| v.as_array()) {
                        for icon in icons {
                            if let Some(src) = icon.get("src").and_then(|v| v.as_str()) {
                                for prefix in ["", "public/"] {
                                    let rel = format!("{prefix}{}", src.trim_start_matches('/'));
                                    if let Some(uri) = read_icon_data_uri(root, &rel) {
                                        return Some(uri);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // Tier 2b: HTML <link rel="icon" href="...">
    for html_rel in ["index.html", "public/index.html", "src/index.html"] {
        if let Ok(canonical) = resolve_readable_in_root(root, html_rel) {
            if let Ok(raw) = read_text(&canonical) {
                for href in extract_html_icon_hrefs(&raw) {
                    for prefix in ["", "public/"] {
                        let rel = format!("{prefix}{}", href.trim_start_matches('/'));
                        if let Some(uri) = read_icon_data_uri(root, &rel) {
                            return Some(uri);
                        }
                    }
                }
            }
        }
    }

    // Tier 2c: package.json "icon" field (VS Code extensions, Electron apps)
    if let Ok(canonical) = resolve_readable_in_root(root, "package.json") {
        if let Ok(raw) = read_text(&canonical) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                if let Some(icon) = val.get("icon").and_then(|v| v.as_str()) {
                    if let Some(uri) = read_icon_data_uri(root, icon) {
                        return Some(uri);
                    }
                }
            }
        }
    }

    // Tier 3: shallow breadth-first scan for monorepos (e.g. apps/viewer/public/favicon.svg,
    // app/src-tauri/icons/icon.png, docs/public/favicon.ico).
    const SKIP_DIRS: &[&str] = &[
        ".git",
        "node_modules",
        "target",
        "dist",
        "build",
        ".next",
        ".turbo",
        "__pycache__",
        ".venv",
        "venv",
        "vendor",
        ".pytest_cache",
        "coverage",
    ];
    let mut queue = std::collections::VecDeque::from([(root.to_path_buf(), 0usize)]);
    let mut best: Option<(u8, usize, String)> = None; // (priority, depth, relative_path)
    let mut visited_dirs = 0usize;

    while let Some((dir, depth)) = queue.pop_front() {
        if depth > 4 || visited_dirs > 400 {
            break;
        }
        visited_dirs += 1;
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            let Ok(ft) = entry.file_type() else { continue };
            if ft.is_symlink() {
                continue;
            }
            let name = entry.file_name();
            let Some(name_str) = name.to_str() else { continue };
            let lower = name_str.to_ascii_lowercase();
            let full = entry.path();
            if ft.is_dir() {
                if depth < 4 && !lower.starts_with('.') && !SKIP_DIRS.contains(&lower.as_str()) {
                    queue.push_back((full, depth + 1));
                }
                continue;
            }
            if !ft.is_file() || project_icon_mime(&full).is_none() {
                continue;
            }
            // Skip template / wide banner / dark-only variants when better icons exist
            if lower.contains("template") || lower.contains("banner") || lower.contains("wordmark") {
                continue;
            }
            let prio = if matches!(
                lower.as_str(),
                "favicon.svg" | "favicon.png" | "icon.png" | "icon.svg" | "app-icon.png" | "app-icon.svg" | "128x128.png"
            ) {
                0
            } else if matches!(lower.as_str(), "favicon.ico" | "apple-touch-icon.png" | "logo.svg" | "logo.png") {
                1
            } else if lower.contains("favicon") || lower.contains("logo") || lower.starts_with("icon_") || lower.starts_with("icon-") {
                2
            } else {
                continue;
            };
            let Ok(rel) = full.strip_prefix(root) else { continue };
            let rel_str = rel.to_string_lossy().replace('\\', "/");
            let is_better = match &best {
                None => true,
                Some((bp, bd, _)) => (prio, depth) < (*bp, *bd),
            };
            if is_better {
                best = Some((prio, depth, rel_str));
                if prio == 0 && depth <= 2 {
                    break;
                }
            }
        }
        if matches!(best, Some((0, d, _)) if d <= 2) {
            break;
        }
    }

    if let Some((_, _, rel)) = best {
        if let Some(uri) = read_icon_data_uri(root, &rel) {
            return Some(uri);
        }
    }

    None
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowseEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
    pub is_repo: bool,
    pub is_hidden: bool,
    /// When it was last changed, in milliseconds since 1970; 0 when the disk does not say.
    pub modified: u64,
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowseShortcut {
    pub label: String,
    pub path: String,
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowseDirResult {
    pub path: String,
    pub home: String,
    pub parent: Option<String>,
    pub shortcuts: Vec<BrowseShortcut>,
    pub entries: Vec<BrowseEntry>,
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderEstimate {
    pub path: String,
    pub file_count: u64,
    pub total_bytes: u64,
    pub capped: bool,
    pub is_large: bool,
    pub reason: Option<String>,
}

fn canonical_home() -> Result<PathBuf, String> {
    let home = dirs::home_dir().ok_or_else(|| "Could not locate home directory".to_string())?;
    dunce::canonicalize(&home)
        .map_err(|e| format!("Could not resolve home directory: {e}"))
}

fn resolve_within_home(raw: Option<&str>) -> Result<(PathBuf, PathBuf), String> {
    let home = canonical_home()?;
    let target = match raw.map(str::trim).filter(|s| !s.is_empty()) {
        Some(p) => crate::agents::providers::expand_tilde(p),
        None => {
            let ws = home.join("Workspace");
            if ws.is_dir() {
                ws
            } else {
                home.clone()
            }
        }
    };
    let canonical = dunce::canonicalize(&target)
        .map_err(|e| format!("Could not open {}: {e}", target.display()))?;
    if !canonical.starts_with(&home) {
        return Err("Browsing outside your home directory is not allowed.".into());
    }
    Ok((home, canonical))
}

fn looks_like_repo(dir: &Path) -> bool {
    const MARKERS: &[&str] = &[
        ".git",
        "package.json",
        "Cargo.toml",
        "pyproject.toml",
        "go.mod",
        "pom.xml",
        "Makefile",
    ];
    MARKERS.iter().any(|m| dir.join(m).exists())
}

/// Browse a local directory inside `$HOME` for the Dashboard File Explorer.
pub fn browse_local_dir(dir: Option<&str>) -> Result<BrowseDirResult, String> {
    let (home, target) = resolve_within_home(dir)?;
    if !target.is_dir() {
        return Err(format!("Not a folder: {}", target.display()));
    }

    let mut shortcuts = vec![BrowseShortcut {
        label: "Home".into(),
        path: to_posix(&home),
    }];
    for (label, sub) in [
        ("Workspace", "Workspace"),
        ("Desktop", "Desktop"),
        ("Documents", "Documents"),
        ("Downloads", "Downloads"),
    ] {
        let candidate = home.join(sub);
        if candidate.is_dir() {
            shortcuts.push(BrowseShortcut {
                label: label.into(),
                path: to_posix(&candidate),
            });
        }
    }

    let parent = if target != home {
        target
            .parent()
            .filter(|p| p.starts_with(&home))
            .map(to_posix)
    } else {
        None
    };

    let mut entries = Vec::new();
    let read = std::fs::read_dir(&target)
        .map_err(|e| format!("Could not read {}: {e}", target.display()))?;
    for entry in read.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let is_hidden = name.starts_with('.');
        let path = entry.path();
        let Ok(meta) = std::fs::metadata(&path) else { continue };
        let is_dir = meta.is_dir();
        let size = if is_dir { 0 } else { meta.len() };
        let is_repo = is_dir && !is_hidden && looks_like_repo(&path);
        entries.push(BrowseEntry {
            name,
            path: to_posix(&path),
            is_dir,
            size,
            is_repo,
            is_hidden,
            modified: meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_millis() as u64),
        });
    }

    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()))
    });

    Ok(BrowseDirResult {
        path: to_posix(&target),
        home: to_posix(&home),
        parent,
        shortcuts,
        entries,
    })
}

/// Fast bounded estimate of a folder's size before analyzing it as a 3D City.
pub fn estimate_folder_size(dir: &str) -> Result<FolderEstimate, String> {
    const MAX_FILES_CAP: u64 = 5_000;
    const LARGE_FILE_THRESHOLD: u64 = 2_500;
    const LARGE_BYTES_THRESHOLD: u64 = 100 * 1024 * 1024;
    const TIME_BUDGET_MS: u128 = 250;
    const SKIP_DIRS: &[&str] = &[
        ".git",
        "node_modules",
        "target",
        "dist",
        "build",
        ".next",
        ".turbo",
        "__pycache__",
        ".venv",
        "venv",
        "vendor",
        "Library",
        ".Trash",
    ];

    let (home, target) = resolve_within_home(Some(dir))?;
    if !target.is_dir() {
        return Err(format!("Not a folder: {}", target.display()));
    }

    let is_home = target == home;
    let started = std::time::Instant::now();
    let mut queue = std::collections::VecDeque::from([target.clone()]);
    let mut file_count: u64 = 0;
    let mut total_bytes: u64 = 0;
    let mut capped = false;

    while let Some(cur) = queue.pop_front() {
        if file_count >= MAX_FILES_CAP || started.elapsed().as_millis() >= TIME_BUDGET_MS {
            capped = true;
            break;
        }
        let Ok(read) = std::fs::read_dir(&cur) else { continue };
        for entry in read.flatten() {
            let Ok(ft) = entry.file_type() else { continue };
            if ft.is_symlink() {
                continue;
            }
            let name = entry.file_name();
            let Some(name_str) = name.to_str() else { continue };
            if ft.is_dir() {
                if !name_str.starts_with('.') && !SKIP_DIRS.contains(&name_str) {
                    queue.push_back(entry.path());
                }
            } else if ft.is_file() {
                file_count += 1;
                if let Ok(meta) = entry.metadata() {
                    total_bytes = total_bytes.saturating_add(meta.len());
                }
                if file_count >= MAX_FILES_CAP {
                    capped = true;
                    break;
                }
            }
        }
    }

    let is_large = is_home || capped || file_count >= LARGE_FILE_THRESHOLD || total_bytes >= LARGE_BYTES_THRESHOLD;
    let reason = if is_home {
        Some("This is your entire Home folder. Analyzing it as a 3D city will scan many unrelated files and may take a long time.".into())
    } else if capped || file_count >= LARGE_FILE_THRESHOLD {
        Some(format!(
            "This folder contains {}{} files ({:.1} MB). Building a 3D city this large may be slow and use extra memory.",
            file_count,
            if capped { "+" } else { "" },
            total_bytes as f64 / (1024.0 * 1024.0)
        ))
    } else if total_bytes >= LARGE_BYTES_THRESHOLD {
        Some(format!(
            "This folder is {:.0} MB ({} files). Building a 3D city this large may take a while.",
            total_bytes as f64 / (1024.0 * 1024.0),
            file_count
        ))
    } else {
        None
    };

    Ok(FolderEstimate {
        path: to_posix(&target),
        file_count,
        total_bytes,
        capped,
        is_large,
        reason,
    })
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveEntryInfo {
    pub name: String,
    pub is_dir: bool,
    pub size: u64,
    pub compressed_size: u64,
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveInspectResult {
    pub format: String,
    pub file_size: u64,
    pub total_entries: usize,
    pub total_uncompressed: u64,
    pub total_compressed: u64,
    pub truncated: bool,
    pub entries: Vec<ArchiveEntryInfo>,
    pub text_preview: Option<String>,
}

/// Entries listed for one archive; more than any real one has, but a crafted one could claim millions.
const MAX_ARCHIVE_ENTRIES: usize = 200_000;

fn parse_tar_entries<R: std::io::Read>(mut reader: R) -> (Vec<ArchiveEntryInfo>, usize, u64, bool) {
    let mut entries = Vec::new();
    let mut total_entries = 0usize;
    let mut total_uncompressed = 0u64;
    let mut truncated = false;
    let mut header = [0u8; 512];

    loop {
        if reader.read_exact(&mut header).is_err() {
            break;
        }
        if header.iter().all(|&b| b == 0) {
            break;
        }
        let name_end = header[..100].iter().position(|&b| b == 0).unwrap_or(100);
        let name_part = String::from_utf8_lossy(&header[..name_end]).to_string();
        let prefix_end = header[345..500].iter().position(|&b| b == 0).unwrap_or(155);
        let prefix_part = String::from_utf8_lossy(&header[345..345 + prefix_end]).to_string();
        let full_name = if prefix_part.is_empty() {
            name_part
        } else {
            format!("{prefix_part}/{name_part}")
        };
        let size_str = String::from_utf8_lossy(&header[124..136])
            .trim_matches(|c: char| c == '\0' || c.is_ascii_whitespace())
            .to_string();
        let size = u64::from_str_radix(&size_str, 8).unwrap_or(0);
        let typeflag = header[156];
        let is_dir = typeflag == b'5' || full_name.ends_with('/');

        if !full_name.is_empty() && typeflag != b'x' && typeflag != b'g' && typeflag != b'L' {
            total_entries += 1;
            total_uncompressed = total_uncompressed.saturating_add(size);
            if entries.len() < MAX_ARCHIVE_ENTRIES {
                entries.push(ArchiveEntryInfo {
                    name: full_name,
                    is_dir,
                    size,
                    compressed_size: size,
                });
            } else {
                truncated = true;
            }
        }

        // Skip file data rounded up to 512-byte blocks
        let skip = size.div_ceil(512).saturating_mul(512);
        if skip > 0 {
            let mut remaining = skip;
            let mut sink = [0u8; 4096];
            while remaining > 0 {
                let want = remaining.min(sink.len() as u64) as usize;
                match reader.read(&mut sink[..want]) {
                    Ok(0) | Err(_) => return (entries, total_entries, total_uncompressed, truncated),
                    Ok(n) => remaining -= n as u64,
                }
            }
        }
    }

    (entries, total_entries, total_uncompressed, truncated)
}

/// Inspect a compressed archive (.zip, .jar, .whl, .tar, .tar.gz, .tgz, .gz) safely without extracting to disk.
pub fn inspect_archive(canonical: &Path) -> Result<ArchiveInspectResult, String> {
    use std::io::Read;
    let meta = std::fs::metadata(canonical)
        .map_err(|e| format!("Failed to read {}: {e}", canonical.display()))?;
    if !meta.is_file() {
        return Err("Not a regular file".into());
    }
    let file_size = meta.len();
    let lower = canonical
        .file_name()
        .and_then(|n| n.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    if lower.ends_with(".tar.gz") || lower.ends_with(".tgz") {
        let file = std::fs::File::open(canonical).map_err(|e| e.to_string())?;
        let decoder = flate2::read::GzDecoder::new(file);
        let (entries, total_entries, total_uncompressed, truncated) = parse_tar_entries(decoder);
        return Ok(ArchiveInspectResult {
            format: "tar.gz".into(),
            file_size,
            total_entries,
            total_uncompressed,
            total_compressed: file_size,
            truncated,
            entries,
            text_preview: None,
        });
    }

    if lower.ends_with(".tar") {
        let file = std::fs::File::open(canonical).map_err(|e| e.to_string())?;
        let (entries, total_entries, total_uncompressed, truncated) = parse_tar_entries(file);
        return Ok(ArchiveInspectResult {
            format: "tar".into(),
            file_size,
            total_entries,
            total_uncompressed,
            total_compressed: file_size,
            truncated,
            entries,
            text_preview: None,
        });
    }

    if lower.ends_with(".gz") {
        let file = std::fs::File::open(canonical).map_err(|e| e.to_string())?;
        let decoder = flate2::read::GzDecoder::new(file);
        let mut buf = Vec::new();
        decoder
            .take(256 * 1024 + 1)
            .read_to_end(&mut buf)
            .map_err(|e| format!("Failed to decompress gzip file: {e}"))?;
        let truncated = buf.len() > 256 * 1024;
        if truncated {
            buf.truncate(256 * 1024);
        }
        let preview = if buf.iter().take(4096).any(|&b| b == 0) {
            None
        } else {
            Some(String::from_utf8_lossy(&buf).into_owned())
        };
        let inner_name = lower.trim_end_matches(".gz").to_string();
        return Ok(ArchiveInspectResult {
            format: "gzip".into(),
            file_size,
            total_entries: 1,
            total_uncompressed: buf.len() as u64,
            total_compressed: file_size,
            truncated,
            entries: vec![ArchiveEntryInfo {
                name: inner_name,
                is_dir: false,
                size: buf.len() as u64,
                compressed_size: file_size,
            }],
            text_preview: preview,
        });
    }

    // ZIP-based archives (.zip, .jar, .whl, .epub, .docx, .xlsx, .pptx, .apk)
    let file = std::fs::File::open(canonical).map_err(|e| e.to_string())?;
    let mut archive = zip::ZipArchive::new(file)
        .map_err(|e| format!("Could not read archive: {e}"))?;
    let total_entries = archive.len();
    let truncated = total_entries > MAX_ARCHIVE_ENTRIES;
    let mut entries = Vec::with_capacity(total_entries.min(MAX_ARCHIVE_ENTRIES));
    let mut total_uncompressed = 0u64;
    let mut total_compressed = 0u64;

    for i in 0..total_entries {
        let Ok(entry) = archive.by_index_raw(i) else { continue };
        total_uncompressed = total_uncompressed.saturating_add(entry.size());
        total_compressed = total_compressed.saturating_add(entry.compressed_size());
        if entries.len() < MAX_ARCHIVE_ENTRIES {
            entries.push(ArchiveEntryInfo {
                name: zip_name(&entry),
                is_dir: entry.is_dir(),
                size: entry.size(),
                compressed_size: entry.compressed_size(),
            });
        }
    }

    Ok(ArchiveInspectResult {
        format: "zip".into(),
        file_size,
        total_entries,
        total_uncompressed,
        total_compressed,
        truncated,
        entries,
        text_preview: None,
    })
}

/// Read a binary file (e.g. PDF) as base64, capped at 32 MiB.
pub fn read_binary_base64(canonical: &Path) -> Result<String, String> {
    const MAX_BYTES: u64 = 32 * 1024 * 1024;
    let meta = std::fs::metadata(canonical)
        .map_err(|e| format!("Failed to stat {}: {e}", canonical.display()))?;
    if !meta.is_file() {
        return Err("Not a regular file".into());
    }
    if meta.len() > MAX_BYTES {
        return Err(format!(
            "File is too large to preview ({:.1} MB, limit 32 MB)",
            meta.len() as f64 / (1024.0 * 1024.0)
        ));
    }
    let bytes = std::fs::read(canonical)
        .map_err(|e| format!("Failed to read {}: {e}", canonical.display()))?;
    Ok(encode_base64(&bytes))
}

/// Deterministic temporary cache directory for binary entries extracted from archives.
pub fn archive_cache_dir() -> PathBuf {
    let dir = std::env::temp_dir().join("agentcity-archive-cache");
    let _ = std::fs::create_dir_all(&dir);
    dunce::canonicalize(&dir).unwrap_or(dir)
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveEntryContent {
    pub name: String,
    pub size: u64,
    pub mime: String,
    pub is_binary: bool,
    pub text: Option<String>,
    pub absolute_path: Option<String>,
}

fn read_archive_entry_bytes(canonical: &Path, entry_name: &str) -> Result<Vec<u8>, String> {
    use std::io::Read;
    const MAX_ENTRY_BYTES: usize = 64 * 1024 * 1024;

    if entry_name.is_empty() || entry_name.contains('\0') {
        return Err("Invalid archive entry name".into());
    }
    let norm_target = entry_name.trim_start_matches("./").trim_start_matches('/');
    let lower = canonical
        .file_name()
        .and_then(|n| n.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    if lower.ends_with(".tar.gz") || lower.ends_with(".tgz") {
        let file = std::fs::File::open(canonical).map_err(|e| e.to_string())?;
        let decoder = flate2::read::GzDecoder::new(file);
        return extract_tar_entry_bytes(decoder, norm_target, MAX_ENTRY_BYTES);
    }

    if lower.ends_with(".tar") {
        let file = std::fs::File::open(canonical).map_err(|e| e.to_string())?;
        return extract_tar_entry_bytes(file, norm_target, MAX_ENTRY_BYTES);
    }

    if lower.ends_with(".gz") {
        let file = std::fs::File::open(canonical).map_err(|e| e.to_string())?;
        let decoder = flate2::read::GzDecoder::new(file);
        let mut buf = Vec::new();
        decoder
            .take((MAX_ENTRY_BYTES + 1) as u64)
            .read_to_end(&mut buf)
            .map_err(|e| format!("Failed to decompress gzip file: {e}"))?;
        if buf.len() > MAX_ENTRY_BYTES {
            return Err("Archive entry exceeds 64 MB preview limit".into());
        }
        return Ok(buf);
    }

    let file = std::fs::File::open(canonical).map_err(|e| e.to_string())?;
    let mut archive = zip::ZipArchive::new(file)
        .map_err(|e| format!("Could not open archive: {e}"))?;
    let entry_index = (0..archive.len())
        .find(|&i| {
            archive
                .by_index_raw(i)
                .map(|e| {
                    let n = zip_name(&e);
                    n == entry_name || n.trim_start_matches("./").trim_start_matches('/') == norm_target
                })
                .unwrap_or(false)
        })
        .ok_or_else(|| format!("Archive entry not found: {entry_name}"))?;
    let entry = archive
        .by_index(entry_index)
        .map_err(|e| format!("Archive entry not found: {e}"))?;
    if entry.is_dir() {
        return Err("Selected archive entry is a directory".into());
    }
    if entry.size() > MAX_ENTRY_BYTES as u64 {
        return Err(format!(
            "Archive entry is too large to preview ({:.1} MB, limit 64 MB)",
            entry.size() as f64 / (1024.0 * 1024.0)
        ));
    }
    let mut buf = Vec::with_capacity((entry.size() as usize).min(MAX_ENTRY_BYTES));
    entry
        .take((MAX_ENTRY_BYTES + 1) as u64)
        .read_to_end(&mut buf)
        .map_err(|e| format!("Failed to read archive entry: {e}"))?;
    if buf.len() > MAX_ENTRY_BYTES {
        return Err("Archive entry exceeds 64 MB preview limit".into());
    }
    Ok(buf)
}

fn extract_tar_entry_bytes<R: std::io::Read>(
    mut reader: R,
    target: &str,
    max_bytes: usize,
) -> Result<Vec<u8>, String> {
    let mut header = [0u8; 512];
    loop {
        if reader.read_exact(&mut header).is_err() {
            break;
        }
        if header.iter().all(|&b| b == 0) {
            break;
        }
        let name_end = header[0..100].iter().position(|&b| b == 0).unwrap_or(100);
        let name = String::from_utf8_lossy(&header[0..name_end]).to_string();
        let prefix_end = header[345..500].iter().position(|&b| b == 0).unwrap_or(155);
        let prefix = String::from_utf8_lossy(&header[345..345 + prefix_end]).to_string();
        let full_name = if prefix.is_empty() {
            name
        } else {
            format!("{prefix}/{name}")
        };
        let norm_full = full_name.trim_start_matches("./").trim_start_matches('/');
        let size_str = String::from_utf8_lossy(&header[124..136])
            .trim_matches(|c: char| c == '\0' || c == ' ')
            .to_string();
        let size = u64::from_str_radix(&size_str, 8).unwrap_or(0);
        let typeflag = header[156];
        let is_dir = typeflag == b'5' || full_name.ends_with('/');

        if !is_dir && (norm_full == target || full_name == target) {
            if size > max_bytes as u64 {
                return Err(format!(
                    "Archive entry is too large to preview ({:.1} MB, limit 64 MB)",
                    size as f64 / (1024.0 * 1024.0)
                ));
            }
            let mut buf = vec![0u8; size as usize];
            reader
                .read_exact(&mut buf)
                .map_err(|e| format!("Failed to read tar entry: {e}"))?;
            return Ok(buf);
        }

        let padded = size.div_ceil(512) * 512;
        if padded > 0 {
            let mut limited = std::io::Read::take(&mut reader, padded);
            if std::io::copy(&mut limited, &mut std::io::sink()).is_err() {
                break;
            }
        }
    }
    Err(format!("Archive entry not found: {target}"))
}

/// Read a single entry from an archive so it can be routed to Agentcity's native viewers.
pub fn read_archive_entry(canonical: &Path, entry_name: &str) -> Result<ArchiveEntryContent, String> {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};

    let bytes = read_archive_entry_bytes(canonical, entry_name)?;
    let size = bytes.len() as u64;
    let leaf = Path::new(entry_name)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("entry")
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') { c } else { '_' })
        .collect::<String>();
    let leaf = if leaf.is_empty() { "entry".to_string() } else { leaf };
    let mime = mime_for_path(Path::new(&leaf)).to_string();
    let lower_leaf = leaf.to_ascii_lowercase();
    let force_file = mime.starts_with("video/")
        || mime.starts_with("audio/")
        || (mime.starts_with("image/") && mime != "image/svg+xml")
        || mime == "application/pdf"
        || lower_leaf.ends_with(".docx")
        || lower_leaf.ends_with(".xlsx")
        || lower_leaf.ends_with(".pptx")
        || lower_leaf.ends_with(".epub")
        || lower_leaf.ends_with(".odt")
        || lower_leaf.ends_with(".rtf")
        || lower_leaf.ends_with(".sqlite")
        || lower_leaf.ends_with(".sqlite3")
        || lower_leaf.ends_with(".db")
        || lower_leaf.ends_with(".db3")
        || lower_leaf.ends_with(".zip")
        || lower_leaf.ends_with(".tar")
        || lower_leaf.ends_with(".gz")
        || lower_leaf.ends_with(".tgz");

    let has_nul = bytes.iter().take(4096).any(|&b| b == 0);
    let is_binary = force_file || has_nul || std::str::from_utf8(&bytes).is_err();

    if !is_binary && size <= MAX_READ_BYTES {
        let text = String::from_utf8(bytes)
            .map_err(|e| format!("Archive entry is not valid UTF-8: {e}"))?;
        return Ok(ArchiveEntryContent {
            name: entry_name.to_string(),
            size,
            mime,
            is_binary: false,
            text: Some(text),
            absolute_path: None,
        });
    }

    let mut hasher = DefaultHasher::new();
    canonical.to_string_lossy().hash(&mut hasher);
    entry_name.hash(&mut hasher);
    let key = format!("{:016x}", hasher.finish());
    let dir = archive_cache_dir().join(&key);
    std::fs::create_dir_all(&dir).map_err(|e| format!("Failed to create cache dir: {e}"))?;
    let out_path = dir.join(&leaf);
    std::fs::write(&out_path, &bytes).map_err(|e| format!("Failed to write cached entry: {e}"))?;
    let out_canon = dunce::canonicalize(&out_path).unwrap_or(out_path);

    Ok(ArchiveEntryContent {
        name: entry_name.to_string(),
        size,
        mime,
        is_binary,
        text: None,
        absolute_path: Some(to_posix(&out_canon)),
    })
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocBlock {
    pub kind: String, // "heading" | "paragraph" | "list_item" | "table" | "slide"
    #[serde(skip_serializing_if = "Option::is_none")]
    pub level: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rows: Option<Vec<Vec<String>>>,
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocSheet {
    pub name: String,
    pub rows: Vec<Vec<String>>,
    pub truncated: bool,
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentInspectResult {
    pub format: String,
    pub file_size: u64,
    pub blocks: Vec<DocBlock>,
    pub sheets: Vec<DocSheet>,
    /// The text of `blocks`; a spreadsheet has none.
    pub plain_text: String,
}

fn decode_xml_entities(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let bytes = input.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'&' {
            if let Some(semi) = input[i..].find(';') {
                let entity = &input[i + 1..i + semi];
                let decoded = match entity {
                    "amp" => Some('&'),
                    "lt" => Some('<'),
                    "gt" => Some('>'),
                    "quot" => Some('"'),
                    "apos" => Some('\''),
                    "nbsp" => Some(' '),
                    s if s.starts_with("#x") || s.starts_with("#X") => {
                        u32::from_str_radix(&s[2..], 16).ok().and_then(char::from_u32)
                    }
                    s if s.starts_with('#') => s[1..].parse::<u32>().ok().and_then(char::from_u32),
                    _ => None,
                };
                if let Some(ch) = decoded {
                    out.push(ch);
                    i += semi + 1;
                    continue;
                }
            }
        }
        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn extract_tag_texts(xml: &str, open_tag: &str, close_tag: &str) -> String {
    let mut out = String::new();
    let mut rest = xml;
    while let Some(start) = rest.find(open_tag) {
        let after = &rest[start + open_tag.len()..];
        let Some(gt) = after.find('>') else { break };
        if after[..gt].ends_with('/') {
            rest = &after[gt + 1..];
            continue;
        }
        let content_start = &after[gt + 1..];
        let Some(end) = content_start.find(close_tag) else { break };
        out.push_str(&decode_xml_entities(&content_start[..end]));
        rest = &content_start[end + close_tag.len()..];
    }
    out
}

fn parse_docx_blocks(xml: &str) -> Vec<DocBlock> {
    let mut blocks = Vec::new();
    let mut rest = xml;

    while let Some(idx_p) = rest.find("<w:p") {
        let idx_tbl = rest.find("<w:tbl");
        if let Some(tbl_pos) = idx_tbl {
            if tbl_pos < idx_p {
                if let Some(tbl_end) = rest[tbl_pos..].find("</w:tbl>") {
                    let tbl_xml = &rest[tbl_pos..tbl_pos + tbl_end + 8];
                    let mut rows = Vec::new();
                    let mut tr_rest = tbl_xml;
                    while let Some(tr_start) = tr_rest.find("<w:tr") {
                        let Some(tr_end) = tr_rest[tr_start..].find("</w:tr>") else { break };
                        let tr_xml = &tr_rest[tr_start..tr_start + tr_end];
                        let mut cells = Vec::new();
                        let mut tc_rest = tr_xml;
                        while let Some(tc_start) = tc_rest.find("<w:tc") {
                            let Some(tc_end) = tc_rest[tc_start..].find("</w:tc>") else { break };
                            let tc_xml = &tc_rest[tc_start..tc_start + tc_end];
                            let cell_text = extract_tag_texts(tc_xml, "<w:t", "</w:t>").trim().to_string();
                            cells.push(cell_text);
                            tc_rest = &tc_rest[tc_start + tc_end + 7..];
                        }
                        if !cells.is_empty() {
                            rows.push(cells);
                        }
                        tr_rest = &tr_rest[tr_start + tr_end + 7..];
                    }
                    if !rows.is_empty() {
                        blocks.push(DocBlock {
                            kind: "table".into(),
                            level: None,
                            text: None,
                            rows: Some(rows),
                        });
                    }
                    rest = &rest[tbl_pos + tbl_end + 8..];
                    continue;
                }
            }
        }

        // Ensure `<w:p` is `<w:p>` or `<w:p ` (not `<w:pPr` or `<w:pStyle`)
        let after_p = &rest[idx_p + 4..];
        if !after_p.starts_with('>') && !after_p.starts_with(' ') {
            rest = after_p;
            continue;
        }
        let Some(p_end) = rest[idx_p..].find("</w:p>") else { break };
        let p_xml = &rest[idx_p..idx_p + p_end];
        let text = extract_tag_texts(p_xml, "<w:t", "</w:t>").trim().to_string();
        if !text.is_empty() {
            let mut heading_level: Option<u8> = None;
            if let Some(style_pos) = p_xml.find("w:pStyle") {
                let snippet = &p_xml[style_pos..(style_pos + 80).min(p_xml.len())];
                if snippet.contains("Title") {
                    heading_level = Some(1);
                } else if let Some(hpos) = snippet.find("Heading") {
                    let digit = snippet.as_bytes().get(hpos + 7).copied().unwrap_or(b'2');
                    let lvl = digit.saturating_sub(b'0').clamp(1, 6);
                    heading_level = Some(lvl);
                }
            }
            let is_list = p_xml.contains("<w:numPr");
            if let Some(lvl) = heading_level {
                blocks.push(DocBlock {
                    kind: "heading".into(),
                    level: Some(lvl),
                    text: Some(text),
                    rows: None,
                });
            } else if is_list {
                blocks.push(DocBlock {
                    kind: "list_item".into(),
                    level: None,
                    text: Some(text),
                    rows: None,
                });
            } else {
                blocks.push(DocBlock {
                    kind: "paragraph".into(),
                    level: None,
                    text: Some(text),
                    rows: None,
                });
            }
        }
        rest = &rest[idx_p + p_end + 6..];
    }

    blocks
}

/// Column index from a cell reference such as `AB12`.
fn sheet_column(reference: &str) -> Option<usize> {
    let letters = reference.bytes().take_while(u8::is_ascii_alphabetic);
    let number = letters.fold(0usize, |n, b| n.saturating_mul(26) + usize::from(b.to_ascii_uppercase() - b'A') + 1);
    number.checked_sub(1).filter(|&column| column < 16_384)
}

/// The rows of a worksheet, each cell in its own column: a sheet leaves out the empty ones.
/// Stops when the cells need more bytes than `room`, which one far cell in every row can do.
fn parse_sheet_rows(xml: &str, shared_strings: &[String], room: &mut usize) -> (Vec<Vec<String>>, bool) {
    const MAX_ROWS: usize = 100_000;
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut rest = xml;
    while let Some(r_start) = rest.find("<row") {
        let Some(r_end) = rest[r_start..].find("</row>") else { break };
        if rows.len() >= MAX_ROWS {
            return (rows, true);
        }
        let mut cells: Vec<String> = Vec::new();
        let mut c_rest = &rest[r_start..r_start + r_end];
        while let Some(c_start) = c_rest.find("<c ") {
            let Some(tag_end) = c_rest[c_start..].find('>') else { break };
            let open_tag = &c_rest[c_start..c_start + tag_end + 1];
            let cell_xml = if open_tag.ends_with("/>") {
                c_rest = &c_rest[c_start + tag_end + 1..];
                ""
            } else if let Some(c_end) = c_rest[c_start..].find("</c>") {
                let slice = &c_rest[c_start + tag_end + 1..c_start + c_end];
                c_rest = &c_rest[c_start + c_end + 4..];
                slice
            } else {
                break;
            };

            let value = if open_tag.contains("t=\"inlineStr\"") {
                extract_tag_texts(cell_xml, "<t", "</t>")
            } else {
                let raw = extract_tag_texts(cell_xml, "<v", "</v>");
                let shared = open_tag.contains("t=\"s\"").then(|| raw.trim().parse::<usize>().ok()).flatten();
                shared.and_then(|i| shared_strings.get(i).cloned()).unwrap_or(raw)
            };
            if value.is_empty() {
                continue;
            }
            let reference = open_tag.split_once(" r=\"").map_or("", |(_, after)| after);
            let column = sheet_column(reference).unwrap_or(cells.len());
            let added = (column + 1).saturating_sub(cells.len());
            let needed = added * std::mem::size_of::<String>() + value.len();
            if needed > *room {
                return (rows, true);
            }
            *room -= needed;
            if added > 0 {
                cells.resize(column + 1, String::new());
            }
            cells[column] = value;
        }
        if !cells.is_empty() {
            rows.push(cells);
        }
        rest = &rest[r_start + r_end + 6..];
    }
    (rows, false)
}

/// The name of a file in an archive; empty when it is not readable text.
pub(crate) fn zip_name<R: std::io::Read>(entry: &zip::read::ZipFile<'_, R>) -> String {
    entry.name().map(std::borrow::Cow::into_owned).unwrap_or_default()
}

fn parse_xlsx_sheets(archive: &mut zip::ZipArchive<std::fs::File>) -> Vec<DocSheet> {
    use std::io::Read;
    const MAX_XML_BYTES: u64 = 128 * 1024 * 1024;
    let mut room = 128 * 1024 * 1024;

    // Bytes, not `read_to_string`: a cut in the middle of a character would lose the whole sheet.
    fn read_xml(archive: &mut zip::ZipArchive<std::fs::File>, path: &str) -> String {
        let mut bytes = Vec::new();
        if let Ok(entry) = archive.by_name(path) {
            let _ = entry.take(MAX_XML_BYTES).read_to_end(&mut bytes);
        }
        String::from_utf8_lossy(&bytes).into_owned()
    }

    // 1. Shared strings, if there are any
    let mut shared_strings: Vec<String> = Vec::new();
    let strings_xml = read_xml(archive, "xl/sharedStrings.xml");
    let mut rest = strings_xml.as_str();
    while let Some(si_start) = rest.find("<si") {
        let Some(si_end) = rest[si_start..].find("</si>") else { break };
        shared_strings.push(extract_tag_texts(&rest[si_start..si_start + si_end], "<t", "</t>"));
        rest = &rest[si_start + si_end + 5..];
    }
    drop(strings_xml);

    // 2. Sheet names
    let mut sheet_names: Vec<String> = Vec::new();
    let workbook_xml = read_xml(archive, "xl/workbook.xml");
    let mut rest = workbook_xml.as_str();
    while let Some(pos) = rest.find("<sheet ") {
        let Some(end) = rest[pos..].find('>') else { break };
        if let Some((_, after)) = rest[pos..pos + end].split_once("name=\"") {
            if let Some((name, _)) = after.split_once('"') {
                sheet_names.push(decode_xml_entities(name));
            }
        }
        rest = &rest[pos + end + 1..];
    }

    // 3. Worksheets, in number order
    let mut sheet_paths: Vec<(usize, String)> = archive
        .file_names()
        .filter_map(Result::ok)
        .filter(|name| name.starts_with("xl/worksheets/sheet") && name.ends_with(".xml"))
        .map(|name| {
            let number = name.trim_start_matches("xl/worksheets/sheet").trim_end_matches(".xml");
            (number.parse().unwrap_or(999), name.to_string())
        })
        .collect();
    sheet_paths.sort_by_key(|(number, _)| *number);

    let mut sheets = Vec::new();
    for (idx, (_, path)) in sheet_paths.into_iter().enumerate() {
        let (rows, truncated) = parse_sheet_rows(&read_xml(archive, &path), &shared_strings, &mut room);
        let name = sheet_names.get(idx).cloned().unwrap_or_else(|| format!("Sheet {}", idx + 1));
        sheets.push(DocSheet { name, rows, truncated });
    }
    sheets
}

fn parse_pptx_blocks(archive: &mut zip::ZipArchive<std::fs::File>) -> Vec<DocBlock> {
    use std::io::Read;

    let mut slide_paths: Vec<(usize, String)> = Vec::new();
    for i in 0..archive.len() {
        let Ok(entry) = archive.by_index_raw(i) else { continue };
        let name = zip_name(&entry);
        if name.starts_with("ppt/slides/slide") && name.ends_with(".xml") {
            let num = name
                .trim_start_matches("ppt/slides/slide")
                .trim_end_matches(".xml")
                .parse::<usize>()
                .unwrap_or(999);
            slide_paths.push((num, name));
        }
    }
    slide_paths.sort_by_key(|(n, _)| *n);

    let mut blocks = Vec::new();
    for (num, path) in slide_paths {
        let Ok(entry) = archive.by_name(&path) else { continue };
        let mut xml = String::new();
        let _ = entry.take(4 * 1024 * 1024).read_to_string(&mut xml);

        blocks.push(DocBlock {
            kind: "slide".into(),
            level: Some(2),
            text: Some(format!("Slide {num}")),
            rows: None,
        });

        let mut rest = xml.as_str();
        while let Some(p_start) = rest.find("<a:p") {
            let after = &rest[p_start + 4..];
            if !after.starts_with('>') && !after.starts_with(' ') {
                rest = after;
                continue;
            }
            let Some(p_end) = rest[p_start..].find("</a:p>") else { break };
            let p_xml = &rest[p_start..p_start + p_end];
            let text = extract_tag_texts(p_xml, "<a:t", "</a:t>").trim().to_string();
            if !text.is_empty() {
                blocks.push(DocBlock {
                    kind: "paragraph".into(),
                    level: None,
                    text: Some(text),
                    rows: None,
                });
            }
            rest = &rest[p_start + p_end + 6..];
        }
    }

    blocks
}

fn parse_rtf_text(raw: &str) -> Vec<DocBlock> {
    let mut out = String::new();
    let bytes = raw.as_bytes();
    let mut i = 0;
    let mut skip_depth: Option<usize> = None;
    let mut depth = 0usize;

    while i < bytes.len() {
        let b = bytes[i];
        match b {
            b'{' => {
                depth += 1;
                let ahead = &raw[i + 1..(i + 24).min(raw.len())];
                if skip_depth.is_none()
                    && (ahead.starts_with("\\fonttbl")
                        || ahead.starts_with("\\colortbl")
                        || ahead.starts_with("\\stylesheet")
                        || ahead.starts_with("\\info")
                        || ahead.starts_with("\\*\\"))
                {
                    skip_depth = Some(depth);
                }
                i += 1;
            }
            b'}' => {
                if skip_depth == Some(depth) {
                    skip_depth = None;
                }
                depth = depth.saturating_sub(1);
                i += 1;
            }
            b'\\' => {
                i += 1;
                if i >= bytes.len() {
                    break;
                }
                let next = bytes[i];
                if matches!(next, b'\\' | b'{' | b'}') {
                    if skip_depth.is_none() {
                        out.push(next as char);
                    }
                    i += 1;
                } else if next == b'\'' && i + 2 < bytes.len() {
                    if let Ok(hex) = u8::from_str_radix(&raw[i + 1..i + 3], 16) {
                        if skip_depth.is_none() {
                            out.push(hex as char);
                        }
                    }
                    i += 3;
                } else {
                    let start = i;
                    while i < bytes.len() && bytes[i].is_ascii_alphabetic() {
                        i += 1;
                    }
                    let word = &raw[start..i];
                    if i < bytes.len() && (bytes[i] == b'-' || bytes[i].is_ascii_digit()) {
                        i += 1;
                        while i < bytes.len() && bytes[i].is_ascii_digit() {
                            i += 1;
                        }
                    }
                    if i < bytes.len() && bytes[i] == b' ' {
                        i += 1;
                    }
                    if skip_depth.is_none() {
                        if word == "par" || word == "line" {
                            out.push('\n');
                        } else if word == "tab" {
                            out.push('\t');
                        }
                    }
                }
            }
            b'\r' | b'\n' => {
                i += 1;
            }
            _ => {
                if skip_depth.is_none() {
                    let ch = raw[i..].chars().next().unwrap();
                    out.push(ch);
                    i += ch.len_utf8();
                } else {
                    i += 1;
                }
            }
        }
    }

    out.lines()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty())
        .map(|l| DocBlock {
            kind: "paragraph".into(),
            level: None,
            text: Some(l.to_string()),
            rows: None,
        })
        .collect()
}

/// Inspect rich office/document files (.docx, .xlsx, .pptx, .odt, .rtf) into structured content.
pub fn inspect_document(canonical: &Path) -> Result<DocumentInspectResult, String> {
    use std::io::Read;
    let meta = std::fs::metadata(canonical)
        .map_err(|e| format!("Failed to read {}: {e}", canonical.display()))?;
    if !meta.is_file() {
        return Err("Not a regular file".into());
    }
    let file_size = meta.len();
    let ext = canonical
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    let mut blocks = Vec::new();
    let mut sheets = Vec::new();

    match ext.as_str() {
        "docx" => {
            let file = std::fs::File::open(canonical).map_err(|e| e.to_string())?;
            let mut archive = zip::ZipArchive::new(file)
                .map_err(|e| format!("Could not read DOCX archive: {e}"))?;
            let mut xml = String::new();
            let doc = archive
                .by_name("word/document.xml")
                .map_err(|_| "DOCX is missing word/document.xml".to_string())?;
            doc.take(16 * 1024 * 1024)
                .read_to_string(&mut xml)
                .map_err(|e| format!("Failed to read DOCX content: {e}"))?;
            blocks = parse_docx_blocks(&xml);
        }
        "xlsx" => {
            let file = std::fs::File::open(canonical).map_err(|e| e.to_string())?;
            let mut archive = zip::ZipArchive::new(file)
                .map_err(|e| format!("Could not read XLSX archive: {e}"))?;
            sheets = parse_xlsx_sheets(&mut archive);
        }
        "pptx" => {
            let file = std::fs::File::open(canonical).map_err(|e| e.to_string())?;
            let mut archive = zip::ZipArchive::new(file)
                .map_err(|e| format!("Could not read PPTX archive: {e}"))?;
            blocks = parse_pptx_blocks(&mut archive);
        }
        "odt" => {
            let file = std::fs::File::open(canonical).map_err(|e| e.to_string())?;
            let mut archive = zip::ZipArchive::new(file)
                .map_err(|e| format!("Could not read ODT archive: {e}"))?;
            let mut xml = String::new();
            let doc = archive
                .by_name("content.xml")
                .map_err(|_| "ODT is missing content.xml".to_string())?;
            doc.take(16 * 1024 * 1024)
                .read_to_string(&mut xml)
                .map_err(|e| format!("Failed to read ODT content: {e}"))?;
            let mut rest = xml.as_str();
            while let Some(p_start) = rest.find("<text:p") {
                let Some(p_end) = rest[p_start..].find("</text:p>") else { break };
                let p_xml = &rest[p_start..p_start + p_end];
                let Some(gt) = p_xml.find('>') else { break };
                let mut text = String::new();
                let mut in_tag = false;
                for ch in p_xml[gt + 1..].chars() {
                    if ch == '<' {
                        in_tag = true;
                    } else if ch == '>' {
                        in_tag = false;
                    } else if !in_tag {
                        text.push(ch);
                    }
                }
                let cleaned = decode_xml_entities(&text).trim().to_string();
                if !cleaned.is_empty() {
                    blocks.push(DocBlock {
                        kind: "paragraph".into(),
                        level: None,
                        text: Some(cleaned),
                        rows: None,
                    });
                }
                rest = &rest[p_start + p_end + 9..];
            }
        }
        "rtf" => {
            let raw = std::fs::read_to_string(canonical)
                .map_err(|e| format!("Failed to read RTF: {e}"))?;
            blocks = parse_rtf_text(&raw);
        }
        _ => return Err(format!("Unsupported document format: .{ext}")),
    }

    let plain_text = blocks.iter().filter_map(|b| b.text.as_deref()).collect::<Vec<_>>().join("\n\n");

    Ok(DocumentInspectResult {
        format: ext,
        file_size,
        blocks,
        sheets,
        plain_text,
    })
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EpubTocItem {
    pub label: String,
    pub href: String,
    pub fragment: Option<String>,
    pub chapter_index: Option<usize>,
    pub depth: usize,
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EpubChapterMeta {
    pub index: usize,
    pub id: String,
    pub href: String,
    pub title: String,
    pub size: u64,
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EpubInspectResult {
    pub title: String,
    pub author: Option<String>,
    pub publisher: Option<String>,
    pub language: Option<String>,
    pub description: Option<String>,
    pub file_size: u64,
    pub cover_data_url: Option<String>,
    pub chapters: Vec<EpubChapterMeta>,
    pub toc: Vec<EpubTocItem>,
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EpubChapterContent {
    pub href: String,
    pub title: Option<String>,
    pub html: String,
    pub plain_text: String,
    pub word_count: usize,
}

fn percent_decode_epub(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let h1 = (bytes[i + 1] as char).to_digit(16);
            let h2 = (bytes[i + 2] as char).to_digit(16);
            if let (Some(a), Some(b)) = (h1, h2) {
                out.push(((a << 4) | b) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| input.to_string())
}

fn resolve_epub_path(base_dir: &str, href: &str) -> String {
    let raw = href.split('#').next().unwrap_or(href);
    let raw = raw.split('?').next().unwrap_or(raw);
    let decoded = percent_decode_epub(raw).replace('\\', "/");
    let combined = if decoded.starts_with('/') || base_dir.is_empty() {
        decoded.trim_start_matches('/').to_string()
    } else {
        format!("{}/{}", base_dir.trim_end_matches('/'), decoded)
    };
    let mut stack: Vec<&str> = Vec::new();
    for seg in combined.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                stack.pop();
            }
            s => stack.push(s),
        }
    }
    stack.join("/")
}

fn epub_parent_dir(path: &str) -> &str {
    match path.rfind('/') {
        Some(idx) => &path[..idx],
        None => "",
    }
}

fn read_zip_string_icase(
    archive: &mut zip::ZipArchive<std::fs::File>,
    target: &str,
    max_bytes: u64,
) -> Option<String> {
    use std::io::Read;
    let exact = archive.by_name(target).ok().map(|f| {
        let mut buf = String::new();
        let _ = f.take(max_bytes).read_to_string(&mut buf);
        buf
    });
    if exact.is_some() {
        return exact;
    }
    let needle = target.to_ascii_lowercase();
    for i in 0..archive.len() {
        if let Ok(entry) = archive.by_index(i) {
            if zip_name(&entry).to_ascii_lowercase() == needle {
                let mut buf = String::new();
                let _ = entry.take(max_bytes).read_to_string(&mut buf);
                return Some(buf);
            }
        }
    }
    None
}

fn read_zip_bytes_icase(
    archive: &mut zip::ZipArchive<std::fs::File>,
    target: &str,
    max_bytes: u64,
) -> Option<Vec<u8>> {
    use std::io::Read;
    if let Ok(entry) = archive.by_name(target) {
        if entry.size() <= max_bytes {
            let mut buf = Vec::new();
            if entry.take(max_bytes).read_to_end(&mut buf).is_ok() {
                return Some(buf);
            }
        }
    }
    let needle = target.to_ascii_lowercase();
    for i in 0..archive.len() {
        if let Ok(entry) = archive.by_index(i) {
            if zip_name(&entry).to_ascii_lowercase() == needle && entry.size() <= max_bytes {
                let mut buf = Vec::new();
                if entry.take(max_bytes).read_to_end(&mut buf).is_ok() {
                    return Some(buf);
                }
            }
        }
    }
    None
}

fn extract_xml_attr(tag: &str, attr_name: &str) -> Option<String> {
    let pattern = format!(
        r#"(?is)(?:^|[\s<])(?:[a-z0-9_-]+:)?{}\s*=\s*(?:"([^"]*)"|'([^']*)')"#,
        regex::escape(attr_name)
    );
    let re = regex::Regex::new(&pattern).ok()?;
    let caps = re.captures(tag)?;
    let val = caps.get(1).or_else(|| caps.get(2))?.as_str();
    Some(decode_xml_entities(val).trim().to_string())
}

fn extract_xml_all_tag_texts(xml: &str, tag_local: &str) -> Vec<String> {
    let pattern = format!(
        r"(?is)<(?:[a-z0-9_-]+:)?{}\b[^>]*>(.*?)</(?:[a-z0-9_-]+:)?{}>",
        regex::escape(tag_local),
        regex::escape(tag_local)
    );
    let Ok(re) = regex::Regex::new(&pattern) else { return Vec::new() };
    re.captures_iter(xml)
        .filter_map(|c| c.get(1))
        .map(|m| strip_html_tags(m.as_str()).trim().to_string())
        .filter(|s| !s.is_empty())
        .collect()
}

fn extract_xml_tag_text(xml: &str, tag_local: &str) -> Option<String> {
    extract_xml_all_tag_texts(xml, tag_local).into_iter().next()
}

fn strip_html_tags(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut in_tag = false;
    let mut last_was_space = false;
    for ch in input.chars() {
        match ch {
            '<' => {
                in_tag = true;
                if !last_was_space && !out.is_empty() {
                    out.push(' ');
                    last_was_space = true;
                }
            }
            '>' => {
                in_tag = false;
            }
            _ if !in_tag => {
                if ch.is_whitespace() {
                    if !last_was_space && !out.is_empty() {
                        out.push(' ');
                        last_was_space = true;
                    }
                } else {
                    out.push(ch);
                    last_was_space = false;
                }
            }
            _ => {}
        }
    }
    decode_xml_entities(out.trim())
}

fn parse_epub_ncx_toc(
    ncx_xml: &str,
    ncx_dir: &str,
    chapter_index_by_href: &std::collections::HashMap<String, usize>,
) -> Vec<EpubTocItem> {
    let mut items = Vec::new();
    let token_re = regex::Regex::new(
        r#"(?is)<(?:[a-z0-9_-]+:)?navPoint\b[^>]*>|</(?:[a-z0-9_-]+:)?navPoint>|<(?:[a-z0-9_-]+:)?text\b[^>]*>(.*?)</(?:[a-z0-9_-]+:)?text>|<(?:[a-z0-9_-]+:)?content\b([^>]*)>"#,
    )
    .ok();
    let Some(re) = token_re else { return items };

    let mut depth: usize = 0;
    let mut pending_label: Option<String> = None;
    for m in re.captures_iter(ncx_xml) {
        let full = m.get(0).map(|x| x.as_str()).unwrap_or("");
        let lower = full.to_ascii_lowercase();
        if lower.starts_with("</") {
            depth = depth.saturating_sub(1);
        } else if lower.contains("navpoint") {
            depth += 1;
            pending_label = None;
        } else if let Some(txt) = m.get(1) {
            let label = strip_html_tags(txt.as_str());
            if !label.is_empty() {
                pending_label = Some(label);
            }
        } else if let Some(attrs) = m.get(2) {
            if let Some(src) = extract_xml_attr(attrs.as_str(), "src") {
                let fragment = src.split_once('#').map(|(_, f)| f.to_string()).filter(|f| !f.is_empty());
                let resolved = resolve_epub_path(ncx_dir, &src);
                let chapter_index = chapter_index_by_href
                    .get(&resolved)
                    .or_else(|| chapter_index_by_href.get(&resolved.to_ascii_lowercase()))
                    .copied();
                let label = pending_label
                    .take()
                    .unwrap_or_else(|| resolved.rsplit('/').next().unwrap_or(&resolved).to_string());
                items.push(EpubTocItem {
                    label,
                    href: resolved,
                    fragment,
                    chapter_index,
                    depth: depth.saturating_sub(1),
                });
            }
        }
    }
    items
}

fn parse_epub_nav_toc(
    nav_xhtml: &str,
    nav_dir: &str,
    chapter_index_by_href: &std::collections::HashMap<String, usize>,
) -> Vec<EpubTocItem> {
    let mut items = Vec::new();
    let nav_re = regex::Regex::new(r#"(?is)<nav\b[^>]*epub:type\s*=\s*["'][^"']*toc[^"']*["'][^>]*>(.*?)</nav>"#)
        .ok();
    let section = nav_re
        .and_then(|re| re.captures(nav_xhtml))
        .and_then(|c| c.get(1))
        .map(|m| m.as_str())
        .or_else(|| {
            regex::Regex::new(r#"(?is)<nav\b[^>]*>(.*?)</nav>"#)
                .ok()
                .and_then(|re| re.captures(nav_xhtml))
                .and_then(|c| c.get(1))
                .map(|m| m.as_str())
        })
        .unwrap_or(nav_xhtml);

    let token_re = regex::Regex::new(r#"(?is)<ol\b[^>]*>|</ol>|<a\b([^>]*)>(.*?)</a>"#).ok();
    let Some(re) = token_re else { return items };
    let mut depth: usize = 0;
    for cap in re.captures_iter(section) {
        let full = cap.get(0).map(|x| x.as_str()).unwrap_or("");
        let lower = full.to_ascii_lowercase();
        if lower.starts_with("<ol") {
            depth += 1;
        } else if lower.starts_with("</ol") {
            depth = depth.saturating_sub(1);
        } else if let (Some(attrs), Some(inner)) = (cap.get(1), cap.get(2)) {
            if let Some(href) = extract_xml_attr(attrs.as_str(), "href") {
                let label = strip_html_tags(inner.as_str());
                if label.is_empty() {
                    continue;
                }
                let fragment = href.split_once('#').map(|(_, f)| f.to_string()).filter(|f| !f.is_empty());
                let resolved = resolve_epub_path(nav_dir, &href);
                let chapter_index = chapter_index_by_href
                    .get(&resolved)
                    .or_else(|| chapter_index_by_href.get(&resolved.to_ascii_lowercase()))
                    .copied();
                items.push(EpubTocItem {
                    label,
                    href: resolved,
                    fragment,
                    chapter_index,
                    depth: depth.saturating_sub(1),
                });
            }
        }
    }
    items
}

fn extract_chapter_title_from_xhtml(xhtml: &str) -> Option<String> {
    for tag in ["h1", "h2", "h3", "title"] {
        if let Some(t) = extract_xml_tag_text(xhtml, tag) {
            let trimmed = t.trim();
            if !trimmed.is_empty()
                && trimmed.len() <= 140
                && !trimmed.eq_ignore_ascii_case("unknown")
                && !trimmed.eq_ignore_ascii_case("untitled")
            {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

/// Inspect an `.epub` archive: metadata, cover image, ordered spine chapters, and TOC.
pub fn inspect_epub(canonical: &Path) -> Result<EpubInspectResult, String> {
    let meta = std::fs::metadata(canonical)
        .map_err(|e| format!("Failed to read {}: {e}", canonical.display()))?;
    if !meta.is_file() {
        return Err("Not a regular file".into());
    }
    let file_size = meta.len();
    let file = std::fs::File::open(canonical).map_err(|e| e.to_string())?;
    let mut archive = zip::ZipArchive::new(file)
        .map_err(|e| format!("Could not open EPUB archive: {e}"))?;

    // 1. Find OPF package path via META-INF/container.xml (fallback: first .opf file).
    let mut opf_path = read_zip_string_icase(&mut archive, "META-INF/container.xml", 512 * 1024)
        .and_then(|xml| {
            let re = regex::Regex::new(r#"(?is)<rootfile\b[^>]*>"#).ok()?;
            for m in re.find_iter(&xml) {
                if let Some(fp) = extract_xml_attr(m.as_str(), "full-path") {
                    if !fp.is_empty() {
                        return Some(resolve_epub_path("", &fp));
                    }
                }
            }
            None
        });

    if opf_path.is_none() {
        for i in 0..archive.len() {
            if let Ok(entry) = archive.by_index(i) {
                if zip_name(&entry).to_ascii_lowercase().ends_with(".opf") {
                    opf_path = Some(zip_name(&entry));
                    break;
                }
            }
        }
    }

    let opf_path = opf_path.ok_or_else(|| "EPUB is missing its OPF package manifest".to_string())?;
    let opf_xml = read_zip_string_icase(&mut archive, &opf_path, 4 * 1024 * 1024)
        .ok_or_else(|| format!("Could not read OPF manifest: {opf_path}"))?;
    let opf_dir = epub_parent_dir(&opf_path).to_string();

    let fallback_title = canonical
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Untitled Book")
        .to_string();
    let title = extract_xml_tag_text(&opf_xml, "title").unwrap_or(fallback_title);
    let authors = extract_xml_all_tag_texts(&opf_xml, "creator");
    let author = if authors.is_empty() {
        None
    } else {
        Some(authors.join(", "))
    };
    let publisher = extract_xml_tag_text(&opf_xml, "publisher");
    let language = extract_xml_tag_text(&opf_xml, "language");
    let description = extract_xml_tag_text(&opf_xml, "description");

    // 2. Parse <manifest> items.
    struct ManifestItem {
        href: String,
        media_type: String,
        properties: String,
    }
    let mut manifest: std::collections::HashMap<String, ManifestItem> = std::collections::HashMap::new();
    let item_re = regex::Regex::new(r#"(?is)<(?:[a-z0-9_-]+:)?item\b([^>]*)>"#)
        .map_err(|e| e.to_string())?;
    let mut nav_href: Option<String> = None;
    let mut ncx_href: Option<String> = None;
    let mut cover_href: Option<String> = None;

    // EPUB 2 <meta name="cover" content="cover-image-id"/>
    let mut cover_meta_id: Option<String> = None;
    if let Ok(meta_re) = regex::Regex::new(r#"(?is)<(?:[a-z0-9_-]+:)?meta\b([^>]*)>"#) {
        for cap in meta_re.captures_iter(&opf_xml) {
            let attrs = cap.get(1).map(|m| m.as_str()).unwrap_or("");
            if let Some(name) = extract_xml_attr(attrs, "name") {
                if name.eq_ignore_ascii_case("cover") {
                    cover_meta_id = extract_xml_attr(attrs, "content");
                }
            }
        }
    }

    for cap in item_re.captures_iter(&opf_xml) {
        let attrs = cap.get(1).map(|m| m.as_str()).unwrap_or("");
        let Some(id) = extract_xml_attr(attrs, "id") else { continue };
        let Some(href_raw) = extract_xml_attr(attrs, "href") else { continue };
        let media_type = extract_xml_attr(attrs, "media-type").unwrap_or_default();
        let properties = extract_xml_attr(attrs, "properties").unwrap_or_default();
        let resolved = resolve_epub_path(&opf_dir, &href_raw);

        if properties.split_whitespace().any(|p| p == "nav") {
            nav_href = Some(resolved.clone());
        }
        if media_type.eq_ignore_ascii_case("application/x-dtbncx+xml") || resolved.to_ascii_lowercase().ends_with(".ncx") {
            ncx_href = Some(resolved.clone());
        }
        if properties.split_whitespace().any(|p| p == "cover-image")
            || cover_meta_id.as_deref() == Some(id.as_str())
        {
            if media_type.starts_with("image/") {
                cover_href = Some(resolved.clone());
            }
        } else if cover_href.is_none()
            && media_type.starts_with("image/")
            && (id.to_ascii_lowercase().contains("cover") || resolved.to_ascii_lowercase().contains("cover"))
        {
            cover_href = Some(resolved.clone());
        }

        manifest.insert(
            id,
            ManifestItem {
                href: resolved,
                media_type,
                properties,
            },
        );
    }

    // Check <spine toc="ncx"> override
    if let Ok(spine_tag_re) = regex::Regex::new(r#"(?is)<(?:[a-z0-9_-]+:)?spine\b([^>]*)>"#) {
        if let Some(cap) = spine_tag_re.captures(&opf_xml) {
            let attrs = cap.get(1).map(|m| m.as_str()).unwrap_or("");
            if let Some(toc_id) = extract_xml_attr(attrs, "toc") {
                if let Some(item) = manifest.get(&toc_id) {
                    ncx_href = Some(item.href.clone());
                }
            }
        }
    }

    // Build size lookup from ZIP central directory.
    let mut size_by_path: std::collections::HashMap<String, u64> = std::collections::HashMap::new();
    for i in 0..archive.len() {
        if let Ok(entry) = archive.by_index(i) {
            let name = zip_name(&entry);
            size_by_path.insert(name.to_ascii_lowercase(), entry.size());
        }
    }

    // 3. Parse <spine> <itemref idref="..."/>
    let mut chapters: Vec<EpubChapterMeta> = Vec::new();
    let itemref_re = regex::Regex::new(r#"(?is)<(?:[a-z0-9_-]+:)?itemref\b([^>]*)>"#)
        .map_err(|e| e.to_string())?;
    for cap in itemref_re.captures_iter(&opf_xml) {
        let attrs = cap.get(1).map(|m| m.as_str()).unwrap_or("");
        let Some(idref) = extract_xml_attr(attrs, "idref") else { continue };
        let Some(item) = manifest.get(&idref) else { continue };
        let lower_mt = item.media_type.to_ascii_lowercase();
        let lower_href = item.href.to_ascii_lowercase();
        let is_doc = lower_mt.contains("html")
            || lower_mt.contains("xml")
            || lower_href.ends_with(".xhtml")
            || lower_href.ends_with(".html")
            || lower_href.ends_with(".htm");
        if !is_doc && !item.properties.is_empty() {
            continue;
        }
        let size = size_by_path.get(&lower_href).copied().unwrap_or(0);
        let idx = chapters.len();
        chapters.push(EpubChapterMeta {
            index: idx,
            id: idref,
            href: item.href.clone(),
            title: String::new(),
            size,
        });
    }

    // Fallback if spine was empty: pick all HTML/XHTML files in archive.
    if chapters.is_empty() {
        let mut fallback: Vec<(String, u64)> = Vec::new();
        for i in 0..archive.len() {
            if let Ok(entry) = archive.by_index(i) {
                let name = zip_name(&entry);
                let lower = name.to_ascii_lowercase();
                if lower.ends_with(".xhtml") || lower.ends_with(".html") || lower.ends_with(".htm") {
                    fallback.push((name, entry.size()));
                }
            }
        }
        fallback.sort_by(|a, b| a.0.cmp(&b.0));
        for (idx, (href, size)) in fallback.into_iter().enumerate() {
            chapters.push(EpubChapterMeta {
                index: idx,
                id: format!("ch-{idx}"),
                href,
                title: String::new(),
                size,
            });
        }
    }

    let mut chapter_index_by_href: std::collections::HashMap<String, usize> =
        std::collections::HashMap::new();
    for ch in &chapters {
        chapter_index_by_href.insert(ch.href.clone(), ch.index);
        chapter_index_by_href.insert(ch.href.to_ascii_lowercase(), ch.index);
    }

    // 4. Parse TOC (prefer EPUB 3 NAV, fall back to EPUB 2 NCX).
    let mut toc: Vec<EpubTocItem> = Vec::new();
    if let Some(ref nh) = nav_href {
        if let Some(nav_xml) = read_zip_string_icase(&mut archive, nh, 2 * 1024 * 1024) {
            toc = parse_epub_nav_toc(&nav_xml, epub_parent_dir(nh), &chapter_index_by_href);
        }
    }
    if toc.is_empty() {
        if let Some(ref ncx) = ncx_href {
            if let Some(ncx_xml) = read_zip_string_icase(&mut archive, ncx, 2 * 1024 * 1024) {
                toc = parse_epub_ncx_toc(&ncx_xml, epub_parent_dir(ncx), &chapter_index_by_href);
            }
        }
    }

    // Fill chapter titles from TOC first, then sniff from chapter HTML header if still empty.
    for item in &toc {
        if let Some(idx) = item.chapter_index {
            if let Some(ch) = chapters.get_mut(idx) {
                if ch.title.is_empty() {
                    ch.title = item.label.clone();
                }
            }
        }
    }
    for ch in &mut chapters {
        if ch.title.is_empty() {
            if let Some(head) = read_zip_string_icase(&mut archive, &ch.href, 64 * 1024) {
                if let Some(sniffed) = extract_chapter_title_from_xhtml(&head) {
                    ch.title = sniffed;
                }
            }
        }
        if ch.title.is_empty() {
            ch.title = format!("Section {}", ch.index + 1);
        }
    }

    // If the EPUB had no TOC at all, synthesize one from the spine chapters.
    if toc.is_empty() {
        toc = chapters
            .iter()
            .map(|ch| EpubTocItem {
                label: ch.title.clone(),
                href: ch.href.clone(),
                fragment: None,
                chapter_index: Some(ch.index),
                depth: 0,
            })
            .collect();
    }

    // 5. Encode cover image as data URL if present.
    let cover_data_url = cover_href.and_then(|ch| {
        let bytes = read_zip_bytes_icase(&mut archive, &ch, 4 * 1024 * 1024)?;
        let mime = mime_for_path(Path::new(&ch));
        Some(format!("data:{mime};base64,{}", encode_base64(&bytes)))
    });

    Ok(EpubInspectResult {
        title,
        author,
        publisher,
        language,
        description,
        file_size,
        cover_data_url,
        chapters,
        toc,
    })
}

/// Read, sanitize, and inline images for a single EPUB chapter XHTML entry.
pub fn read_epub_chapter(canonical: &Path, chapter_href: &str) -> Result<EpubChapterContent, String> {
    let file = std::fs::File::open(canonical).map_err(|e| e.to_string())?;
    let mut archive = zip::ZipArchive::new(file)
        .map_err(|e| format!("Could not open EPUB archive: {e}"))?;

    let normalized = resolve_epub_path("", chapter_href);
    let raw = read_zip_string_icase(&mut archive, &normalized, 8 * 1024 * 1024)
        .ok_or_else(|| format!("Chapter not found in EPUB: {normalized}"))?;
    let chapter_dir = epub_parent_dir(&normalized).to_string();
    let title = extract_chapter_title_from_xhtml(&raw);

    // Extract <body>...</body> inner HTML if present.
    let mut body = regex::Regex::new(r"(?is)<body\b[^>]*>(.*?)</body>")
        .ok()
        .and_then(|re| re.captures(&raw))
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string())
        .unwrap_or_else(|| raw.clone());

    // Strip unsafe or theme-breaking tags (<script>, <style>, <iframe>, <object>, <embed>, <link>, <meta>).
    for pat in [
        r"(?is)<script\b[^>]*>.*?</script>",
        r"(?is)<style\b[^>]*>.*?</style>",
        r"(?is)<iframe\b[^>]*>.*?</iframe>",
        r"(?is)<object\b[^>]*>.*?</object>",
        r"(?is)<(?:embed|link|meta|base)\b[^>]*>",
    ] {
        if let Ok(re) = regex::Regex::new(pat) {
            body = re.replace_all(&body, "").into_owned();
        }
    }

    // Strip inline JS event handlers (onclick=, onload=, etc.) and hardcoded inline style attributes
    // that break dark mode or multi-column book pagination.
    if let Ok(re) = regex::Regex::new(r#"(?is)\s+(?:on[a-z]+|style)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)"#) {
        body = re.replace_all(&body, "").into_owned();
    }

    // Inline <img src="..."> and SVG <image href="..." / xlink:href="..."> as data: URIs.
    if let Ok(img_re) = regex::Regex::new(
        r#"(?is)(<(?:img|image)\b[^>]*?\s(?:xlink:)?(?:src|href)\s*=\s*)(?:"([^"]*)"|'([^']*)')"#,
    ) {
        let mut image_cache: std::collections::HashMap<String, String> = std::collections::HashMap::new();
        let mut rebuilt = String::with_capacity(body.len());
        let mut last_end = 0;
        for cap in img_re.captures_iter(&body) {
            let full = cap.get(0).unwrap();
            let prefix = cap.get(1).unwrap().as_str();
            let src_raw = cap
                .get(2)
                .or_else(|| cap.get(3))
                .map(|m| m.as_str())
                .unwrap_or("");
            rebuilt.push_str(&body[last_end..full.start()]);
            let trimmed = src_raw.trim();
            if trimmed.starts_with("data:") || trimmed.starts_with("http://") || trimmed.starts_with("https://") {
                rebuilt.push_str(full.as_str());
            } else if !trimmed.is_empty() {
                let resolved = resolve_epub_path(&chapter_dir, trimmed);
                let data_url = if let Some(cached) = image_cache.get(&resolved) {
                    Some(cached.clone())
                } else if let Some(bytes) = read_zip_bytes_icase(&mut archive, &resolved, 4 * 1024 * 1024) {
                    let mime = mime_for_path(Path::new(&resolved));
                    let url = format!("data:{mime};base64,{}", encode_base64(&bytes));
                    image_cache.insert(resolved.clone(), url.clone());
                    Some(url)
                } else {
                    None
                };
                if let Some(url) = data_url {
                    rebuilt.push_str(prefix);
                    rebuilt.push('"');
                    rebuilt.push_str(&url);
                    rebuilt.push('"');
                } else {
                    rebuilt.push_str(full.as_str());
                }
            } else {
                rebuilt.push_str(full.as_str());
            }
            last_end = full.end();
        }
        rebuilt.push_str(&body[last_end..]);
        body = rebuilt;
    }

    // Rewrite <a href="..."> so internal links carry data-epub-href and external links open safely.
    if let Ok(a_re) = regex::Regex::new(r#"(?is)<a\b([^>]*)>"#) {
        let mut rebuilt = String::with_capacity(body.len());
        let mut last_end = 0;
        for cap in a_re.captures_iter(&body) {
            let full = cap.get(0).unwrap();
            let attrs = cap.get(1).map(|m| m.as_str()).unwrap_or("");
            rebuilt.push_str(&body[last_end..full.start()]);
            if let Some(href) = extract_xml_attr(attrs, "href") {
                let lower = href.to_ascii_lowercase();
                if lower.starts_with("javascript:") {
                    rebuilt.push_str("<a>");
                } else if lower.starts_with("http://") || lower.starts_with("https://") || lower.starts_with("mailto:") {
                    let safe_href = href.replace('"', "&quot;");
                    rebuilt.push_str(&format!(
                        r#"<a href="{safe_href}" target="_blank" rel="noopener noreferrer">"#
                    ));
                } else if href.starts_with('#') {
                    let frag = href.trim_start_matches('#').replace('"', "&quot;");
                    rebuilt.push_str(&format!(
                        r##"<a href="#{frag}" data-epub-href="{normalized}#{frag}">"##
                    ));
                } else {
                    let (target_file, frag) = match href.split_once('#') {
                        Some((f, a)) => (resolve_epub_path(&chapter_dir, f), Some(a)),
                        None => (resolve_epub_path(&chapter_dir, &href), None),
                    };
                    let epub_ref = match frag {
                        Some(a) if !a.is_empty() => format!("{target_file}#{a}"),
                        _ => target_file,
                    }
                    .replace('"', "&quot;");
                    rebuilt.push_str(&format!(r##"<a href="#" data-epub-href="{epub_ref}">"##));
                }
            } else {
                rebuilt.push_str(full.as_str());
            }
            last_end = full.end();
        }
        rebuilt.push_str(&body[last_end..]);
        body = rebuilt;
    }

    // Extract clean plain text for TTS (Speak) and word count.
    let plain_text = strip_html_tags(&body);
    let word_count = plain_text.split_whitespace().count();

    Ok(EpubChapterContent {
        href: normalized,
        title,
        html: body,
        plain_text,
        word_count,
    })
}

/// Whether this OS supports setting Agentcity as the default app for Markdown
/// files, and whether it is already the default handler.
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DefaultAppStatus {
    pub supported: bool,
    pub is_default: bool,
}

#[cfg(target_os = "macos")]
mod macos_defaults {
    use std::ffi::{c_char, c_void, CStr, CString};

    type CFStringRef = *const c_void;
    type CFAllocatorRef = *const c_void;
    type LSRolesMask = u32;
    type OSStatus = i32;

    const K_CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;
    const K_LS_ROLES_VIEWER: LSRolesMask = 0x0000_0002;
    const K_LS_ROLES_ALL: LSRolesMask = 0xFFFF_FFFF;

    // Primary macOS UTIs associated with `.md` / `.markdown` files.
    const PRIMARY_MARKDOWN_UTI: &str = "net.daringfireball.markdown";
    const MARKDOWN_UTIS: &[&str] = &[PRIMARY_MARKDOWN_UTI, "public.markdown"];

    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        fn CFStringCreateWithCString(
            alloc: CFAllocatorRef,
            c_str: *const c_char,
            encoding: u32,
        ) -> CFStringRef;
        fn CFStringGetCString(
            the_string: CFStringRef,
            buffer: *mut c_char,
            buffer_size: isize,
            encoding: u32,
        ) -> u8;
        fn CFRelease(cf: *const c_void);
    }

    #[link(name = "CoreServices", kind = "framework")]
    unsafe extern "C" {
        fn LSCopyDefaultRoleHandlerForContentType(
            in_content_type: CFStringRef,
            in_role: LSRolesMask,
        ) -> CFStringRef;
        fn LSSetDefaultRoleHandlerForContentType(
            in_content_type: CFStringRef,
            in_role: LSRolesMask,
            in_handler_bundle_id: CFStringRef,
        ) -> OSStatus;
    }

    struct CfString(CFStringRef);
    impl CfString {
        fn new(text: &str) -> Option<Self> {
            let cstr = CString::new(text).ok()?;
            let ptr = unsafe {
                CFStringCreateWithCString(std::ptr::null(), cstr.as_ptr(), K_CF_STRING_ENCODING_UTF8)
            };
            (!ptr.is_null()).then_some(Self(ptr))
        }
    }
    impl Drop for CfString {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { CFRelease(self.0) };
            }
        }
    }

    fn cf_to_string(ptr: CFStringRef) -> Option<String> {
        if ptr.is_null() {
            return None;
        }
        let mut buf = vec![0u8; 512];
        let ok = unsafe {
            CFStringGetCString(
                ptr,
                buf.as_mut_ptr() as *mut c_char,
                buf.len() as isize,
                K_CF_STRING_ENCODING_UTF8,
            )
        };
        if ok == 0 {
            return None;
        }
        let cstr = unsafe { CStr::from_ptr(buf.as_ptr() as *const c_char) };
        cstr.to_str().ok().map(str::to_string)
    }

    pub fn is_default(bundle_id: &str) -> bool {
        let Some(uti) = CfString::new(PRIMARY_MARKDOWN_UTI) else {
            return false;
        };
        for role in [K_LS_ROLES_VIEWER, K_LS_ROLES_ALL] {
            let handler = unsafe { LSCopyDefaultRoleHandlerForContentType(uti.0, role) };
            if !handler.is_null() {
                let name = cf_to_string(handler);
                unsafe { CFRelease(handler) };
                if let Some(name) = name {
                    return name.eq_ignore_ascii_case(bundle_id);
                }
            }
        }
        false
    }

    pub fn set_default(bundle_id: &str) -> Result<(), String> {
        let bundle = CfString::new(bundle_id)
            .ok_or_else(|| "Could not encode bundle identifier.".to_string())?;
        let mut primary_status = 0;
        for (i, uti_name) in MARKDOWN_UTIS.iter().enumerate() {
            let Some(uti) = CfString::new(uti_name) else {
                continue;
            };
            let status =
                unsafe { LSSetDefaultRoleHandlerForContentType(uti.0, K_LS_ROLES_ALL, bundle.0) };
            if i == 0 {
                primary_status = status;
            }
        }
        if primary_status == 0 {
            Ok(())
        } else {
            Err(format!(
                "macOS refused to change the default Markdown app (OSStatus {primary_status})."
            ))
        }
    }
}

pub fn markdown_default_status(bundle_id: &str) -> DefaultAppStatus {
    #[cfg(target_os = "macos")]
    {
        DefaultAppStatus {
            supported: true,
            is_default: macos_defaults::is_default(bundle_id),
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = bundle_id;
        DefaultAppStatus {
            supported: false,
            is_default: false,
        }
    }
}

pub fn set_default_markdown_app(bundle_id: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        macos_defaults::set_default(bundle_id)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = bundle_id;
        Err("Setting the default Markdown app from inside Agentcity is currently supported on macOS.".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_folder_can_be_named_from_the_home_folder() {
        let (home, folder) = resolve_within_home(Some("~")).unwrap();
        assert_eq!(folder, home);
        assert_eq!(resolve_within_home(Some("~/")).unwrap().1, home);
        assert!(resolve_within_home(Some("~/..")).is_err());
    }

    #[test]
    fn sheet_cells_stay_in_their_columns_when_empty_ones_are_left_out() {
        let shared = vec!["name".to_string(), "city".to_string()];
        let xml = r#"<sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row>
            <row r="2"><c r="B2"><v>7</v></c><c r="AA2" t="inlineStr"><is><t>far</t></is></c></row></sheetData>"#;
        let (rows, truncated) = parse_sheet_rows(xml, &shared, &mut usize::MAX.clone());
        assert_eq!(rows[0], ["name", "", "city"]);
        assert_eq!(rows[1][1], "7");
        assert_eq!((rows[1].len(), rows[1][26].as_str()), (27, "far"));
        assert!(!truncated);

        let wide = r#"<row r="1"><c r="XFD1"><v>1</v></c></row>"#.repeat(1_000);
        let (rows, truncated) = parse_sheet_rows(&wide, &[], &mut (40_000 * std::mem::size_of::<String>()));
        assert_eq!((rows.len(), truncated), (2, true));
    }

    struct TempDir(PathBuf);
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn temp_root() -> (TempDir, PathBuf) {
        let base = std::env::temp_dir().join(format!("agentcity-files-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(base.join("project/src")).unwrap();
        std::fs::create_dir_all(base.join("project/.git")).unwrap();
        std::fs::create_dir_all(base.join("outside")).unwrap();
        std::fs::write(base.join("project/src/a.ts"), "a").unwrap();
        std::fs::write(base.join("outside/secret"), "s").unwrap();
        let root = dunce::canonicalize(base.join("project")).unwrap();
        (TempDir(base), root)
    }

    #[test]
    fn inside_root_is_allowed() {
        let (_guard, root) = temp_root();
        assert_eq!(resolve_in_root(&root, "src/a.ts").unwrap(), root.join("src/a.ts"));
        assert_eq!(resolve_in_root(&root, "./src/a.ts").unwrap(), root.join("src/a.ts"));
        // Not existing yet (create / rename target).
        assert_eq!(
            resolve_in_root(&root, "new/dir/b.ts").unwrap(),
            root.join("new/dir/b.ts")
        );
    }

    #[test]
    fn parent_and_absolute_paths_are_rejected() {
        let (_guard, root) = temp_root();
        assert!(resolve_in_root(&root, "../outside/secret").is_err());
        assert!(resolve_in_root(&root, "src/../../outside/secret").is_err());
        assert!(resolve_in_root(&root, "/etc/passwd").is_err());
        assert!(resolve_in_root(&root, "").is_err());
        assert!(resolve_in_root(&root, ".").is_err());
    }

    #[test]
    fn git_dir_is_rejected() {
        let (_guard, root) = temp_root();
        assert!(resolve_in_root(&root, ".git/config").is_err());
        assert!(resolve_in_root(&root, ".git").is_err());
        assert!(resolve_in_root(&root, "src/.GIT/hooks/x").is_err());
    }

    #[cfg(unix)]
    #[test]
    fn symlink_escapes_are_rejected() {
        let (guard, root) = temp_root();
        let outside = guard.0.join("outside");
        std::os::unix::fs::symlink(outside.join("secret"), root.join("link")).unwrap();
        std::os::unix::fs::symlink(&outside, root.join("linkdir")).unwrap();
        std::os::unix::fs::symlink(root.join(".git"), root.join("gitlink")).unwrap();
        assert!(resolve_in_root(&root, "link").is_err());
        assert!(resolve_in_root(&root, "linkdir/new.ts").is_err());
        assert!(resolve_in_root(&root, "gitlink/config").is_err());
        // An in-root link is fine.
        std::os::unix::fs::symlink(root.join("src/a.ts"), root.join("alias.ts")).unwrap();
        assert!(resolve_in_root(&root, "alias.ts").is_ok());
    }

    #[test]
    fn only_files_opened_from_the_os_can_be_read() {
        let (guard, root) = temp_root();
        let opened = OpenedFiles::default();
        let secret = guard.0.join("outside/secret");
        assert!(opened.read(&secret.to_string_lossy()).is_err());
        assert!(!opened.add(&root)); // folders are ignored
        assert!(opened.add(&root.join("src/a.ts")));
        let pending = opened.take_pending();
        assert_eq!(pending.len(), 1);
        assert!(opened.take_pending().is_empty());
        assert_eq!(opened.read(&pending[0]).unwrap(), "a");
        assert!(opened.read(&secret.to_string_lossy()).is_err());
    }

    #[test]
    fn create_write_rename_round_trip() {
        let (_guard, root) = temp_root();
        create(&root, "new/b.ts", "one").unwrap();
        assert!(create(&root, "new/b.ts", "").is_err());
        write(&root, "new/b.ts", "two").unwrap();
        assert!(write(&root, "missing.ts", "x").is_err());
        assert!(write(&root, "new/b.ts", &"x".repeat(MAX_WRITE_BYTES + 1)).is_err());
        assert!(rename(&root, "new/b.ts", "src/a.ts").is_err());
        rename(&root, "new/b.ts", "moved/c.ts").unwrap();
        assert_eq!(std::fs::read_to_string(root.join("moved/c.ts")).unwrap(), "two");
    }
}

#[cfg(test)]
mod move_tests {
    use super::*;

    fn tmp() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("cc-move-{}-{}", std::process::id(), rand_suffix()));
        std::fs::create_dir_all(&dir).unwrap();
        dunce::canonicalize(&dir).unwrap()
    }
    fn rand_suffix() -> usize {
        static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    }
    fn s(p: &Path) -> String {
        p.to_string_lossy().to_string()
    }

    #[test]
    fn moves_files_and_folders() {
        let root = tmp();
        std::fs::write(root.join("a.txt"), "a").unwrap();
        std::fs::create_dir_all(root.join("src/inner")).unwrap();
        std::fs::create_dir_all(root.join("dest")).unwrap();
        let moved = move_local_paths(&[s(&root.join("a.txt")), s(&root.join("src"))], &s(&root.join("dest"))).unwrap();
        assert_eq!(moved.len(), 2);
        assert!(root.join("dest/a.txt").is_file());
        assert!(root.join("dest/src/inner").is_dir());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn refuses_overwrite_and_self_nesting_without_changing_anything() {
        let root = tmp();
        std::fs::write(root.join("a.txt"), "new").unwrap();
        std::fs::create_dir_all(root.join("dest")).unwrap();
        std::fs::write(root.join("dest/a.txt"), "old").unwrap();
        std::fs::write(root.join("b.txt"), "b").unwrap();
        let err = move_local_paths(&[s(&root.join("b.txt")), s(&root.join("a.txt"))], &s(&root.join("dest"))).unwrap_err();
        assert!(err.contains("already exists"), "{err}");
        assert!(root.join("b.txt").is_file(), "nothing moves when one item is blocked");
        assert_eq!(std::fs::read_to_string(root.join("dest/a.txt")).unwrap(), "old");

        std::fs::create_dir_all(root.join("dest/sub")).unwrap();
        let err = move_local_paths(&[s(&root.join("dest"))], &s(&root.join("dest/sub"))).unwrap_err();
        assert!(err.contains("into itself"), "{err}");
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn project_rename_refuses_moving_folder_into_itself() {
        let root = tmp();
        std::fs::create_dir_all(root.join("lib/sub")).unwrap();
        let err = rename(&root, "lib", "lib/sub/lib").unwrap_err();
        assert!(err.contains("into itself"), "{err}");
        rename(&root, "lib/sub", "sub").unwrap();
        assert!(root.join("sub").is_dir());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn create_dir_creates_nested_and_rejects_escape() {
        let root = tmp();
        create_dir(&root, "a/b/c").unwrap();
        assert!(root.join("a/b/c").is_dir());
        assert!(create_dir(&root, "a/b/c").is_err());
        assert!(create_dir(&root, "../escape").is_err());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn duplicate_suffixes_without_overwrite_and_copies_dirs() {
        let root = tmp();
        std::fs::write(root.join("note.md"), "hello").unwrap();
        let c1 = duplicate(&root, "note.md").unwrap();
        assert_eq!(c1, "note-copy.md");
        let c2 = duplicate(&root, "note.md").unwrap();
        assert_eq!(c2, "note-copy-2.md");
        assert_eq!(std::fs::read_to_string(root.join("note.md")).unwrap(), "hello");
        assert_eq!(std::fs::read_to_string(root.join("note-copy-2.md")).unwrap(), "hello");

        std::fs::create_dir_all(root.join("pkg/sub")).unwrap();
        std::fs::write(root.join("pkg/sub/a.ts"), "1").unwrap();
        let d1 = duplicate(&root, "pkg").unwrap();
        assert_eq!(d1, "pkg-copy");
        assert!(root.join("pkg-copy/sub/a.ts").is_file());
        assert!(duplicate(&root, "").is_err());
        assert!(duplicate(&root, "../nope").is_err());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn local_files_are_copied_next_to_each_other_and_new_folders_get_a_free_name() {
        let root = tmp();
        let s = |p: &Path| to_posix(p);
        std::fs::create_dir_all(root.join("a/sub")).unwrap();
        std::fs::write(root.join("a/note.md"), "hi").unwrap();
        let copies = copy_local_paths(&[s(&root.join("a/note.md")), s(&root.join("a/sub"))], &s(&root.join("a"))).unwrap();
        assert!(copies[0].ends_with("/a/note-copy.md") && copies[1].ends_with("/a/sub-copy"), "{copies:?}");
        assert!(copy_local_paths(&[s(&root.join("a"))], &s(&root.join("a/sub"))).unwrap_err().contains("into itself"));

        assert!(create_local_folder(&s(&root)).unwrap().ends_with("/untitled folder"));
        assert!(create_local_folder(&s(&root)).unwrap().ends_with("/untitled folder 2"));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_link_is_moved_renamed_and_copied_as_a_link() {
        let root = tmp();
        let s = |p: &Path| to_posix(p);
        std::fs::create_dir_all(root.join("real")).unwrap();
        std::fs::create_dir_all(root.join("dest")).unwrap();
        std::fs::write(root.join("real/keep.txt"), "x").unwrap();
        std::os::unix::fs::symlink(root.join("real"), root.join("link")).unwrap();

        let copied = copy_local_paths(&[s(&root.join("link"))], &s(&root.join("dest"))).unwrap();
        assert!(std::fs::symlink_metadata(&copied[0]).unwrap().is_symlink());
        let renamed = rename_local_path(&s(&root.join("link")), "link2").unwrap();
        assert!(std::fs::symlink_metadata(&renamed).unwrap().is_symlink());
        move_local_paths(&[renamed], &s(&root.join("dest"))).unwrap();
        assert!(std::fs::symlink_metadata(root.join("dest/link2")).unwrap().is_symlink());
        // What it points to stayed where it was.
        assert!(root.join("real/keep.txt").is_file());
        assert!(local_item("/").is_err());
        assert!(local_item(&s(&dirs::home_dir().unwrap())).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn copy_into_copies_and_rejects_self_descendant() {
        let root = tmp();
        std::fs::create_dir_all(root.join("src/nested")).unwrap();
        std::fs::write(root.join("src/a.ts"), "a").unwrap();
        std::fs::create_dir_all(root.join("out")).unwrap();
        let copied = copy_into(&root, &["src/a.ts".into()], "out").unwrap();
        assert_eq!(copied, vec!["out/a.ts"]);
        let copied_again = copy_into(&root, &["src/a.ts".into()], "out").unwrap();
        assert_eq!(copied_again, vec!["out/a-copy.ts"]);

        let err = copy_into(&root, &["src".into()], "src/nested").unwrap_err();
        assert!(err.contains("into itself"), "{err}");
        assert!(copy_into(&root, &["../escape".into()], "out").is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
}
