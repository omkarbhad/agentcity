//! OpenCode read-only SQLite provider (`opencode.db`).
//!
//! Always opens with `SQLITE_OPEN_READ_ONLY` + short busy timeout so Agentcity
//! never locks or mutates a running OpenCode instance. Uses `agent_cursors.last_rowid`
//! to read only newly inserted `part` rows per project.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use rusqlite::{params, Connection, OpenFlags};
use serde_json::Value;

use crate::agents::providers::{
    count_lines, file_identity, file_mtime_ms, path_matches_root, paths_overlap,
    redact_and_cap_summary, relative_to_root, ProviderPollOutput, SESSION_WINDOW_MS,
};
use crate::agents::types::{
    build_session_from_events, format_ts_ms, make_session_id, AgentEvent, AgentEventKind,
    ACTIVE_WINDOW_SECS,
};
use crate::analysis::db::{AgentCursorRecord, AgentPollWrite, AgentSessionRecord, NewAgentEvent};

pub const AGENT_ID: &str = "opencode";

pub fn default_db_paths() -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(p) = std::env::var("OPENCODE_DB") {
        let trimmed = p.trim();
        if !trimmed.is_empty() {
            candidates.push(PathBuf::from(trimmed));
        }
    }
    if let Ok(dir) = std::env::var("OPENCODE_DATA") {
        let trimmed = dir.trim();
        if !trimmed.is_empty() {
            candidates.push(PathBuf::from(trimmed).join("opencode.db"));
        }
    }
    if let Some(home) = dirs::home_dir() {
        candidates.push(home.join(".local/share/opencode/opencode.db"));
        candidates.push(home.join("Library/Application Support/opencode/opencode.db"));
    }
    if let Some(data_local) = dirs::data_local_dir() {
        let p = data_local.join("opencode/opencode.db");
        if !candidates.contains(&p) {
            candidates.push(p);
        }
    }
    candidates
}

fn normalize_ts_ms(raw: i64) -> i64 {
    if raw > 0 && raw < 1_000_000_000_000 {
        raw.saturating_mul(1000)
    } else {
        raw
    }
}

struct OpenCodeSessionRow {
    parent_id: Option<String>,
    directory: PathBuf,
    time_created: i64,
    time_updated: i64,
}

