//! Custom declarative agent profile parsers (Tier 1 extensibility):
//! - `jsonl`: path/glob + JSON pointers (`tsPath`, `sessionIdPath`, `cwdPath`, `toolNamePath`, `filePathPtr`, `kindMap`)
//! - `regex`: path/glob + regex with named captures (`(?P<ts>...)`, `(?P<action>...)`, `(?P<path>...)`, `(?P<session>...)`)
//! - `sqlite`: `.db` path + user `SELECT` query with all 4 security guardrails:
//!     1. `SQLITE_OPEN_READ_ONLY`
//!     2. `rusqlite` authorizer allowing ONLY `Select`, `Read`, `Function`
//!     3. Row cap stopping at 1,000 rows (200 in `test_profile`)
//!     4. `progress_handler` aborting after ~2 seconds

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use globset::Glob;
use regex::Regex;
use rusqlite::hooks::{AuthAction, AuthContext, Authorization};
use rusqlite::{Connection, OpenFlags};
use serde_json::Value;

use crate::agents::providers::{
    expand_tilde, file_identity, file_idle_duration, file_mtime_ms, normalize_ts_ms,
    path_matches_root, push_file_session_poll, read_incremental_lines, redact_and_cap_summary,
    relative_to_root, session_stem, ProviderPollOutput, SESSION_WINDOW,
};
use crate::agents::types::{
    build_session_from_events, format_ts_ms, make_session_id, parse_ts_ms, AgentEvent,
    AgentEventKind, AgentProfile, AgentSourceKind, TestProfileResult, ACTIVE_WINDOW_SECS,
};
use crate::analysis::db::{AgentCursorRecord, AgentPollWrite, AgentSessionRecord, NewAgentEvent};

pub const SQLITE_MAX_ROWS: usize = 1_000;
pub const TEST_MAX_ITEMS: usize = 200;
pub const SQLITE_TIMEOUT: Duration = Duration::from_secs(2);
const PROGRESS_STEP_INSTRUCTIONS: i32 = 5_000;

/// Resolves a literal file path OR a glob pattern (e.g. `~/.my-agent/logs/*.jsonl`) to matching files.
pub fn resolve_profile_paths(raw_pattern: &str) -> Vec<PathBuf> {
    let expanded = expand_tilde(raw_pattern);
    let pattern_str = expanded.to_string_lossy().into_owned();
    if pattern_str.is_empty() {
        return Vec::new();
    }

    let has_glob = pattern_str.contains('*')
        || pattern_str.contains('?')
        || pattern_str.contains('[')
        || pattern_str.contains('{');
    if !has_glob {
        return if expanded.is_file() {
            vec![expanded]
        } else {
            Vec::new()
        };
    }

    let Ok(glob) = Glob::new(&pattern_str) else {
        return Vec::new();
    };
    let matcher = glob.compile_matcher();

    // Walk starting from the longest non-glob ancestor directory.
    let mut base = PathBuf::new();
    for comp in expanded.components() {
        let s = comp.as_os_str().to_string_lossy();
        if s.contains('*') || s.contains('?') || s.contains('[') || s.contains('{') {
            break;
        }
        base.push(comp);
    }
    if !base.is_dir() {
        return Vec::new();
    }

    let mut matched = Vec::new();
    let mut stack = vec![(base, 0usize)];
    while let Some((dir, depth)) = stack.pop() {
        if depth > 6 {
            continue;
        }
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let p = entry.path();
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            if meta.is_dir() {
                stack.push((p, depth + 1));
            } else if meta.is_file() && matcher.is_match(&p) {
                matched.push(p);
                if matched.len() >= 256 {
                    return matched;
                }
            }
        }
    }
    matched.sort();
    matched
}

