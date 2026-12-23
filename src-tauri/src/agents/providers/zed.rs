//! Zed Agent read-only SQLite + zstd provider (`threads/threads.db`).
//!
//! Default paths:
//! - `~/Library/Application Support/Zed/threads/threads.db` (macOS)
//! - `~/.local/share/zed/threads/threads.db` (Linux)
//! - `%LOCALAPPDATA%\Zed\threads\threads.db` (Windows)
//!
//! Env override: `ZED_THREADS_DB`.

use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::agents::providers::{
    file_identity, file_mtime_ms, map_generic_tool_call, normalize_ts_ms, open_readonly_sqlite,
    path_matches_root, paths_overlap, ProviderPollOutput, SESSION_WINDOW_MS,
};
use crate::agents::types::{
    build_session_from_events, format_ts_ms, make_session_id, parse_ts_ms, AgentEvent,
    AgentEventKind, ACTIVE_WINDOW_SECS,
};
use crate::analysis::db::{AgentCursorRecord, AgentPollWrite, AgentSessionRecord, NewAgentEvent};

pub const AGENT_ID: &str = "zed";

const ZSTD_MAGIC: [u8; 4] = [0x28, 0xB5, 0x2F, 0xFD];
/// Safety cap on decompressed thread JSON (16 MiB) to guard against malformed/bomb blobs.
const MAX_DECOMPRESSED_BYTES: u64 = 16 * 1024 * 1024;

pub fn default_db_paths() -> Vec<PathBuf> {
    let mut paths = Vec::new();
    if let Ok(p) = std::env::var("ZED_THREADS_DB") {
        let trimmed = p.trim();
        if !trimmed.is_empty() {
            paths.push(PathBuf::from(trimmed));
        }
    }
    if let Some(home) = dirs::home_dir() {
        paths.push(home.join("Library/Application Support/Zed/threads/threads.db"));
        paths.push(home.join(".local/share/zed/threads/threads.db"));
    }
    if let Some(data_local) = dirs::data_local_dir() {
        let p = data_local.join("Zed/threads/threads.db");
        if !paths.contains(&p) {
            paths.push(p);
        }
    }
    paths
}

fn decode_thread_blob(data_type: &str, blob: &[u8]) -> Option<Value> {
    let is_zstd = data_type.eq_ignore_ascii_case("zstd")
        || (blob.len() >= 4 && blob[..4] == ZSTD_MAGIC);

    let json_bytes = if is_zstd {
        let decoder = zstd::stream::read::Decoder::new(blob).ok()?;
        let mut out = Vec::new();
        decoder
            .take(MAX_DECOMPRESSED_BYTES + 1)
            .read_to_end(&mut out)
            .ok()?;
        if out.len() as u64 > MAX_DECOMPRESSED_BYTES {
            return None;
        }
        out
    } else {
        blob.to_vec()
    };

    serde_json::from_slice::<Value>(&json_bytes).ok()
}

fn parse_zed_thread_events(
    doc: &Value,
    root: &Path,
    fallback_ts_ms: i64,
) -> Vec<NewAgentEvent> {
    let ws = doc["worktree_root"]
        .as_str()
        .or_else(|| doc["cwd"].as_str())
        .or_else(|| doc["workspace"].as_str())
        .map(PathBuf::from);
    if let Some(ref w) = ws {
        if !paths_overlap(w, root) {
            return Vec::new();
        }
    }
    let session_in_root = ws
        .as_deref()
        .is_some_and(|w| path_matches_root(root, w));

    let mut events = Vec::new();
    let messages = doc["messages"]
        .as_array()
        .or_else(|| doc["turns"].as_array());

    let Some(messages) = messages else {
        return events;
    };

    for msg in messages {
        let ts_ms = msg["timestamp"]
            .as_str()
            .and_then(parse_ts_ms)
            .or_else(|| msg["timestamp"].as_i64().map(normalize_ts_ms))
            .unwrap_or(fallback_ts_ms);

        // Format A: `content[]` with `ToolUse` / `tool_use`
        if let Some(content) = msg["content"].as_array() {
            for item in content {
                if let Some(tu) = item.get("ToolUse").or_else(|| item.get("tool_use")) {
                    if let Some(name) = tu["name"].as_str() {
                        if let Some(ev) = map_generic_tool_call(
                            name,
                            &tu["input"],
                            ts_ms,
                            root,
                            ws.as_deref(),
                            session_in_root,
                            false,
                        ) {
                            events.push(ev);
                        }
                    }
                } else if item["type"].as_str() == Some("tool_use") {
                    if let Some(name) = item["name"].as_str() {
                        if let Some(ev) = map_generic_tool_call(
                            name,
                            &item["input"],
                            ts_ms,
                            root,
                            ws.as_deref(),
                            session_in_root,
                            false,
                        ) {
                            events.push(ev);
                        }
                    }
                }
            }
        }

        // Format B: `tool_uses[]` array on message
        if let Some(tool_uses) = msg["tool_uses"].as_array() {
            for tu in tool_uses {
                if let Some(name) = tu["name"].as_str() {
                    if let Some(ev) = map_generic_tool_call(
                        name,
                        &tu["input"],
                        ts_ms,
                        root,
                        ws.as_deref(),
                        session_in_root,
                        false,
                    ) {
                        events.push(ev);
                    }
                }
            }
        }
    }

    events
}

