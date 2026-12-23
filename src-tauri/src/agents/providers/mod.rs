//! Shared utilities for Phase A transcript/DB providers:
//! - path normalization & project-relative filtering
//! - incremental byte-offset tailing with partial-line safety & file_id/truncation reset
//! - secret redaction & summary length capping

pub mod aider;
pub mod amp;
pub mod antigravity;
pub mod claude;
pub mod codex;
pub mod copilot;
pub mod cursor;
pub mod custom;
pub mod dropfolder;
pub mod gemini_cli;
pub mod goose;
pub mod opencode;
pub mod shell;
pub mod t3code;
pub mod vscode_ext;
pub mod zed;

use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use once_cell::sync::Lazy;
use regex::Regex;

use crate::agents::turn::TurnReader;
use crate::agents::types::{
    build_session_from_events, format_ts_ms, make_session_id, AgentEvent, AgentEventKind,
    AgentSession, ACTIVE_WINDOW_SECS,
};
use crate::analysis::db::{AgentCursorRecord, AgentPollWrite, AgentSessionRecord, NewAgentEvent};

/// Sessions untouched for longer than this are excluded from the live view.
pub const SESSION_WINDOW: Duration = Duration::from_secs(12 * 60 * 60);
pub const SESSION_WINDOW_MS: i64 = 12 * 60 * 60 * 1000;
/// Cap initial read on huge brand-new transcripts to avoid unbounded memory use.
pub const MAX_INITIAL_READ_BYTES: u64 = 16 * 1024 * 1024;
/// Maximum stored length for any `summary` field.
pub const MAX_SUMMARY_CHARS: usize = 200;

#[derive(Debug, Default)]
pub struct ProviderPollOutput {
    pub writes: Vec<AgentPollWrite>,
    pub ephemeral_sessions: Vec<AgentSession>,
    pub produced_new_edits: bool,
}

impl ProviderPollOutput {
    pub fn extend(&mut self, other: ProviderPollOutput) {
        self.writes.extend(other.writes);
        self.ephemeral_sessions.extend(other.ephemeral_sessions);
        self.produced_new_edits |= other.produced_new_edits;
    }
}

/// Strip Windows's `\\?\` verbatim prefix (produced by `Path::canonicalize`)
/// so paths match what coding agents write into transcripts.
pub fn strip_verbatim_prefix(path: &Path) -> PathBuf {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{rest}"))
    } else if let Some(rest) = text.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        path.to_path_buf()
    }
}

/// Lexically normalize `.` and `..` without touching the filesystem.
fn normalize_lexical(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                if !out.pop() {
                    out.push(comp.as_os_str());
                }
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// Canonicalize the longest existing prefix of `path` so symlinks (e.g. `/var` -> `/private/var`
/// on macOS) match canonicalized project roots even for not-yet-created or deleted files.
pub fn canonicalize_best_effort(path: &Path) -> PathBuf {
    let clean = strip_verbatim_prefix(path);
    if let Ok(canon) = dunce::canonicalize(&clean) {
        return strip_verbatim_prefix(&canon);
    }
    let normalized = normalize_lexical(&clean);
    let mut tail = Vec::new();
    let mut cursor = normalized.as_path();
    while let Some(parent) = cursor.parent() {
        if let Some(name) = cursor.file_name() {
            tail.push(name.to_os_string());
        }
        if let Ok(canon_parent) = dunce::canonicalize(parent) {
            let mut result = strip_verbatim_prefix(&canon_parent);
            for part in tail.into_iter().rev() {
                result.push(part);
            }
            return result;
        }
        cursor = parent;
    }
    normalized
}

/// `path` relative to the project `root`, or `None` when it lies outside `root` (or equals `root`).
pub fn relative_to_root(root: &Path, path: &str, cwd: Option<&Path>) -> Option<String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return None;
    }
    let candidate = Path::new(trimmed);
    // `has_root`, because an agent in a Unix-like shell on Windows logs `/work/app/...`.
    let absolute = if candidate.has_root() {
        normalize_lexical(&strip_verbatim_prefix(candidate))
    } else {
        normalize_lexical(&strip_verbatim_prefix(cwd?).join(candidate))
    };

    let clean_root = normalize_lexical(&strip_verbatim_prefix(root));
    let rel_buf = match absolute.strip_prefix(&clean_root) {
        Ok(r) => r.to_path_buf(),
        Err(_) => {
            // Fallback: handle macOS /var <-> /private/var or symlinked roots.
            let canon_root = canonicalize_best_effort(&clean_root);
            let canon_abs = canonicalize_best_effort(&absolute);
            canon_abs.strip_prefix(&canon_root).ok()?.to_path_buf()
        }
    };

    let text = rel_buf.to_string_lossy().replace('\\', "/");
    let text = text.trim_start_matches("./");
    (!text.is_empty() && !text.starts_with("..")).then(|| text.to_string())
}