fn parse_part_data(
    data: &Value,
    ts_ms: i64,
    root: &Path,
    session_dir: &Path,
    out: &mut Vec<NewAgentEvent>,
) {
    let ptype = data["type"].as_str().unwrap_or_default();
    let session_in_root = path_matches_root(root, session_dir);

    if ptype == "patch" {
        if let Some(files) = data["files"].as_array() {
            for f in files.iter().filter_map(|v| v.as_str()) {
                if let Some(rel) = relative_to_root(root, f, Some(session_dir)) {
                    out.push(NewAgentEvent {
                        ts_ms,
                        kind: AgentEventKind::Edit.as_str().to_string(),
                        file_path: Some(rel),
                        tool_name: "patch".to_string(),
                        summary: None,
                        lines_added: None,
                        lines_removed: None,
                    });
                }
            }
        }
        return;
    }

    if ptype != "tool" {
        return;
    }

    let Some(tool_name) = data["tool"].as_str() else {
        return;
    };
    let state = &data["state"];
    let input = &state["input"];
    let is_error = state["status"].as_str() == Some("error");

    match tool_name {
        "read" => {
            let Some(fp) = input["filePath"]
                .as_str()
                .or_else(|| input["file_path"].as_str())
                .or_else(|| input["path"].as_str())
            else {
                return;
            };
            let Some(rel) = relative_to_root(root, fp, Some(session_dir)) else {
                return;
            };
            let kind = if is_error {
                AgentEventKind::Error
            } else {
                AgentEventKind::Read
            };
            out.push(NewAgentEvent {
                ts_ms,
                kind: kind.as_str().to_string(),
                file_path: Some(rel),
                tool_name: tool_name.to_string(),
                summary: None,
                lines_added: None,
                lines_removed: None,
            });
        }
        "edit" => {
            let Some(fp) = input["filePath"]
                .as_str()
                .or_else(|| input["file_path"].as_str())
                .or_else(|| input["path"].as_str())
            else {
                return;
            };
            let Some(rel) = relative_to_root(root, fp, Some(session_dir)) else {
                return;
            };
            let kind = if is_error {
                AgentEventKind::Error
            } else {
                AgentEventKind::Edit
            };
            let lines_added = input["newString"].as_str().map(count_lines);
            let lines_removed = input["oldString"].as_str().map(count_lines);
            out.push(NewAgentEvent {
                ts_ms,
                kind: kind.as_str().to_string(),
                file_path: Some(rel),
                tool_name: tool_name.to_string(),
                summary: None,
                lines_added,
                lines_removed,
            });
        }
        "write" => {
            let Some(fp) = input["filePath"]
                .as_str()
                .or_else(|| input["file_path"].as_str())
                .or_else(|| input["path"].as_str())
            else {
                return;
            };
            let Some(rel) = relative_to_root(root, fp, Some(session_dir)) else {
                return;
            };
            let kind = if is_error {
                AgentEventKind::Error
            } else {
                AgentEventKind::Create
            };
            let lines_added = input["content"].as_str().map(count_lines);
            out.push(NewAgentEvent {
                ts_ms,
                kind: kind.as_str().to_string(),
                file_path: Some(rel),
                tool_name: tool_name.to_string(),
                summary: None,
                lines_added,
                lines_removed: None,
            });
        }
        "delete" => {
            let Some(fp) = input["filePath"]
                .as_str()
                .or_else(|| input["file_path"].as_str())
                .or_else(|| input["path"].as_str())
            else {
                return;
            };
            let Some(rel) = relative_to_root(root, fp, Some(session_dir)) else {
                return;
            };
            let kind = if is_error {
                AgentEventKind::Error
            } else {
                AgentEventKind::Delete
            };
            out.push(NewAgentEvent {
                ts_ms,
                kind: kind.as_str().to_string(),
                file_path: Some(rel),
                tool_name: tool_name.to_string(),
                summary: None,
                lines_added: None,
                lines_removed: None,
            });
        }
        "grep" | "glob" => {
            let file_path = if let Some(raw) = input["path"].as_str() {
                if let Some(rel) = relative_to_root(root, raw, Some(session_dir)) {
                    Some(rel)
                } else if path_matches_root(root, Path::new(raw)) {
                    None
                } else {
                    return;
                }
            } else if session_in_root {
                None
            } else {
                return;
            };
            let kind = if is_error {
                AgentEventKind::Error
            } else {
                AgentEventKind::Search
            };
            let summary = input["pattern"]
                .as_str()
                .map(redact_and_cap_summary)
                .filter(|s| !s.is_empty());
            out.push(NewAgentEvent {
                ts_ms,
                kind: kind.as_str().to_string(),
                file_path,
                tool_name: tool_name.to_string(),
                summary,
                lines_added: None,
                lines_removed: None,
            });
        }
        "bash" => {
            if !session_in_root {
                return;
            }
            let kind = if is_error {
                AgentEventKind::Error
            } else {
                AgentEventKind::Command
            };
            let summary = input["command"]
                .as_str()
                .map(redact_and_cap_summary)
                .filter(|s| !s.is_empty());
            out.push(NewAgentEvent {
                ts_ms,
                kind: kind.as_str().to_string(),
                file_path: None,
                tool_name: tool_name.to_string(),
                summary,
                lines_added: None,
                lines_removed: None,
            });
        }
        "task" => {
            if !session_in_root {
                return;
            }
            let summary = input["description"]
                .as_str()
                .or_else(|| input["prompt"].as_str())
                .map(redact_and_cap_summary)
                .filter(|s| !s.is_empty());
            out.push(NewAgentEvent {
                ts_ms,
                kind: AgentEventKind::Subagent.as_str().to_string(),
                file_path: None,
                tool_name: tool_name.to_string(),
                summary,
                lines_added: None,
                lines_removed: None,
            });
        }
        _ => {}
    }
}

