//! Cursor provider:
//! 1. `~/.cursor/projects/<slug>/agent-transcripts/*.jsonl` (env: `CURSOR_PROJECTS_DIR`)
//! 2. Read-only SQLite fallback `<AppData>/Cursor/User/globalStorage/state.vscdb` (`cursorDiskKV`)
//!    (env: `CURSOR_STATE_DB`).

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::params;
use serde_json::Value;

use crate::agents::providers::{
    file_identity, file_idle_duration, file_mtime_ms, map_generic_tool_call, normalize_ts_ms,
    open_readonly_sqlite, path_matches_root, push_file_session_poll, read_incremental_lines,
    relative_to_root, session_stem, ProviderPollOutput, SESSION_WINDOW,
};
use crate::agents::types::{
    build_session_from_events, format_ts_ms, make_session_id, parse_ts_ms, AgentEvent,
    AgentEventKind, ACTIVE_WINDOW_SECS,
};
use crate::analysis::db::{AgentCursorRecord, AgentPollWrite, AgentSessionRecord, NewAgentEvent};

pub const AGENT_ID: &str = "cursor";

pub fn cursor_folder_slug(path: &Path) -> String {
    path.to_string_lossy()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect()
}

pub fn default_projects_dir() -> Option<PathBuf> {
    if let Ok(dir) = std::env::var("CURSOR_PROJECTS_DIR") {
        let trimmed = dir.trim();
        if !trimmed.is_empty() {
            return Some(PathBuf::from(trimmed));
        }
    }
    dirs::home_dir().map(|home| home.join(".cursor").join("projects"))
}

pub fn default_state_db_paths() -> Vec<PathBuf> {
    let mut paths = Vec::new();
    if let Ok(p) = std::env::var("CURSOR_STATE_DB") {
        let trimmed = p.trim();
        if !trimmed.is_empty() {
            paths.push(PathBuf::from(trimmed));
        }
    }
    if let Some(config) = dirs::config_dir() {
        paths.push(config.join("Cursor/User/globalStorage/state.vscdb"));
    }
    if let Some(home) = dirs::home_dir() {
        let mac = home.join("Library/Application Support/Cursor/User/globalStorage/state.vscdb");
        if !paths.contains(&mac) {
            paths.push(mac);
        }
        let linux = home.join(".config/Cursor/User/globalStorage/state.vscdb");
        if !paths.contains(&linux) {
            paths.push(linux);
        }
    }
    paths
}

fn folder_matches_root(folder_name: &str, root_slug: &str) -> bool {
    let a = folder_name.trim_matches('-');
    let b = root_slug.trim_matches('-');
    !a.is_empty() && !b.is_empty() && (a.starts_with(b) || b.starts_with(a))
}

fn parse_cursor_jsonl_line(
    line: &str,
    root: &Path,
    folder_inside_root: bool,
    fallback_ts_ms: i64,
    out: &mut Vec<NewAgentEvent>,
) {
    let Ok(record) = serde_json::from_str::<Value>(line) else {
        return;
    };
    let ts_ms = record["timestamp"]
        .as_str()
        .and_then(parse_ts_ms)
        .or_else(|| record["tsMs"].as_i64().map(normalize_ts_ms))
        .or_else(|| record["createdAt"].as_i64().map(normalize_ts_ms))
        .unwrap_or(fallback_ts_ms);
    let cwd = record["cwd"]
        .as_str()
        .or_else(|| record["workspace"].as_str())
        .map(PathBuf::from);
    let session_in_root = folder_inside_root
        || cwd
            .as_deref()
            .is_some_and(|c| path_matches_root(root, c));
    let is_error = record["status"].as_str() == Some("error") || record["isError"].as_bool() == Some(true);

    // Format A: `message.content[]` tool_use blocks (Anthropic/Cursor transcript style)
    if let Some(content) = record["message"]["content"]
        .as_array()
        .or_else(|| record["content"].as_array())
    {
        for item in content {
            let kind_str = item["type"].as_str().unwrap_or_default();
            if kind_str == "tool_use" || kind_str == "tool_call" {
                if let Some(name) = item["name"].as_str() {
                    let input = if item["input"].is_object() {
                        &item["input"]
                    } else {
                        &item["arguments"]
                    };
                    if let Some(ev) = map_generic_tool_call(
                        name,
                        input,
                        ts_ms,
                        root,
                        cwd.as_deref(),
                        session_in_root,
                        is_error,
                    ) {
                        out.push(ev);
                    }
                }
            }
        }
    }

    // Format B: `tool_calls[]` / `toolCalls[]`
    if let Some(calls) = record["tool_calls"]
        .as_array()
        .or_else(|| record["toolCalls"].as_array())
    {
        for call in calls {
            let Some(name) = call["name"]
                .as_str()
                .or_else(|| call["function"]["name"].as_str())
            else {
                continue;
            };
            let args = if call["input"].is_object() {
                call["input"].clone()
            } else if call["args"].is_object() {
                call["args"].clone()
            } else if let Some(s) = call["arguments"].as_str() {
                serde_json::from_str::<Value>(s).unwrap_or(Value::Null)
            } else if call["arguments"].is_object() {
                call["arguments"].clone()
            } else if let Some(s) = call["function"]["arguments"].as_str() {
                serde_json::from_str::<Value>(s).unwrap_or(Value::Null)
            } else {
                call["function"]["arguments"].clone()
            };
            if let Some(ev) = map_generic_tool_call(
                name,
                &args,
                ts_ms,
                root,
                cwd.as_deref(),
                session_in_root,
                is_error,
            ) {
                out.push(ev);
            }
        }
    }

    // Format C: direct tool event object `{ "tool": "edit_file", "args": {...} }`
    if let Some(name) = record["tool"]
        .as_str()
        .or_else(|| record["toolName"].as_str())
    {
        let input = if record["input"].is_object() {
            &record["input"]
        } else if record["args"].is_object() {
            &record["args"]
        } else {
            &record
        };
        if let Some(ev) = map_generic_tool_call(
            name,
            input,
            ts_ms,
            root,
            cwd.as_deref(),
            session_in_root,
            is_error,
        ) {
            out.push(ev);
        }
    }
}