/// Returns true if `path` equals `root` or is inside `root`.
pub fn path_matches_root(root: &Path, path: &Path) -> bool {
    let clean_root = normalize_lexical(&strip_verbatim_prefix(root));
    let clean_path = normalize_lexical(&strip_verbatim_prefix(path));
    if clean_path.starts_with(&clean_root) {
        return true;
    }
    let canon_root = canonicalize_best_effort(&clean_root);
    let canon_path = canonicalize_best_effort(&clean_path);
    canon_path.starts_with(&canon_root)
}

/// Returns true if `a` and `b` overlap (one is equal to or inside the other).
pub fn paths_overlap(a: &Path, b: &Path) -> bool {
    path_matches_root(a, b) || path_matches_root(b, a)
}

/// OS file identity for rotation/replacement detection (`dev:ino` on Unix, the time a file was made on Windows).
pub fn file_identity(meta: &fs::Metadata) -> Option<String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        Some(format!("{}:{}", meta.dev(), meta.ino()))
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        Some(meta.creation_time().to_string())
    }
}

/// Tells a replaced file from one that only grew. Windows can give a replacement the creation
/// time of the file it replaced, so there the open file is asked for its own number.
fn open_file_identity(file: &File, meta: &fs::Metadata) -> Option<String> {
    #[cfg(windows)]
    if let Ok(info) = winapi_util::file::information(file) {
        return Some(format!("{}:{}", info.volume_serial_number(), info.file_index()));
    }
    #[cfg(not(windows))]
    let _ = file;
    file_identity(meta)
}