/// Returns the static parent directory of a custom profile's configured path for watcher registration.
pub fn watch_root_for_profile(profile: &AgentProfile) -> Option<PathBuf> {
    if !matches!(
        profile.source_kind,
        AgentSourceKind::Jsonl | AgentSourceKind::Regex | AgentSourceKind::Sqlite
    ) {
        return None;
    }
    let raw = profile.config["path"]
        .as_str()
        .or_else(|| profile.config["glob"].as_str())?
        .trim();
    if raw.is_empty() {
        return None;
    }
    let expanded = expand_tilde(raw);
    let mut base = PathBuf::new();
    for comp in expanded.components() {
        let s = comp.as_os_str().to_string_lossy();
        if s.contains('*') || s.contains('?') || s.contains('[') || s.contains('{') {
            break;
        }
        base.push(comp);
    }
    if base.is_dir() {
        Some(base)
    } else {
        base.parent()
            .filter(|p| p.is_dir())
            .map(Path::to_path_buf)
    }
}

fn normalize_pointer(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed.starts_with('/') {
        trimmed.to_string()
    } else if trimmed.contains('/') {
        format!("/{trimmed}")
    } else {
        // Support dot-separated convenience notation like `tool.input.file_path`
        format!("/{}", trimmed.replace('.', "/"))
    }
}

fn lookup_pointer<'a>(val: &'a Value, ptr: Option<&str>) -> Option<&'a Value> {
    let raw = ptr?.trim();
    if raw.is_empty() {
        return None;
    }
    let normalized = normalize_pointer(raw);
    val.pointer(&normalized)
}