pub fn poll_cursor_projects_dir(
    projects_dir: &Path,
    project_id: Option<&str>,
    root: &Path,
    cursors: &HashMap<String, AgentCursorRecord>,
    now_ms: i64,
    enforce_window: bool,
) -> ProviderPollOutput {
    let mut output = ProviderPollOutput::default();
    let Ok(entries) = fs::read_dir(projects_dir) else {
        return output;
    };
    let root_slug = cursor_folder_slug(root);

    for entry in entries.flatten() {
        let folder = entry.path();
        if !folder.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if !folder_matches_root(&name, &root_slug) {
            continue;
        }
        let folder_inside_root = name
            .trim_matches('-')
            .starts_with(root_slug.trim_matches('-'));

        let transcripts_dir = folder.join("agent-transcripts");
        let Ok(files) = fs::read_dir(&transcripts_dir) else {
            continue;
        };
        for file_entry in files.flatten() {
            let path = file_entry.path();
            let Ok(meta) = file_entry.metadata() else {
                continue;
            };
            if !meta.is_file() || !path.extension().is_some_and(|e| e == "jsonl") {
                continue;
            }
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

            let mut events = Vec::new();
            for line in &read.lines {
                parse_cursor_jsonl_line(line, root, folder_inside_root, read.mtime_ms, &mut events);
            }

            push_file_session_poll(
                &mut output,
                project_id,
                AGENT_ID,
                &session_stem(&path),
                None,
                &path,
                &read,
                events,
                now_ms,
            );
        }
    }

    output
}