pub fn file_mtime_ms(meta: &fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|m| m.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn file_idle_duration(meta: &fs::Metadata) -> Duration {
    meta.modified()
        .ok()
        .and_then(|m| SystemTime::now().duration_since(m).ok())
        .unwrap_or(Duration::ZERO)
}

pub fn session_stem(path: &Path) -> String {
    path.file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// Opens a third-party SQLite database strictly read-only with a 500ms busy timeout
/// so Agentcity never locks or mutates a running IDE/agent.
pub fn open_readonly_sqlite(path: &Path) -> Option<rusqlite::Connection> {
    let conn = rusqlite::Connection::open_with_flags(
        path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .ok()?;
    let _ = conn.busy_timeout(Duration::from_millis(500));
    Some(conn)
}

/// Normalizes Unix timestamps in seconds/microseconds/nanoseconds to milliseconds.
pub fn normalize_ts_ms(raw: i64) -> i64 {
    if raw <= 0 {
        0
    } else if raw < 1_000_000_000_000 {
        raw.saturating_mul(1000)
    } else if raw > 1_000_000_000_000_000_000 {
        raw / 1_000_000
    } else if raw > 1_000_000_000_000_000 {
        raw / 1_000
    } else {
        raw
    }
}

/// Expands a leading `~` or `~/` to the user's home directory.
pub fn expand_tilde(raw: &str) -> PathBuf {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("~/") {
        if let Some(home) = dirs::home_dir() {
            return home.join(rest);
        }
    } else if trimmed == "~" {
        if let Some(home) = dirs::home_dir() {
            return home;
        }
    }
    PathBuf::from(trimmed)
}

/// Decodes a `file:///...` URI (including percent-encoded characters) into a `PathBuf`.
pub fn decode_file_uri(uri: &str) -> Option<PathBuf> {
    let trimmed = uri.trim();
    let rest = if let Some(r) = trimmed.strip_prefix("file://localhost") {
        r
    } else if let Some(r) = trimmed.strip_prefix("file://") {
        r
    } else {
        return Some(PathBuf::from(trimmed));
    };

    let bytes = rest.as_bytes();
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
    let decoded = String::from_utf8_lossy(&out).into_owned();
    // `/C:/work` names a drive; `/work` stays as it is.
    #[cfg(windows)]
    let decoded = match decoded.strip_prefix('/') {
        Some(path) if path.as_bytes().get(1) == Some(&b':') => path.to_string(),
        _ => decoded,
    };
    (!decoded.is_empty()).then(|| PathBuf::from(decoded))
}

/// Generic tool-call event mapper shared by multi-tool JSON providers.
pub fn map_generic_tool_call(
    tool_name: &str,
    input: &serde_json::Value,
    ts_ms: i64,
    root: &Path,
    cwd: Option<&Path>,
    session_in_root: bool,
    is_error: bool,
) -> Option<NewAgentEvent> {
    let lower = tool_name.trim().to_ascii_lowercase();
    let fp = input["file_path"]
        .as_str()
        .or_else(|| input["filePath"].as_str())
        .or_else(|| input["target_file"].as_str())
        .or_else(|| input["targetFile"].as_str())
        .or_else(|| input["path"].as_str())
        .or_else(|| input["filename"].as_str())
        .or_else(|| input["file"].as_str());

    match lower.as_str() {
        "read" | "read_file" | "readfile" | "view" | "view_file" | "open_file" => {
            let rel = relative_to_root(root, fp?, cwd)?;
            Some(NewAgentEvent {
                ts_ms,
                kind: if is_error {
                    AgentEventKind::Error
                } else {
                    AgentEventKind::Read
                }
                .as_str()
                .to_string(),
                file_path: Some(rel),
                tool_name: tool_name.to_string(),
                summary: None,
                lines_added: None,
                lines_removed: None,
            })
        }
        "edit"
        | "edit_file"
        | "editfile"
        | "replace"
        | "replace_in_file"
        | "str_replace_editor"
        | "str_replace"
        | "apply_diff"
        | "apply_patch"
        | "patch_file"
        | "insert_content"
        | "multiedit" => {
            let rel = relative_to_root(root, fp?, cwd)?;
            let lines_added = input["new_string"]
                .as_str()
                .or_else(|| input["newString"].as_str())
                .or_else(|| input["new_str"].as_str())
                .or_else(|| input["replacement"].as_str())
                .or_else(|| input["code_edit"].as_str())
                .map(count_lines);
            let lines_removed = input["old_string"]
                .as_str()
                .or_else(|| input["oldString"].as_str())
                .or_else(|| input["old_str"].as_str())
                .map(count_lines);
            Some(NewAgentEvent {
                ts_ms,
                kind: if is_error {
                    AgentEventKind::Error
                } else {
                    AgentEventKind::Edit
                }
                .as_str()
                .to_string(),
                file_path: Some(rel),
                tool_name: tool_name.to_string(),
                summary: None,
                lines_added,
                lines_removed,
            })
        }
        "write" | "write_file" | "write_to_file" | "create" | "create_file" => {
            let rel = relative_to_root(root, fp?, cwd)?;
            let lines_added = input["content"]
                .as_str()
                .or_else(|| input["contents"].as_str())
                .or_else(|| input["file_text"].as_str())
                .map(count_lines);
            Some(NewAgentEvent {
                ts_ms,
                kind: if is_error {
                    AgentEventKind::Error
                } else {
                    AgentEventKind::Create
                }
                .as_str()
                .to_string(),
                file_path: Some(rel),
                tool_name: tool_name.to_string(),
                summary: None,
                lines_added,
                lines_removed: None,
            })
        }
        "delete" | "delete_file" | "delete_path" | "remove_file" => {
            let rel = relative_to_root(root, fp?, cwd)?;
            Some(NewAgentEvent {
                ts_ms,
                kind: if is_error {
                    AgentEventKind::Error
                } else {
                    AgentEventKind::Delete
                }
                .as_str()
                .to_string(),
                file_path: Some(rel),
                tool_name: tool_name.to_string(),
                summary: None,
                lines_added: None,
                lines_removed: None,
            })
        }
        "grep"
        | "ripgrep"
        | "grep_search"
        | "search"
        | "search_files"
        | "codebase_search"
        | "glob"
        | "file_search"
        | "find_path"
        | "list_files"
        | "list_dir" => {
            let file_path = if let Some(raw) = fp {
                if let Some(rel) = relative_to_root(root, raw, cwd) {
                    Some(rel)
                } else if path_matches_root(root, Path::new(raw)) {
                    None
                } else {
                    return None;
                }
            } else if session_in_root {
                None
            } else {
                return None;
            };
            let summary = input["pattern"]
                .as_str()
                .or_else(|| input["query"].as_str())
                .or_else(|| input["regex"].as_str())
                .map(redact_and_cap_summary)
                .filter(|s| !s.is_empty());
            Some(NewAgentEvent {
                ts_ms,
                kind: if is_error {
                    AgentEventKind::Error
                } else {
                    AgentEventKind::Search
                }
                .as_str()
                .to_string(),
                file_path,
                tool_name: tool_name.to_string(),
                summary,
                lines_added: None,
                lines_removed: None,
            })
        }
        "bash"
        | "shell"
        | "terminal"
        | "run_terminal_cmd"
        | "run_command"
        | "execute_command"
        | "exec_command"
        | "developer__shell" => {
            let call = shell::ShellCall {
                tool_name,
                command: input["command"].as_str().or_else(|| input["cmd"].as_str()).unwrap_or_default(),
                purpose: input["description"].as_str(),
                failed: is_error,
            };
            shell::command_event(call, ts_ms, root, cwd, session_in_root)
        }
        "agent" | "task" | "new_task" | "subagent" => {
            if !session_in_root {
                return None;
            }
            let summary = input["description"]
                .as_str()
                .or_else(|| input["prompt"].as_str())
                .or_else(|| input["message"].as_str())
                .map(redact_and_cap_summary)
                .filter(|s| !s.is_empty());
            Some(NewAgentEvent {
                ts_ms,
                kind: AgentEventKind::Subagent.as_str().to_string(),
                file_path: None,
                tool_name: tool_name.to_string(),
                summary,
                lines_added: None,
                lines_removed: None,
            })
        }
        _ => None,
    }
}

/// Result of incrementally reading complete `\n`-terminated lines from a JSONL file.
#[derive(Debug)]
pub struct IncrementalRead {
    /// True when the file shrank or its `file_id` changed, requiring a session reset.
    pub reset: bool,
    /// Complete lines read since the cursor (never includes a trailing unterminated line).
    pub lines: Vec<String>,
    /// New byte offset pointing immediately after the last consumed `\n`.
    pub new_offset: u64,
    pub file_size: u64,
    pub file_id: Option<String>,
    pub mtime_ms: i64,
    /// True when either `reset` occurred or `new_offset` advanced or metadata changed from cursor.
    pub cursor_dirty: bool,
    /// Where the session's turn stood at the cursor; readers that know turns move it on.
    pub turn: TurnReader,
}

/// Incrementally reads newly appended complete lines from `path`.
/// - If `file_size < cursor.byte_offset` or `file_id` changed, resets offset to 0 and sets `reset = true`.
/// - Advances `new_offset` ONLY to the end of the last complete `\n` so half-written lines
///   are left intact for the next poll.
pub fn read_incremental_lines(
    path: &Path,
    existing: Option<&AgentCursorRecord>,
) -> Option<IncrementalRead> {
    let mut file = File::open(path).ok()?;
    let meta = file.metadata().ok()?;
    let file_size = meta.len();
    let file_id = open_file_identity(&file, &meta);
    let mtime_ms = file_mtime_ms(&meta);

    let reset = match existing {
        None => false,
        Some(cursor) => {
            file_size < cursor.byte_offset
                || match (&cursor.file_id, &file_id) {
                    (Some(prev), Some(curr)) => prev != curr,
                    _ => false,
                }
        }
    };

    let turn = TurnReader::from_json(
        existing.filter(|_| !reset).and_then(|cursor| cursor.turn.as_deref()),
    );

    let mut start_offset = if reset {
        0
    } else {
        existing.map(|c| c.byte_offset).unwrap_or(0)
    };

    if !reset && start_offset == file_size {
        return Some(IncrementalRead {
            reset: false,
            lines: Vec::new(),
            new_offset: start_offset,
            file_size,
            file_id,
            mtime_ms,
            cursor_dirty: existing.is_none(),
            turn,
        });
    }

    // For a brand-new huge file, skip ahead to the last MAX_INITIAL_READ_BYTES and sync to a line boundary.
    let mut skipped_head = false;
    if start_offset == 0 && file_size > MAX_INITIAL_READ_BYTES {
        start_offset = file_size - MAX_INITIAL_READ_BYTES;
        skipped_head = true;
    }

    file.seek(SeekFrom::Start(start_offset)).ok()?;
    let to_read = (file_size - start_offset) as usize;
    let mut buf = Vec::with_capacity(to_read);
    file.read_to_end(&mut buf).ok()?;

    let mut slice_start = 0usize;
    if skipped_head {
        match buf.iter().position(|&b| b == b'\n') {
            Some(first_nl) => {
                slice_start = first_nl + 1;
            }
            None => {
                return Some(IncrementalRead {
                    reset,
                    lines: Vec::new(),
                    new_offset: start_offset,
                    file_size,
                    file_id,
                    mtime_ms,
                    cursor_dirty: reset,
                    turn,
                });
            }
        }
    }

    let tail = &buf[slice_start..];
    let Some(last_nl) = tail.iter().rposition(|&b| b == b'\n') else {
        // Half-written line with no trailing '\n' yet: do NOT advance byte_offset.
        return Some(IncrementalRead {
            reset,
            lines: Vec::new(),
            new_offset: start_offset,
            file_size,
            file_id,
            mtime_ms,
            cursor_dirty: reset,
            turn,
        });
    };

    let consumed = &tail[..=last_nl];
    let new_offset = start_offset + (slice_start + last_nl + 1) as u64;
    let text = String::from_utf8_lossy(consumed);
    let lines: Vec<String> = text
        .lines()
        .map(|line| line.trim_end_matches('\r').to_string())
        .filter(|line| !line.trim().is_empty())
        .collect();

    Some(IncrementalRead {
        reset,
        lines,
        new_offset,
        file_size,
        file_id,
        mtime_ms,
        cursor_dirty: true,
        turn,
    })
}

/// Counts non-empty newline-delimited lines for diff stats.
pub fn count_lines(text: &str) -> i64 {
    if text.is_empty() {
        0
    } else {
        text.lines().count() as i64
    }
}

/// Redacts common secret patterns and caps `summary` to 200 Unicode characters.
pub fn redact_and_cap_summary(raw: &str) -> String {
    let collapsed: String = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let s = redact_secrets(&collapsed);

    if s.chars().count() <= MAX_SUMMARY_CHARS {
        s
    } else {
        let mut truncated: String = s.chars().take(MAX_SUMMARY_CHARS - 3).collect();
        truncated.push_str("...");
        truncated
    }
}

/// Replaces keys, tokens and passwords with `[REDACTED]`.
pub fn redact_secrets(text: &str) -> String {
    static ENV_SECRET_RE: Lazy<Regex> = Lazy::new(|| {
        Regex::new(
            r#"(?i)\b([A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH))\s*=\s*(?:"[^"]*"|'[^']*'|[^\s;|&'"]+)"#,
        )
        .expect("valid env secret regex")
    });
    static AUTH_HEADER_RE: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r#"(?i)(Authorization\s*:\s*)(?:(?:Bearer|Basic|Token|ApiKey)\s+)?[^\s'"`,;]+"#)
            .expect("valid auth header regex")
    });
    static FLAG_SECRET_RE: Lazy<Regex> = Lazy::new(|| {
        Regex::new(
            r#"(?i)(--(?:password|passwd|token|api-key|apikey|secret|auth-token))(?:\s*=|\s+)(?:"[^"]*"|'[^']*'|[^\s;|&'"]+)"#,
        )
        .expect("valid flag secret regex")
    });
    // `"api_key": "..."` and `password: ...`. A bare `key:` or `token:` is ordinary error text.
    static FIELD_SECRET_RE: Lazy<Regex> = Lazy::new(|| {
        Regex::new(
            r#"(?i)("token\\?"|\b[\w-]*(?:(?:api|access|private|secret)[_-]?key|[_-]token|secret|password|passwd)\\?"?)(\s*:\s*)(?:\\?"[^"]*"|'[^']*'|[^\s,;}'"]+)"#,
        )
        .expect("valid field secret regex")
    });
    static URL_SECRET_RE: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r"(://)[^/\s:@]*:[^/\s@]+@").expect("valid url credential regex")
    });
    static KNOWN_PREFIX_RE: Lazy<Regex> = Lazy::new(|| {
        Regex::new(
            r"\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]{5,})?)\b",
        )
        .expect("valid known token regex")
    });
    static LONG_HEX_RE: Lazy<Regex> =
        Lazy::new(|| Regex::new(r"\b[0-9a-fA-F]{32,}\b").expect("valid hex regex"));
    static LONG_B64_RE: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r"\b[A-Za-z0-9+/=_-]{40,}\b").expect("valid base64 regex")
    });

    let s = ENV_SECRET_RE.replace_all(text, "$1=[REDACTED]");
    let s = AUTH_HEADER_RE.replace_all(&s, "$1[REDACTED]");
    let s = FLAG_SECRET_RE.replace_all(&s, "$1 [REDACTED]");
    let s = FIELD_SECRET_RE.replace_all(&s, "$1$2[REDACTED]");
    let s = URL_SECRET_RE.replace_all(&s, "$1[REDACTED]@");
    let s = KNOWN_PREFIX_RE.replace_all(&s, "[REDACTED]");
    let s = LONG_HEX_RE.replace_all(&s, "[REDACTED]");
    let s = LONG_B64_RE.replace_all(&s, |caps: &regex::Captures<'_>| {
        let token = &caps[0];
        // Avoid redacting long filesystem paths or plain prose identifiers:
        // base64/high-entropy tokens mix digits with letters or contain '+' / '='.
        let has_digit = token.bytes().any(|b| b.is_ascii_digit());
        let has_upper = token.bytes().any(|b| b.is_ascii_uppercase());
        let has_lower = token.bytes().any(|b| b.is_ascii_lowercase());
        let has_b64_punct = token.contains('+') || token.contains('=');
        // `NAME=/some/folder` is a path as well.
        let value = token.split_once('=').map_or(token, |(_, value)| value);
        let looks_like_path = value.matches('/').count() >= 2 && !value.contains('=');
        if !looks_like_path && ((has_digit && (has_upper || has_lower)) || has_b64_punct) {
            "[REDACTED]".to_string()
        } else {
            token.to_string()
        }
    });
    s.into_owned()
}