fn value_as_string(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => {
            let t = s.trim();
            (!t.is_empty()).then(|| t.to_string())
        }
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

fn value_as_ts_ms(v: &Value) -> Option<i64> {
    match v {
        Value::Number(n) => n.as_i64().map(normalize_ts_ms),
        Value::String(s) => parse_ts_ms(s),
        _ => None,
    }
}

fn map_kind_with_config(raw: &str, kind_map: Option<&serde_json::Map<String, Value>>) -> AgentEventKind {
    if let Some(map) = kind_map {
        if let Some(mapped) = map.get(raw).and_then(|v| v.as_str()) {
            return AgentEventKind::from_str_lossy(mapped);
        }
        let lower = raw.trim().to_ascii_lowercase();
        for (k, v) in map {
            if k.eq_ignore_ascii_case(&lower) {
                if let Some(mapped) = v.as_str() {
                    return AgentEventKind::from_str_lossy(mapped);
                }
            }
        }
    }
    AgentEventKind::from_str_lossy(raw)
}

/// Parses one JSONL line according to a custom `jsonl` profile configuration.
fn parse_custom_jsonl_line(
    line: &str,
    config: &Value,
    root: &Path,
    default_session: &str,
    fallback_ts_ms: i64,
) -> Option<(String, NewAgentEvent)> {
    let record = serde_json::from_str::<Value>(line).ok()?;

    let ts_ptr = config["tsPath"].as_str();
    let sid_ptr = config["sessionIdPath"].as_str();
    let cwd_ptr = config["cwdPath"].as_str();
    let tool_ptr = config["toolNamePath"].as_str();
    let file_ptr = config["filePathPtr"].as_str();
    let summary_ptr = config["summaryPath"].as_str();
    let kind_ptr = config["kindPath"].as_str();
    let kind_map = config["kindMap"].as_object();

    let ts_ms = lookup_pointer(&record, ts_ptr)
        .and_then(value_as_ts_ms)
        .unwrap_or(fallback_ts_ms);

    let session_id = lookup_pointer(&record, sid_ptr)
        .and_then(value_as_string)
        .unwrap_or_else(|| default_session.to_string());

    let cwd_path = lookup_pointer(&record, cwd_ptr)
        .and_then(value_as_string)
        .map(PathBuf::from);

    let raw_file = lookup_pointer(&record, file_ptr).and_then(value_as_string);
    let raw_tool = lookup_pointer(&record, tool_ptr).and_then(value_as_string);
    let raw_kind = lookup_pointer(&record, kind_ptr).and_then(value_as_string);

    // Require at least a file path or a tool name to match.
    if raw_file.is_none() && raw_tool.is_none() {
        return None;
    }

    let file_path = if let Some(ref fp) = raw_file {
        // If a file path was extracted, it MUST lie inside `root`.
        Some(relative_to_root(root, fp, cwd_path.as_deref())?)
    } else {
        // No file path: only accept if cwd is inside `root` (or no cwd filter needed).
        if let Some(ref cwd) = cwd_path {
            if !path_matches_root(root, cwd) {
                return None;
            }
        }
        None
    };

    let tool_name = raw_tool.clone().unwrap_or_else(|| "custom".to_string());
    let kind_source = raw_kind.as_deref().unwrap_or(tool_name.as_str());
    let kind = map_kind_with_config(kind_source, kind_map);

    let summary = lookup_pointer(&record, summary_ptr)
        .and_then(value_as_string)
        .map(|s| redact_and_cap_summary(&s))
        .filter(|s| !s.is_empty());

    Some((
        session_id,
        NewAgentEvent {
            ts_ms,
            kind: kind.as_str().to_string(),
            file_path,
            tool_name,
            summary,
            lines_added: None,
            lines_removed: None,
        },
    ))
}

/// Parses one text line according to a custom `regex` profile configuration.
fn parse_custom_regex_line(
    line: &str,
    re: &Regex,
    config: &Value,
    root: &Path,
    default_session: &str,
    fallback_ts_ms: i64,
) -> Option<(String, NewAgentEvent)> {
    let caps = re.captures(line)?;
    let kind_map = config["kindMap"].as_object();

    let ts_ms = caps
        .name("ts")
        .and_then(|m| parse_ts_ms(m.as_str()))
        .unwrap_or(fallback_ts_ms);

    let session_id = caps
        .name("session")
        .map(|m| m.as_str().trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| default_session.to_string());

    let cwd_path = caps
        .name("cwd")
        .map(|m| PathBuf::from(m.as_str().trim()));

    let raw_action = caps
        .name("action")
        .or_else(|| caps.name("kind"))
        .or_else(|| caps.name("tool"))
        .map(|m| m.as_str().trim())
        .filter(|s| !s.is_empty())
        .unwrap_or("read");

    let raw_path = caps
        .name("path")
        .or_else(|| caps.name("file"))
        .map(|m| m.as_str().trim())
        .filter(|s| !s.is_empty());

    let file_path = if let Some(fp) = raw_path {
        let effective_cwd = cwd_path.as_deref().or(Some(root));
        Some(relative_to_root(root, fp, effective_cwd)?)
    } else {
        None
    };

    let summary = caps
        .name("summary")
        .map(|m| redact_and_cap_summary(m.as_str()))
        .filter(|s| !s.is_empty());

    let kind = map_kind_with_config(raw_action, kind_map);

    Some((
        session_id,
        NewAgentEvent {
            ts_ms,
            kind: kind.as_str().to_string(),
            file_path,
            tool_name: raw_action.to_string(),
            summary,
            lines_added: None,
            lines_removed: None,
        },
    ))
}

/// Executes a custom read-only SQLite query enforcing ALL 4 §8 security guardrails:
/// 1. `SQLITE_OPEN_READ_ONLY`
/// 2. `rusqlite` authorizer permitting ONLY `Select`, `Read`, `Function`
/// 3. `progress_handler` aborting after `timeout` (default 2 seconds)
/// 4. Row cap stopping at `max_rows` (1,000 in polling, 200 in `test_profile`)
pub fn run_guarded_sqlite_query(
    db_path: &Path,
    query: &str,
    root: &Path,
    default_session: &str,
    max_rows: usize,
    timeout: Duration,
) -> Result<(Vec<(String, NewAgentEvent)>, usize), String> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Err("SQL query cannot be empty".to_string());
    }
    if !db_path.is_file() {
        return Err(format!("SQLite database not found: {}", db_path.display()));
    }

    // Guardrail 1: strictly read-only open + short busy timeout
    let mut conn = Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|e| format!("Failed to open SQLite database read-only: {e}"))?;
    let _ = conn.busy_timeout(Duration::from_millis(500));

    // Guardrail 2: rusqlite authorizer permitting ONLY Select, Read, and Function
    conn.authorizer(Some(|ctx: AuthContext<'_>| match ctx.action {
        AuthAction::Select | AuthAction::Read { .. } | AuthAction::Function { .. } => {
            Authorization::Allow
        }
        _ => Authorization::Deny,
    }))
    .map_err(|e| format!("Could not make the SQLite database read-only: {e}"))?;

    // Guardrail 3: progress_handler aborting runaway queries (e.g. recursive CTEs)
    let started = Instant::now();
    conn.progress_handler(
        PROGRESS_STEP_INSTRUCTIONS,
        Some(move || started.elapsed() >= timeout),
    )
    .map_err(|e| format!("Could not limit the SQLite query: {e}"))?;

    let mut stmt = conn
        .prepare(trimmed)
        .map_err(|e| format!("Query rejected by read-only SQLite guardrail: {e}"))?;

    // Map column names (case-insensitive) to indices
    let col_names: Vec<String> = stmt
        .column_names()
        .map(|s| s.to_ascii_lowercase())
        .collect();
    let find_col = |candidates: &[&str]| -> Option<usize> {
        candidates
            .iter()
            .find_map(|cand| col_names.iter().position(|c| c == cand))
    };

    let col_ts = find_col(&["ts_ms", "ts", "timestamp", "created_at"]);
    let col_sid = find_col(&["session_id", "session"]);
    let col_kind = find_col(&["kind", "action"]);
    let col_path = find_col(&["file_path", "path", "filepath"]);
    let col_tool = find_col(&["tool_name", "tool"]);
    let col_summary = find_col(&["summary", "command", "detail"]);
    let col_cwd = find_col(&["cwd", "working_dir", "workdir"]);
    let col_added = find_col(&["lines_added"]);
    let col_removed = find_col(&["lines_removed"]);

    let fallback_ts = fs::metadata(db_path)
        .ok()
        .map(|m| file_mtime_ms(&m))
        .unwrap_or_else(|| chrono::Utc::now().timestamp_millis());

    let mut rows = stmt
        .query([])
        .map_err(|e| format!("Query execution failed: {e}"))?;

    let mut matched = Vec::new();
    let mut skipped = 0usize;
    let mut seen_rows = 0usize;

    // Guardrail 4: stop iterating at `max_rows` (1,000 in production, 200 in dry-run test)
    while seen_rows < max_rows {
        let next_row = rows.next().map_err(|e| {
            if matches!(
                e,
                rusqlite::Error::SqliteFailure(
                    rusqlite::ffi::Error {
                        code: rusqlite::ErrorCode::OperationInterrupted,
                        ..
                    },
                    _
                )
            ) {
                "Query aborted: exceeded 2-second execution timeout".to_string()
            } else {
                format!("Query error while reading rows: {e}")
            }
        })?;
        let Some(row) = next_row else {
            break;
        };
        seen_rows += 1;

        let get_str = |idx: Option<usize>| -> Option<String> {
            let i = idx?;
            match row.get_ref(i).ok()? {
                rusqlite::types::ValueRef::Text(b) => {
                    let s = String::from_utf8_lossy(b).trim().to_string();
                    (!s.is_empty()).then_some(s)
                }
                rusqlite::types::ValueRef::Integer(n) => Some(n.to_string()),
                rusqlite::types::ValueRef::Real(f) => Some(f.to_string()),
                _ => None,
            }
        };
        let get_i64 = |idx: Option<usize>| -> Option<i64> {
            let i = idx?;
            match row.get_ref(i).ok()? {
                rusqlite::types::ValueRef::Integer(n) => Some(n),
                rusqlite::types::ValueRef::Real(f) => Some(f as i64),
                rusqlite::types::ValueRef::Text(b) => {
                    String::from_utf8_lossy(b).trim().parse::<i64>().ok()
                }
                _ => None,
            }
        };

        let ts_ms = col_ts
            .and_then(|i| match row.get_ref(i).ok()? {
                rusqlite::types::ValueRef::Integer(n) => Some(normalize_ts_ms(n)),
                rusqlite::types::ValueRef::Real(f) => Some(normalize_ts_ms(f as i64)),
                rusqlite::types::ValueRef::Text(b) => parse_ts_ms(&String::from_utf8_lossy(b)),
                _ => None,
            })
            .unwrap_or(fallback_ts);

        let sid = get_str(col_sid).unwrap_or_else(|| default_session.to_string());
        let cwd = get_str(col_cwd).map(PathBuf::from);
        let raw_fp = get_str(col_path);
        let raw_kind = get_str(col_kind);
        let raw_tool = get_str(col_tool);

        let file_path = if let Some(ref fp) = raw_fp {
            match relative_to_root(root, fp, cwd.as_deref().or(Some(root))) {
                Some(rel) => Some(rel),
                None => {
                    skipped += 1;
                    continue;
                }
            }
        } else {
            if let Some(ref c) = cwd {
                if !path_matches_root(root, c) {
                    skipped += 1;
                    continue;
                }
            }
            None
        };

        let tool_name = raw_tool.unwrap_or_else(|| "sqlite".to_string());
        let kind = AgentEventKind::from_str_lossy(raw_kind.as_deref().unwrap_or(&tool_name));
        let summary = get_str(col_summary)
            .map(|s| redact_and_cap_summary(&s))
            .filter(|s| !s.is_empty());

        matched.push((
            sid,
            NewAgentEvent {
                ts_ms,
                kind: kind.as_str().to_string(),
                file_path,
                tool_name,
                summary,
                lines_added: get_i64(col_added),
                lines_removed: get_i64(col_removed),
            },
        ));
    }

    Ok((matched, skipped))
}

