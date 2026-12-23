//! Goose read-only SQLite provider (`sessions.db`).
//!
//! Default paths:
//! - `~/.local/share/goose/sessions/sessions.db`
//! - `~/Library/Application Support/Block/goose/data/sessions/sessions.db`
//! - `%APPDATA%\Block\goose\data\sessions\sessions.db`
//!
//! Env override: `GOOSE_SESSIONS_DB`.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::params;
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

pub const AGENT_ID: &str = "goose";

pub fn default_db_paths() -> Vec<PathBuf> {
    let mut paths = Vec::new();
    if let Ok(p) = std::env::var("GOOSE_SESSIONS_DB") {
        let trimmed = p.trim();
        if !trimmed.is_empty() {
            paths.push(PathBuf::from(trimmed));
        }
    }
    if let Some(home) = dirs::home_dir() {
        paths.push(home.join(".local/share/goose/sessions/sessions.db"));
        paths.push(home.join("Library/Application Support/Block/goose/data/sessions/sessions.db"));
    }
    if let Some(config) = dirs::config_dir() {
        let win = config.join("Block/goose/data/sessions/sessions.db");
        if !paths.contains(&win) {
            paths.push(win);
        }
    }
    if let Some(data_local) = dirs::data_local_dir() {
        let p = data_local.join("goose/sessions/sessions.db");
        if !paths.contains(&p) {
            paths.push(p);
        }
    }
    paths
}

struct GooseSessionRow {
    working_dir: PathBuf,
    created_ms: i64,
    updated_ms: i64,
}

fn parse_ts_value(val: &rusqlite::types::ValueRef<'_>, fallback: i64) -> i64 {
    match val {
        rusqlite::types::ValueRef::Integer(i) => normalize_ts_ms(*i),
        rusqlite::types::ValueRef::Real(f) => normalize_ts_ms(*f as i64),
        rusqlite::types::ValueRef::Text(bytes) => {
            let s = String::from_utf8_lossy(bytes);
            parse_ts_ms(&s).unwrap_or(fallback)
        }
        _ => fallback,
    }
}

fn parse_goose_content(
    content: &Value,
    ts_ms: i64,
    root: &Path,
    working_dir: &Path,
    out: &mut Vec<NewAgentEvent>,
) {
    let session_in_root = path_matches_root(root, working_dir);
    let items: Vec<&Value> = match content {
        Value::Array(arr) => arr.iter().collect(),
        Value::Object(_) => vec![content],
        _ => return,
    };

    for item in items {
        let itype = item["type"].as_str().unwrap_or_default();
        if itype == "toolRequest" || itype == "tool_request" {
            let call = if item["toolCall"]["value"].is_object() {
                &item["toolCall"]["value"]
            } else if item["toolCall"].is_object() {
                &item["toolCall"]
            } else {
                item
            };
            let Some(name) = call["name"].as_str() else {
                continue;
            };
            // Goose tool names often have extension prefix like `developer__text_editor` or `developer__shell`.
            let short_name = name.rsplit("__").next().unwrap_or(name);
            let mapped_tool = match short_name {
                "text_editor" => match call["arguments"]["command"].as_str().unwrap_or("") {
                    "view" => "read_file",
                    "write" | "create" => "write_file",
                    _ => "edit_file",
                },
                other => other,
            };
            let args = if call["arguments"].is_object() {
                &call["arguments"]
            } else {
                &call["input"]
            };
            if let Some(ev) = map_generic_tool_call(
                mapped_tool,
                args,
                ts_ms,
                root,
                Some(working_dir),
                session_in_root,
                false,
            ) {
                out.push(ev);
            }
        } else if itype == "tool_use" || itype == "toolCall" {
            if let Some(name) = item["name"].as_str() {
                let args = if item["input"].is_object() {
                    &item["input"]
                } else {
                    &item["arguments"]
                };
                if let Some(ev) = map_generic_tool_call(
                    name,
                    args,
                    ts_ms,
                    root,
                    Some(working_dir),
                    session_in_root,
                    false,
                ) {
                    out.push(ev);
                }
            }
        }
    }
}