/// Helper to build a `ProviderPollOutput` entry for a single file-backed session.
#[allow(clippy::too_many_arguments)]
pub fn push_file_session_poll(
    out: &mut ProviderPollOutput,
    project_id: Option<&str>,
    agent_id: &str,
    external_id: &str,
    parent_external_id: Option<&str>,
    source_path: &Path,
    read: &IncrementalRead,
    events: Vec<NewAgentEvent>,
    now_ms: i64,
) {
    let session_id = make_session_id(project_id, agent_id, external_id);
    let parent_session_id =
        parent_external_id.map(|p| make_session_id(project_id, agent_id, p));

    if events
        .iter()
        .any(|e| AgentEventKind::from_str_lossy(&e.kind).is_file_edit())
    {
        out.produced_new_edits = true;
    }

    if let Some(pid) = project_id {
        if !read.cursor_dirty && events.is_empty() && !read.reset {
            return;
        }
        let cursor = AgentCursorRecord {
            project_id: pid.to_string(),
            source_path: source_path.to_string_lossy().into_owned(),
            agent_id: agent_id.to_string(),
            byte_offset: read.new_offset,
            last_rowid: 0,
            file_size: read.file_size,
            file_id: read.file_id.clone(),
            mtime_ms: read.mtime_ms,
            turn: read.turn.to_json(),
        };

        let mut reset_session_ids = Vec::new();
        if read.reset {
            reset_session_ids.push(session_id.clone());
        }

        let mut sessions = Vec::new();
        let mut new_events = Vec::new();

        if !events.is_empty() {
            let started_at_ms = events
                .iter()
                .map(|e| e.ts_ms)
                .filter(|&ts| ts > 0)
                .min()
                .unwrap_or(read.mtime_ms);
            let last_event_at_ms = events
                .iter()
                .map(|e| e.ts_ms)
                .max()
                .unwrap_or(read.mtime_ms)
                .max(read.mtime_ms);
            let idle_secs = ((now_ms - last_event_at_ms).max(0) / 1000) as u64;
            let status = if idle_secs <= ACTIVE_WINDOW_SECS {
                "active"
            } else {
                "idle"
            };
            sessions.push(AgentSessionRecord {
                id: session_id.clone(),
                project_id: pid.to_string(),
                agent_id: agent_id.to_string(),
                external_id: external_id.to_string(),
                parent_session_id,
                source_path: Some(source_path.to_string_lossy().into_owned()),
                started_at_ms,
                last_event_at_ms,
                status: status.to_string(),
            });
            new_events.push((session_id, events));
        }

        out.writes.push(AgentPollWrite {
            reset_session_ids,
            sessions,
            new_events,
            cursor: Some(cursor),
        });
    } else if !events.is_empty() {
        let last_event_at_ms = events
            .iter()
            .map(|e| e.ts_ms)
            .max()
            .unwrap_or(read.mtime_ms)
            .max(read.mtime_ms);
        let mapped: Vec<AgentEvent> = events
            .into_iter()
            .enumerate()
            .map(|(idx, e)| AgentEvent {
                seq: (idx + 1) as i64,
                ts_ms: e.ts_ms,
                at: format_ts_ms(e.ts_ms),
                kind: AgentEventKind::from_str_lossy(&e.kind),
                file_path: e.file_path,
                tool_name: e.tool_name,
                summary: e.summary,
                lines_added: e.lines_added,
                lines_removed: e.lines_removed,
            })
            .collect();
        let session = build_session_from_events(
            agent_id.to_string(),
            session_id,
            parent_session_id,
            last_event_at_ms,
            now_ms,
            mapped,
        );
        out.ephemeral_sessions.push(session.with_turn(read.turn.0.clone(), now_ms));
    }
}