/// Polls one enabled custom declarative profile (`jsonl`, `regex`, or `sqlite`).
pub fn poll_custom_profile(
    profile: &AgentProfile,
    project_id: Option<&str>,
    root: &Path,
    cursors: &HashMap<String, AgentCursorRecord>,
    now_ms: i64,
    enforce_window: bool,
) -> ProviderPollOutput {
    let mut output = ProviderPollOutput::default();
    if !profile.enabled {
        return output;
    }

    let raw_path = profile.config["path"]
        .as_str()
        .or_else(|| profile.config["glob"].as_str())
        .unwrap_or_default()
        .trim();
    if raw_path.is_empty() {
        return output;
    }

    match profile.source_kind {
        AgentSourceKind::Jsonl => {
            for path in resolve_profile_paths(raw_path) {
                let Ok(meta) = fs::metadata(&path) else {
                    continue;
                };
                if enforce_window && file_idle_duration(&meta) > SESSION_WINDOW {
                    continue;
                }
                let key = path.to_string_lossy().into_owned();
                let Some(read) = read_incremental_lines(&path, cursors.get(&key)) else {
                    continue;
                };
                if !read.reset && read.lines.is_empty() && !read.cursor_dirty {
                    continue;
                }
                let default_sid = session_stem(&path);
                let mut by_session: HashMap<String, Vec<NewAgentEvent>> = HashMap::new();
                for line in &read.lines {
                    if let Some((sid, ev)) = parse_custom_jsonl_line(
                        line,
                        &profile.config,
                        root,
                        &default_sid,
                        read.mtime_ms,
                    ) {
                        by_session.entry(sid).or_default().push(ev);
                    }
                }
                if by_session.is_empty() {
                    if read.reset || read.cursor_dirty {
                        push_file_session_poll(
                            &mut output,
                            project_id,
                            &profile.id,
                            &default_sid,
                            None,
                            &path,
                            &read,
                            Vec::new(),
                            now_ms,
                        );
                    }
                    continue;
                }
                for (sid, events) in by_session {
                    push_file_session_poll(
                        &mut output,
                        project_id,
                        &profile.id,
                        &sid,
                        None,
                        &path,
                        &read,
                        events,
                        now_ms,
                    );
                }
            }
        }
        AgentSourceKind::Regex => {
            let Some(pattern) = profile.config["pattern"].as_str() else {
                return output;
            };
            let Ok(re) = Regex::new(pattern) else {
                return output;
            };
            for path in resolve_profile_paths(raw_path) {
                let Ok(meta) = fs::metadata(&path) else {
                    continue;
                };
                if enforce_window && file_idle_duration(&meta) > SESSION_WINDOW {
                    continue;
                }
                let key = path.to_string_lossy().into_owned();
                let Some(read) = read_incremental_lines(&path, cursors.get(&key)) else {
                    continue;
                };
                if !read.reset && read.lines.is_empty() && !read.cursor_dirty {
                    continue;
                }
                let default_sid = session_stem(&path);
                let mut by_session: HashMap<String, Vec<NewAgentEvent>> = HashMap::new();
                for line in &read.lines {
                    if let Some((sid, ev)) = parse_custom_regex_line(
                        line,
                        &re,
                        &profile.config,
                        root,
                        &default_sid,
                        read.mtime_ms,
                    ) {
                        by_session.entry(sid).or_default().push(ev);
                    }
                }
                if by_session.is_empty() {
                    if read.reset || read.cursor_dirty {
                        push_file_session_poll(
                            &mut output,
                            project_id,
                            &profile.id,
                            &default_sid,
                            None,
                            &path,
                            &read,
                            Vec::new(),
                            now_ms,
                        );
                    }
                    continue;
                }
                for (sid, events) in by_session {
                    push_file_session_poll(
                        &mut output,
                        project_id,
                        &profile.id,
                        &sid,
                        None,
                        &path,
                        &read,
                        events,
                        now_ms,
                    );
                }
            }
        }
        AgentSourceKind::Sqlite => {
            let Some(query) = profile.config["query"].as_str() else {
                return output;
            };
            let db_path = expand_tilde(raw_path);
            let Ok(meta) = fs::metadata(&db_path) else {
                return output;
            };
            if !meta.is_file() {
                return output;
            }
            let file_size = meta.len();
            let file_id = file_identity(&meta);
            let mtime_ms = file_mtime_ms(&meta);
            let source_key = db_path.to_string_lossy().into_owned();
            let existing = cursors.get(&source_key);

            if let Some(c) = existing {
                if c.file_size == file_size && c.mtime_ms == mtime_ms && c.file_id == file_id {
                    return output;
                }
            }

            let default_sid = session_stem(&db_path);
            let Ok((rows, _skipped)) = run_guarded_sqlite_query(
                &db_path,
                query,
                root,
                &default_sid,
                SQLITE_MAX_ROWS,
                SQLITE_TIMEOUT,
            ) else {
                return output;
            };

            let mut by_session: HashMap<String, Vec<NewAgentEvent>> = HashMap::new();
            for (sid, ev) in rows {
                by_session.entry(sid).or_default().push(ev);
            }

            if let Some(pid) = project_id {
                let mut reset_session_ids = Vec::new();
                let mut session_records = Vec::new();
                let mut new_events = Vec::new();

                for (ext_id, events) in by_session {
                    if events.is_empty() {
                        continue;
                    }
                    if events
                        .iter()
                        .any(|e| AgentEventKind::from_str_lossy(&e.kind).is_file_edit())
                    {
                        output.produced_new_edits = true;
                    }
                    let composite_id = make_session_id(Some(pid), &profile.id, &ext_id);
                    if existing.is_some() {
                        reset_session_ids.push(composite_id.clone());
                    }
                    let started = events
                        .iter()
                        .map(|e| e.ts_ms)
                        .filter(|&t| t > 0)
                        .min()
                        .unwrap_or(mtime_ms);
                    let last_ts = events.iter().map(|e| e.ts_ms).max().unwrap_or(mtime_ms);
                    let idle_secs = ((now_ms - last_ts).max(0) / 1000) as u64;
                    session_records.push(AgentSessionRecord {
                        id: composite_id.clone(),
                        project_id: pid.to_string(),
                        agent_id: profile.id.clone(),
                        external_id: ext_id,
                        parent_session_id: None,
                        source_path: Some(source_key.clone()),
                        started_at_ms: started,
                        last_event_at_ms: last_ts,
                        status: if idle_secs <= ACTIVE_WINDOW_SECS {
                            "active"
                        } else {
                            "idle"
                        }
                        .to_string(),
                    });
                    new_events.push((composite_id, events));
                }

                output.writes.push(AgentPollWrite {
                    reset_session_ids,
                    sessions: session_records,
                    new_events,
                    cursor: Some(AgentCursorRecord {
                        project_id: pid.to_string(),
                        source_path: source_key,
                        agent_id: profile.id.clone(),
                        byte_offset: file_size,
                        last_rowid: 0,
                        file_size,
                        file_id,
                        mtime_ms,
                        turn: None,
                    }),
                });
            } else {
                for (ext_id, events) in by_session {
                    if events.is_empty() {
                        continue;
                    }
                    let last_ts = events.iter().map(|e| e.ts_ms).max().unwrap_or(mtime_ms);
                    let mapped: Vec<AgentEvent> = events
                        .into_iter()
                        .enumerate()
                        .map(|(i, e)| AgentEvent {
                            seq: (i + 1) as i64,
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
                    output.ephemeral_sessions.push(build_session_from_events(
                        profile.id.clone(),
                        make_session_id(None, &profile.id, &ext_id),
                        None,
                        last_ts,
                        now_ms,
                        mapped,
                    ));
                }
            }
        }
        _ => {}
    }

    output
}

/// Dry-runs a custom profile against up to 200 lines/rows of `sample_path` without writing to DB.
pub fn test_profile(
    profile: &AgentProfile,
    sample_path: &Path,
    root: &Path,
) -> TestProfileResult {
    let effective_path = if sample_path.as_os_str().is_empty() {
        let cfg_path = profile.config["path"]
            .as_str()
            .or_else(|| profile.config["glob"].as_str())
            .unwrap_or_default();
        resolve_profile_paths(cfg_path)
            .into_iter()
            .next()
            .unwrap_or_else(|| expand_tilde(cfg_path))
    } else {
        expand_tilde(&sample_path.to_string_lossy())
    };

    if !effective_path.is_file() {
        return TestProfileResult {
            matched_events: Vec::new(),
            skipped_lines: 0,
            error: Some(format!("Sample file not found: {}", effective_path.display())),
        };
    }

    let fallback_ts = fs::metadata(&effective_path)
        .ok()
        .map(|m| file_mtime_ms(&m))
        .unwrap_or_else(|| chrono::Utc::now().timestamp_millis());
    let default_sid = session_stem(&effective_path);

    match profile.source_kind {
        AgentSourceKind::Jsonl => {
            let raw = match fs::read_to_string(&effective_path) {
                Ok(s) => s,
                Err(e) => {
                    return TestProfileResult {
                        matched_events: Vec::new(),
                        skipped_lines: 0,
                        error: Some(format!("Failed to read sample file: {e}")),
                    };
                }
            };
            let mut matched = Vec::new();
            let mut skipped = 0usize;
            for line in raw.lines().filter(|l| !l.trim().is_empty()).take(TEST_MAX_ITEMS) {
                match parse_custom_jsonl_line(
                    line,
                    &profile.config,
                    root,
                    &default_sid,
                    fallback_ts,
                ) {
                    Some((_sid, ev)) => {
                        let seq = (matched.len() + 1) as i64;
                        matched.push(AgentEvent {
                            seq,
                            ts_ms: ev.ts_ms,
                            at: format_ts_ms(ev.ts_ms),
                            kind: AgentEventKind::from_str_lossy(&ev.kind),
                            file_path: ev.file_path,
                            tool_name: ev.tool_name,
                            summary: ev.summary,
                            lines_added: ev.lines_added,
                            lines_removed: ev.lines_removed,
                        });
                    }
                    None => skipped += 1,
                }
            }
            TestProfileResult {
                matched_events: matched,
                skipped_lines: skipped,
                error: None,
            }
        }
        AgentSourceKind::Regex => {
            let pattern = profile.config["pattern"].as_str().unwrap_or_default();
            let re = match Regex::new(pattern) {
                Ok(r) => r,
                Err(e) => {
                    return TestProfileResult {
                        matched_events: Vec::new(),
                        skipped_lines: 0,
                        error: Some(format!("Invalid regular expression: {e}")),
                    };
                }
            };
            let raw = match fs::read_to_string(&effective_path) {
                Ok(s) => s,
                Err(e) => {
                    return TestProfileResult {
                        matched_events: Vec::new(),
                        skipped_lines: 0,
                        error: Some(format!("Failed to read sample file: {e}")),
                    };
                }
            };
            let mut matched = Vec::new();
            let mut skipped = 0usize;
            for line in raw.lines().filter(|l| !l.trim().is_empty()).take(TEST_MAX_ITEMS) {
                match parse_custom_regex_line(
                    line,
                    &re,
                    &profile.config,
                    root,
                    &default_sid,
                    fallback_ts,
                ) {
                    Some((_sid, ev)) => {
                        let seq = (matched.len() + 1) as i64;
                        matched.push(AgentEvent {
                            seq,
                            ts_ms: ev.ts_ms,
                            at: format_ts_ms(ev.ts_ms),
                            kind: AgentEventKind::from_str_lossy(&ev.kind),
                            file_path: ev.file_path,
                            tool_name: ev.tool_name,
                            summary: ev.summary,
                            lines_added: ev.lines_added,
                            lines_removed: ev.lines_removed,
                        });
                    }
                    None => skipped += 1,
                }
            }
            TestProfileResult {
                matched_events: matched,
                skipped_lines: skipped,
                error: None,
            }
        }
        AgentSourceKind::Sqlite => {
            let query = profile.config["query"].as_str().unwrap_or_default();
            match run_guarded_sqlite_query(
                &effective_path,
                query,
                root,
                &default_sid,
                TEST_MAX_ITEMS,
                SQLITE_TIMEOUT,
            ) {
                Ok((rows, skipped)) => {
                    let matched = rows
                        .into_iter()
                        .enumerate()
                        .map(|(i, (_sid, ev))| AgentEvent {
                            seq: (i + 1) as i64,
                            ts_ms: ev.ts_ms,
                            at: format_ts_ms(ev.ts_ms),
                            kind: AgentEventKind::from_str_lossy(&ev.kind),
                            file_path: ev.file_path,
                            tool_name: ev.tool_name,
                            summary: ev.summary,
                            lines_added: ev.lines_added,
                            lines_removed: ev.lines_removed,
                        })
                        .collect();
                    TestProfileResult {
                        matched_events: matched,
                        skipped_lines: skipped,
                        error: None,
                    }
                }
                Err(err) => TestProfileResult {
                    matched_events: Vec::new(),
                    skipped_lines: 0,
                    error: Some(err),
                },
            }
        }
        other => TestProfileResult {
            matched_events: Vec::new(),
            skipped_lines: 0,
            error: Some(format!(
                "Sample dry-run is only supported for jsonl, regex, and sqlite profiles (got '{}')",
                other.as_str()
            )),
        },
    }
}
