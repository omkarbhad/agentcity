//! File editing for local projects: write, create, delete (to the OS Trash) and
//! rename, always confined to the project's folder. Also the list of single
//! files the user opened with CodeCity from the OS.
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

/// A text file, refused when it is not a regular file or is over `MAX_READ_BYTES`.
pub fn read_text(path: &Path) -> Result<String, String> {
    let meta = std::fs::metadata(path).map_err(|error| format!("Failed to read {}: {error}", path.display()))?;
    if !meta.is_file() {
        return Err(format!("Not a file: {}", path.display()));
    }
    if meta.len() > MAX_READ_BYTES {
        return Err(format!(
            "File is too large to open ({:.1} MB; the limit is 10 MB).",
            meta.len() as f64 / (1024.0 * 1024.0)
        ));
    }
    std::fs::read_to_string(path).map_err(|error| format!("Failed to read {}: {error}", path.display()))
}

/// Files the user opened with CodeCity from the OS: Finder "Open With" or a file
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

/// Find the natural workspace root for an opened file: the nearest enclosing
/// `.git` directory (stopping before the user's home or filesystem root), or
/// the file's own parent folder when it isn't in a git repo — NEVER `$HOME`,
/// filesystem root `/`, or shared OS directories (`Desktop`, `Downloads`, `Documents`, etc.).
fn opened_file_root(canonical_file: &Path) -> Option<PathBuf> {
    let parent = canonical_file.parent()?;
    parent.parent()?;
    let home = dirs::home_dir().and_then(|h| h.canonicalize().ok());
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
        absolute_path: canonical.to_string_lossy().into_owned(),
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
    let canonical = joined
        .canonicalize()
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
    name.eq_ignore_ascii_case(".git") || codecity_core::discovery::should_skip_dir(name)
}

fn path_is_inside_allowed_root(canonical: &Path, roots: &HashSet<PathBuf>) -> bool {
    roots.iter().any(|root| canonical.starts_with(root))
}

impl OpenedFiles {
    /// Record a file the OS handed us. Returns false for anything that isn't a file.
    pub fn add(&self, path: &Path) -> bool {
        let Ok(path) = path.canonicalize() else { return false };
        if !path.is_file() {
            return false;
        }
        let root = opened_file_root(&path);
        let Ok(mut opened) = self.0.lock() else { return false };
        opened.pending.push(path.to_string_lossy().into_owned());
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
        let canonical = Path::new(path)
            .canonicalize()
            .map_err(|error| format!("Failed to open {path}: {error}"))?;
        if !self.is_allowed(&canonical) {
            return Err(format!("This file was not opened with CodeCity: {path}"));
        }
        read_text(&canonical)
    }

    /// Build the directory tree around an opened file for the Explorer sidebar.
    /// Zero files are skipped: gitignored files are included, and heavy build/vendor
    /// directories are emitted as `lazy: true` so they can be expanded on click.
    pub fn tree(&self, path: &str) -> Result<OpenedFileTree, String> {
        let canonical = Path::new(path)
            .canonicalize()
            .map_err(|error| format!("Failed to open {path}: {error}"))?;
        if !self.is_allowed(&canonical) {
            return Err(format!("This file was not opened with CodeCity: {path}"));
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
            root: root.to_string_lossy().into_owned(),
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
    folder
        .canonicalize()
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
            dir = dir
                .canonicalize()
                .map_err(|error| format!("Cannot resolve {relative}: {error}"))?;
        } else {
            exists = false;
        }
        inside(&dir)?;
    }

    let full = dir.join(last);
    inside(&full)?;
    if exists && std::fs::symlink_metadata(&full).is_ok() {
        let target = full
            .canonicalize()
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

pub fn rename(root: &Path, from_path: &str, to_path: &str) -> Result<(), String> {
    let from = resolve_in_root(root, from_path)?;
    let to = resolve_in_root(root, to_path)?;
    if std::fs::symlink_metadata(&from).is_err() {
        return Err(format!("File not found: {from_path}"));
    }
    if std::fs::symlink_metadata(&to).is_ok() {
        // A case-only rename on a case-insensitive disk sees the file itself.
        let same = from.canonicalize().ok() == to.canonicalize().ok();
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

/// Whether this OS supports setting CodeCity as the default app for Markdown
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
    extern "C" {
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
    extern "C" {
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
        Err("Setting the default Markdown app from inside CodeCity is currently supported on macOS.".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempDir(PathBuf);
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn temp_root() -> (TempDir, PathBuf) {
        let base = std::env::temp_dir().join(format!("codecity-files-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(base.join("project/src")).unwrap();
        std::fs::create_dir_all(base.join("project/.git")).unwrap();
        std::fs::create_dir_all(base.join("outside")).unwrap();
        std::fs::write(base.join("project/src/a.ts"), "a").unwrap();
        std::fs::write(base.join("outside/secret"), "s").unwrap();
        let root = base.join("project").canonicalize().unwrap();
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