pub fn poll_goose_db(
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
    let window_cutoff_ms = now_ms.saturating_sub(SESSION_WINDOW_MS);

    let sessions: HashMap<String, GooseSessionRow> = {
        let Ok(mut stmt) = conn.prepare(
            "SELECT id, working_dir, created_at, updated_at FROM sessions",
        ) else {
            return output;
        };
        let Ok(rows) = stmt.query_map([], |r| {
            let id: String = r.get(0)?;
            let dir: String = r.get::<_, Option<String>>(1)?.unwrap_or_default();
            let created = parse_ts_value(&r.get_ref(2)?, mtime_ms);
            let updated = parse_ts_value(&r.get_ref(3)?, created);
            Ok((id, dir, created, updated))
        }) else {
            return output;
        };
        let mut map = HashMap::new();
        for row in rows.flatten() {
            let (id, dir_str, created_ms, updated_ms) = row;
            if dir_str.is_empty() {
                continue;
            }
            if enforce_window && updated_ms < window_cutoff_ms {
                continue;
            }
            let dir = PathBuf::from(&dir_str);
            if !paths_overlap(&dir, root) {
                continue;
            }
            map.insert(
                id,
                GooseSessionRow {
                    working_dir: dir,
                    created_ms,
                    updated_ms,
                },
            );
        }
        map
    };

    if sessions.is_empty() {
        return output;
    }

    let mut max_rowid = start_rowid;
    let mut events_by_session: HashMap<String, Vec<NewAgentEvent>> = HashMap::new();

    {
        let Ok(mut stmt) = conn.prepare(
            "SELECT rowid, session_id, created_timestamp, content_json
               FROM messages
              WHERE rowid > ?1
              ORDER BY rowid ASC",
        ) else {
            return output;
        };
        let Ok(rows) = stmt.query_map(params![start_rowid], |r| {
            let rowid: i64 = r.get(0)?;
            let sid: String = r.get(1)?;
            let ts = parse_ts_value(&r.get_ref(2)?, mtime_ms);
            let raw: String = r.get(3)?;
            Ok((rowid, sid, ts, raw))
        }) else {
            return output;
        };
        for row in rows.flatten() {
            let (rowid, sid, ts_ms, raw_json) = row;
            if rowid > max_rowid {
                max_rowid = rowid;
            }
            let Some(sess) = sessions.get(&sid) else {
                continue;
            };
            let Ok(content) = serde_json::from_str::<Value>(&raw_json) else {
                continue;
            };
            let bucket = events_by_session.entry(sid).or_default();
            parse_goose_content(&content, ts_ms, root, &sess.working_dir, bucket);
        }
    }

    if let Some(pid) = project_id {
        if !reset && max_rowid == start_rowid && existing.is_some() {
            return output;
        }
        let mut reset_session_ids = Vec::new();
        let mut session_records = Vec::new();
        let mut new_events = Vec::new();

        if reset {
            for ext_id in sessions.keys() {
                reset_session_ids.push(make_session_id(Some(pid), AGENT_ID, ext_id));
            }
        }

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
            let Some(sess) = sessions.get(&ext_id) else {
                continue;
            };
            let composite_id = make_session_id(Some(pid), AGENT_ID, &ext_id);
            let last_ts = events
                .iter()
                .map(|e| e.ts_ms)
                .max()
                .unwrap_or(sess.updated_ms)
                .max(sess.updated_ms);
            let idle_secs = ((now_ms - last_ts).max(0) / 1000) as u64;
            session_records.push(AgentSessionRecord {
                id: composite_id.clone(),
                project_id: pid.to_string(),
                agent_id: AGENT_ID.to_string(),
                external_id: ext_id,
                parent_session_id: None,
                source_path: Some(source_key.clone()),
                started_at_ms: sess.created_ms,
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
                agent_id: AGENT_ID.to_string(),
                byte_offset: 0,
                last_rowid: max_rowid,
                file_size,
                file_id,
                mtime_ms,
                turn: None,
            }),
        });
    } else {
        for (ext_id, events) in events_by_session {
            if events.is_empty() {
                continue;
            }
            let Some(sess) = sessions.get(&ext_id) else {
                continue;
            };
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
                sess.updated_ms,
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
    for candidate in default_db_paths() {
        if candidate.is_file() {
            return poll_goose_db(&candidate, project_id, root, cursors, now_ms, true);
        }
    }
    ProviderPollOutput::default()
}

pub fn discover(root: Option<&Path>) -> (Vec<String>, usize, usize) {
    let mut detected = Vec::new();
    let mut total = 0usize;
    let mut project = 0usize;
    for candidate in default_db_paths() {
        if !candidate.is_file() {
            continue;
        }
        detected.push(candidate.to_string_lossy().into_owned());
        if let Some(conn) = open_readonly_sqlite(&candidate) {
            if let Ok(mut stmt) = conn.prepare("SELECT working_dir FROM sessions") {
                if let Ok(rows) = stmt.query_map([], |r| r.get::<_, Option<String>>(0)) {
                    for row in rows.flatten() {
                        total += 1;
                        if let (Some(r), Some(dir_str)) = (root, row) {
                            if !dir_str.is_empty() && paths_overlap(Path::new(&dir_str), r) {
                                project += 1;
                            }
                        }
                    }
                }
            }
        }
        break;
    }
    (detected, total, project)
}