pub fn poll_zed_db(
    db_path: &Path,
    project_id: Option<&str>,
    root: &Path,
    cursors: &HashMap<String, AgentCursorRecord>,
    now_ms: i64,
    enforce_window: bool,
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

    if let Some(c) = existing {
        if c.file_size == file_size && c.mtime_ms == mtime_ms && c.file_id == file_id {
            return output;
        }
    }

    let Some(conn) = open_readonly_sqlite(db_path) else {
        return output;
    };
    let window_cutoff_ms = now_ms.saturating_sub(SESSION_WINDOW_MS);

    let Ok(mut stmt) = conn.prepare(
        "SELECT id, updated_at, data_type, data FROM threads ORDER BY updated_at DESC LIMIT 200",
    ) else {
        return output;
    };

    let Ok(rows) = stmt.query_map([], |r| {
        let id: String = r.get(0)?;
        let updated_raw = r.get_ref(1)?;
        let updated_ms = match updated_raw {
            rusqlite::types::ValueRef::Integer(i) => normalize_ts_ms(i),
            rusqlite::types::ValueRef::Text(b) => {
                parse_ts_ms(&String::from_utf8_lossy(b)).unwrap_or(mtime_ms)
            }
            _ => mtime_ms,
        };
        let data_type: String = r.get::<_, Option<String>>(2)?.unwrap_or_default();
        let data: Vec<u8> = match r.get_ref(3)? {
            rusqlite::types::ValueRef::Blob(b) => b.to_vec(),
            rusqlite::types::ValueRef::Text(t) => t.to_vec(),
            _ => Vec::new(),
        };
        Ok((id, updated_ms, data_type, data))
    }) else {
        return output;
    };

    let mut reset_session_ids = Vec::new();
    let mut session_records = Vec::new();
    let mut new_events = Vec::new();

    for row in rows.flatten() {
        let (thread_id, updated_ms, data_type, blob) = row;
        if enforce_window && updated_ms < window_cutoff_ms {
            continue;
        }
        let Some(doc) = decode_thread_blob(&data_type, &blob) else {
            continue;
        };
        let events = parse_zed_thread_events(&doc, root, updated_ms);
        if events.is_empty() {
            continue;
        }
        if events
            .iter()
            .any(|e| AgentEventKind::from_str_lossy(&e.kind).is_file_edit())
        {
            output.produced_new_edits = true;
        }

        if let Some(pid) = project_id {
            let composite_id = make_session_id(Some(pid), AGENT_ID, &thread_id);
            if existing.is_some() {
                reset_session_ids.push(composite_id.clone());
            }
            let started = events
                .iter()
                .map(|e| e.ts_ms)
                .filter(|&t| t > 0)
                .min()
                .unwrap_or(updated_ms);
            let last_ts = events
                .iter()
                .map(|e| e.ts_ms)
                .max()
                .unwrap_or(updated_ms)
                .max(updated_ms);
            let idle_secs = ((now_ms - last_ts).max(0) / 1000) as u64;
            session_records.push(AgentSessionRecord {
                id: composite_id.clone(),
                project_id: pid.to_string(),
                agent_id: AGENT_ID.to_string(),
                external_id: thread_id,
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
        } else {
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
                make_session_id(None, AGENT_ID, &thread_id),
                None,
                updated_ms,
                now_ms,
                mapped,
            ));
        }
    }

    if let Some(pid) = project_id {
        if !session_records.is_empty() || existing.is_some() {
            output.writes.push(AgentPollWrite {
                reset_session_ids,
                sessions: session_records,
                new_events,
                cursor: Some(AgentCursorRecord {
                    project_id: pid.to_string(),
                    source_path: source_key,
                    agent_id: AGENT_ID.to_string(),
                    byte_offset: file_size,
                    last_rowid: 0,
                    file_size,
                    file_id,
                    mtime_ms,
                    turn: None,
                }),
            });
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
    for candidate in default_db_paths() {
        if candidate.is_file() {
            return poll_zed_db(&candidate, project_id, root, cursors, now_ms, true);
        }
    }
    ProviderPollOutput::default()
}

pub fn discover(_root: Option<&Path>) -> (Vec<String>, usize, usize) {
    let mut detected = Vec::new();
    let mut total = 0usize;
    for candidate in default_db_paths() {
        if !candidate.is_file() {
            continue;
        }
        detected.push(candidate.to_string_lossy().into_owned());
        if let Some(conn) = open_readonly_sqlite(&candidate) {
            if let Ok(count) = conn.query_row("SELECT COUNT(*) FROM threads", [], |r| {
                r.get::<_, i64>(0)
            }) {
                total = count.max(0) as usize;
            }
        }
        break;
    }
    (detected, total, 0)
}