fn extract_events_from_vscdb_value(
    key: &str,
    val: &Value,
    root: &Path,
    fallback_ts_ms: i64,
    events_by_session: &mut HashMap<String, Vec<NewAgentEvent>>,
) {
    // Key formats: `composerData:<composerId>` or `bubbleId:<composerId>:<bubbleId>`
    let parts: Vec<&str> = key.split(':').collect();
    let session_ext = parts
        .get(1)
        .copied()
        .filter(|s| !s.is_empty())
        .unwrap_or("cursor-composer")
        .to_string();

    let ts_ms = val["createdAt"]
        .as_i64()
        .or_else(|| val["lastUpdatedAt"].as_i64())
        .or_else(|| val["timestamp"].as_i64())
        .map(normalize_ts_ms)
        .or_else(|| val["timestamp"].as_str().and_then(parse_ts_ms))
        .unwrap_or(fallback_ts_ms);

    let cwd = val["workspacePath"]
        .as_str()
        .or_else(|| val["cwd"].as_str())
        .map(PathBuf::from);
    let session_in_root = cwd
        .as_deref()
        .is_some_and(|c| path_matches_root(root, c));

    let bucket = events_by_session.entry(session_ext).or_default();

    // Case 1: bubble with `toolFormerData`
    if let Some(tool) = val.get("toolFormerData").filter(|v| v.is_object()) {
        if let Some(name) = tool["name"].as_str() {
            let params_val = match &tool["params"] {
                Value::String(s) => serde_json::from_str::<Value>(s).unwrap_or(Value::Null),
                other => other.clone(),
            };
            let is_error = tool["status"].as_str() == Some("error");
            if let Some(ev) = map_generic_tool_call(
                name,
                &params_val,
                ts_ms,
                root,
                cwd.as_deref(),
                session_in_root,
                is_error,
            ) {
                bucket.push(ev);
            }
        }
    }

    // Case 2: composerData with `conversation[]` / `bubbles[]` / `codeBlockData`
    for arr_key in ["conversation", "bubbles", "steps"] {
        if let Some(items) = val[arr_key].as_array() {
            for item in items {
                let item_ts = item["createdAt"]
                    .as_i64()
                    .or_else(|| item["timestamp"].as_i64())
                    .map(normalize_ts_ms)
                    .or_else(|| item["timestamp"].as_str().and_then(parse_ts_ms))
                    .unwrap_or(ts_ms);
                if let Some(tool) = item.get("toolFormerData").filter(|v| v.is_object()) {
                    if let Some(name) = tool["name"].as_str() {
                        let params_val = match &tool["params"] {
                            Value::String(s) => {
                                serde_json::from_str::<Value>(s).unwrap_or(Value::Null)
                            }
                            other => other.clone(),
                        };
                        if let Some(ev) = map_generic_tool_call(
                            name,
                            &params_val,
                            item_ts,
                            root,
                            cwd.as_deref(),
                            session_in_root,
                            tool["status"].as_str() == Some("error"),
                        ) {
                            bucket.push(ev);
                        }
                    }
                } else if let Some(uri) = item["uri"]
                    .as_str()
                    .or_else(|| item["filePath"].as_str())
                {
                    let cleaned = uri.strip_prefix("file://").unwrap_or(uri);
                    if let Some(rel) = relative_to_root(root, cleaned, cwd.as_deref()) {
                        let kind = item["kind"]
                            .as_str()
                            .map(AgentEventKind::from_str_lossy)
                            .unwrap_or(AgentEventKind::Edit);
                        bucket.push(NewAgentEvent {
                            ts_ms: item_ts,
                            kind: kind.as_str().to_string(),
                            file_path: Some(rel),
                            tool_name: item["toolName"]
                                .as_str()
                                .unwrap_or("cursor_composer")
                                .to_string(),
                            summary: None,
                            lines_added: None,
                            lines_removed: None,
                        });
                    }
                }
            }
        }
    }
}