pub fn poll_opencode_db(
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

    let Ok(conn) = Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    ) else {
        return output;
    };
    let _ = conn.busy_timeout(Duration::from_millis(500));

    let window_cutoff_ms = now_ms.saturating_sub(SESSION_WINDOW_MS);

    let sessions: HashMap<String, OpenCodeSessionRow> = {
        let Ok(mut stmt) = conn.prepare(
            "SELECT s.id, s.parent_id, COALESCE(NULLIF(s.directory, ''), p.worktree, ''), \
                    s.time_created, s.time_updated \
               FROM session s \
          LEFT JOIN project p ON s.project_id = p.id",
        ) else {
            return output;
        };
        let Ok(rows) = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<String>>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, i64>(3)?,
                r.get::<_, i64>(4)?,
            ))
        }) else {
            return output;
        };
        let mut map = HashMap::new();
        for row in rows.flatten() {
            let (id, parent_id, dir_str, created, updated) = row;
            if dir_str.is_empty() {
                continue;
            }
            let updated_ms = normalize_ts_ms(updated);
            if enforce_window && updated_ms < window_cutoff_ms {
                continue;
            }
            let dir = PathBuf::from(&dir_str);
            if !paths_overlap(&dir, root) {
                continue;
            }
            map.insert(
                id,
                OpenCodeSessionRow {
                    parent_id,
                    directory: dir,
                    time_created: normalize_ts_ms(created),
                    time_updated: updated_ms,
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
            "SELECT rowid, session_id, time_created, data \
               FROM part \
              WHERE rowid > ?1 \
              ORDER BY rowid ASC",
        ) else {
            return output;
        };
        let Ok(rows) = stmt.query_map(params![start_rowid], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, String>(3)?,
            ))
        }) else {
            return output;
        };
        for row in rows.flatten() {
            let (rowid, sid, time_created, raw_data) = row;
            if rowid > max_rowid {
                max_rowid = rowid;
            }
            let Some(sess) = sessions.get(&sid) else {
                continue;
            };
            let Ok(data) = serde_json::from_str::<Value>(&raw_data) else {
                continue;
            };
            let ts_ms = normalize_ts_ms(time_created);
            let bucket = events_by_session.entry(sid).or_default();
            parse_part_data(&data, ts_ms, root, &sess.directory, bucket);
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
            let parent_session_id = sess
                .parent_id
                .as_deref()
                .map(|p| make_session_id(Some(pid), AGENT_ID, p));
            let last_ts = events
                .iter()
                .map(|e| e.ts_ms)
                .max()
                .unwrap_or(sess.time_updated)
                .max(sess.time_updated);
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
                parent_session_id,
                source_path: Some(source_key.clone()),
                started_at_ms: sess.time_created,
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
            if events
                .iter()
                .any(|e| AgentEventKind::from_str_lossy(&e.kind).is_file_edit())
            {
                output.produced_new_edits = true;
            }
            let Some(sess) = sessions.get(&ext_id) else {
                continue;
            };
            let composite_id = make_session_id(None, AGENT_ID, &ext_id);
            let parent_session_id = sess
                .parent_id
                .as_deref()
                .map(|p| make_session_id(None, AGENT_ID, p));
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
            output.ephemeral_sessions.push(build_session_from_events(
                AGENT_ID.to_string(),
                composite_id,
                parent_session_id,
                sess.time_updated,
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
            return poll_opencode_db(&candidate, project_id, root, cursors, now_ms, true);
        }
    }
    ProviderPollOutput::default()
}