/// Read-only SQLite fallback against Cursor's `state.vscdb` (`cursorDiskKV`).
pub fn poll_cursor_state_db(
    db_path: &Path,
    project_id: Option<&str>,
    root: &Path,
    cursors: &HashMap<String, AgentCursorRecord>,
    now_ms: i64,
) -> ProviderPollOutput {
    let mut output = ProviderPollOutput::default();
    let Ok(meta) = fs::metadata(db_path) else {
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

    let reset = match existing {
        None => false,
        Some(c) => {
            file_size < c.file_size
                || match (&c.file_id, &file_id) {
                    (Some(prev), Some(curr)) => prev != curr,
                    _ => false,
                }
        }
    };
    let start_rowid = if reset {
        0
    } else {
        existing.map(|c| c.last_rowid).unwrap_or(0)
    };

    let Some(conn) = open_readonly_sqlite(db_path) else {
        return output;
    };

    let Ok(mut stmt) = conn.prepare(
        "SELECT rowid, key, value FROM cursorDiskKV
          WHERE rowid > ?1
            AND (key LIKE 'composerData:%' OR key LIKE 'bubbleId:%')
          ORDER BY rowid ASC
          LIMIT 2000",
    ) else {
        return output;
    };

    let mut max_rowid = start_rowid;
    let mut events_by_session: HashMap<String, Vec<NewAgentEvent>> = HashMap::new();

    let Ok(rows) = stmt.query_map(params![start_rowid], |r| {
        Ok((
            r.get::<_, i64>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
        ))
    }) else {
        return output;
    };

    for row in rows.flatten() {
        let (rowid, key, raw_val) = row;
        if rowid > max_rowid {
            max_rowid = rowid;
        }
        let Ok(val) = serde_json::from_str::<Value>(&raw_val) else {
            continue;
        };
        extract_events_from_vscdb_value(&key, &val, root, mtime_ms, &mut events_by_session);
    }

    if let Some(pid) = project_id {
        if !reset && max_rowid == start_rowid && existing.is_some() {
            return output;
        }
        let mut reset_session_ids = Vec::new();
        let mut session_records = Vec::new();
        let mut new_events = Vec::new();

        for (ext_id, events) in events_by_session {
            if events.is_empty() {
                continue;
            }
            if events
                .iter()
                .any(|e| AgentEventKind::from_str_lossy(&e.kind).is_file_edit())
            {
                output.produced_new_edits = true;
            }
            let composite_id = make_session_id(Some(pid), AGENT_ID, &ext_id);
            if reset {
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
            let status = if idle_secs <= ACTIVE_WINDOW_SECS {
                "active"
            } else {
                "idle"
            };
            session_records.push(AgentSessionRecord {
                id: composite_id.clone(),
                project_id: pid.to_string(),
                agent_id: AGENT_ID.to_string(),
                external_id: ext_id,
                parent_session_id: None,
                source_path: Some(source_key.clone()),
                started_at_ms: started,
                last_event_at_ms: last_ts,
                status: status.to_string(),
            });
            new_events.push((composite_id, events));
        }

        let cursor = AgentCursorRecord {
            project_id: pid.to_string(),
            source_path: source_key,
            agent_id: AGENT_ID.to_string(),
            byte_offset: 0,
            last_rowid: max_rowid,
            file_size,
            file_id,
            mtime_ms,
            turn: None,
        };
        output.writes.push(AgentPollWrite {
            reset_session_ids,
            sessions: session_records,
            new_events,
            cursor: Some(cursor),
        });
    } else {
        for (ext_id, events) in events_by_session {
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
                AGENT_ID.to_string(),
                make_session_id(None, AGENT_ID, &ext_id),
                None,
                last_ts,
                now_ms,
                mapped,
            ));
        }
    }

    output
}

pub fn poll_default(
    project_id: Option<&str>,
    root: &Path,
    cursors: &HashMap<String, AgentCursorRecord>,
    now_ms: i64,
) -> ProviderPollOutput {
    let mut output = ProviderPollOutput::default();
    if let Some(dir) = default_projects_dir() {
        if dir.is_dir() {
            output.extend(poll_cursor_projects_dir(
                &dir, project_id, root, cursors, now_ms, true,
            ));
        }
    }
    for db_path in default_state_db_paths() {
        if db_path.is_file() {
            output.extend(poll_cursor_state_db(
                &db_path, project_id, root, cursors, now_ms,
            ));
            break;
        }
    }
    output
}

/// Lightweight discovery without reading full transcripts.
pub fn discover(root: Option<&Path>) -> (Vec<String>, usize, usize) {
    let mut detected_paths = Vec::new();
    let mut total_sessions = 0usize;
    let mut project_sessions = 0usize;
    let root_slug = root.map(cursor_folder_slug);

    if let Some(dir) = default_projects_dir() {
        if dir.is_dir() {
            detected_paths.push(dir.to_string_lossy().into_owned());
            if let Ok(entries) = fs::read_dir(&dir) {
                for entry in entries.flatten() {
                    let folder = entry.path();
                    if !folder.is_dir() {
                        continue;
                    }
                    let name = entry.file_name().to_string_lossy().into_owned();
                    let matches = root_slug
                        .as_deref()
                        .is_some_and(|slug| folder_matches_root(&name, slug));
                    let tdir = folder.join("agent-transcripts");
                    if let Ok(files) = fs::read_dir(&tdir) {
                        let count = files
                            .flatten()
                            .filter(|f| f.path().extension().is_some_and(|e| e == "jsonl"))
                            .count();
                        total_sessions += count;
                        if matches {
                            project_sessions += count;
                        }
                    }
                }
            }
        }
    }

    for db_path in default_state_db_paths() {
        if db_path.is_file() {
            detected_paths.push(db_path.to_string_lossy().into_owned());
            if total_sessions == 0 {
                if let Some(conn) = open_readonly_sqlite(&db_path) {
                    if let Ok(count) = conn.query_row(
                        "SELECT COUNT(*) FROM cursorDiskKV WHERE key LIKE 'composerData:%'",
                        [],
                        |r| r.get::<_, i64>(0),
                    ) {
                        total_sessions += count.max(0) as usize;
                    }
                }
            }
            break;
        }
    }

    (detected_paths, total_sessions, project_sessions)
}
