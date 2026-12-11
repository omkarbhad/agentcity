//! Gemini CLI transcript provider (`~/.gemini/tmp/<workspace>/chats/session-*.json` and `*.jsonl`).

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::agents::providers::{
    count_lines, file_identity, file_idle_duration, file_mtime_ms, path_matches_root,
    paths_overlap, push_file_session_poll, read_incremental_lines, redact_and_cap_summary,
    relative_to_root, session_stem, IncrementalRead, ProviderPollOutput, SESSION_WINDOW,
};
use crate::agents::types::{parse_ts_ms, AgentEventKind};
use crate::analysis::db::{AgentCursorRecord, NewAgentEvent};

pub const AGENT_ID: &str = "gemini-cli";

pub fn default_tmp_dir() -> Option<PathBuf> {
    if let Ok(dir) = std::env::var("GEMINI_DATA_DIR") {
        let trimmed = dir.trim();
        if !trimmed.is_empty() {
            let base = PathBuf::from(trimmed);
            let tmp = base.join("tmp");
            return Some(if tmp.is_dir() { tmp } else { base });
        }
    }
    dirs::home_dir().map(|home| home.join(".gemini").join("tmp"))
}

fn parse_tool_call(
    call: &Value,
    root: &Path,
    workspace_cwd: Option<&Path>,
    fallback_ts_ms: i64,
    out: &mut Vec<NewAgentEvent>,
) {
    let Some(tool_name) = call["name"].as_str() else {
        return;
    };
    let args = &call["args"];
    let ts_ms = call["timestamp"]
        .as_str()
        .and_then(parse_ts_ms)
        .unwrap_or(fallback_ts_ms);
    let is_error = call["status"].as_str() == Some("error");
    let session_in_root = workspace_cwd.is_some_and(|cwd| path_matches_root(root, cwd));

    match tool_name {
        "read_file" | "read_many_files" => {
            let Some(fp) = args["file_path"]
                .as_str()
                .or_else(|| args["absolute_path"].as_str())
                .or_else(|| args["path"].as_str())
            else {
                return;
            };
            let Some(rel) = relative_to_root(root, fp, workspace_cwd) else {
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
        "replace" | "edit_file" => {
            let Some(fp) = args["file_path"]
                .as_str()
                .or_else(|| args["absolute_path"].as_str())
                .or_else(|| args["path"].as_str())
            else {
                return;
            };
            let Some(rel) = relative_to_root(root, fp, workspace_cwd) else {
                return;
            };
            let kind = if is_error {
                AgentEventKind::Error
            } else {
                AgentEventKind::Edit
            };
            let lines_added = args["new_string"].as_str().map(count_lines);
            let lines_removed = args["old_string"].as_str().map(count_lines);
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
        "write_file" => {
            let Some(fp) = args["file_path"]
                .as_str()
                .or_else(|| args["absolute_path"].as_str())
                .or_else(|| args["path"].as_str())
            else {
                return;
            };
            let Some(rel) = relative_to_root(root, fp, workspace_cwd) else {
                return;
            };
            let kind = if is_error {
                AgentEventKind::Error
            } else {
                AgentEventKind::Create
            };
            let lines_added = args["content"].as_str().map(count_lines);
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
        "delete_file" => {
            let Some(fp) = args["file_path"]
                .as_str()
                .or_else(|| args["absolute_path"].as_str())
                .or_else(|| args["path"].as_str())
            else {
                return;
            };
            let Some(rel) = relative_to_root(root, fp, workspace_cwd) else {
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
        "grep_search" | "glob" | "list_directory" => {
            let raw_path = args["path"]
                .as_str()
                .or_else(|| args["dir_path"].as_str());
            let file_path = if let Some(p) = raw_path {
                if let Some(rel) = relative_to_root(root, p, workspace_cwd) {
                    Some(rel)
                } else if path_matches_root(root, Path::new(p)) {
                    None
                } else {
                    return;
                }
            } else if session_in_root {
                None
            } else {
                return;
            };
            let summary = args["pattern"]
                .as_str()
                .or_else(|| args["query"].as_str())
                .map(redact_and_cap_summary)
                .filter(|s| !s.is_empty());
            let kind = if is_error {
                AgentEventKind::Error
            } else {
                AgentEventKind::Search
            };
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
        "run_shell_command" => {
            if !session_in_root {
                return;
            }
            let summary = args["command"]
                .as_str()
                .map(redact_and_cap_summary)
                .filter(|s| !s.is_empty());
            let kind = if is_error {
                AgentEventKind::Error
            } else {
                AgentEventKind::Command
            };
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
        _ => {}
    }
}

fn poll_json_session_file(
    path: &Path,
    project_id: Option<&str>,
    root: &Path,
    workspace_cwd: Option<&Path>,
    cursors: &HashMap<String, AgentCursorRecord>,
    now_ms: i64,
    enforce_window: bool,
    output: &mut ProviderPollOutput,
) {
    let Ok(meta) = fs::metadata(path) else {
        return;
    };
    if !meta.is_file() {
        return;
    }
    if enforce_window && file_idle_duration(&meta) > SESSION_WINDOW {
        return;
    }

    let file_size = meta.len();
    let file_id = file_identity(&meta);
    let mtime_ms = file_mtime_ms(&meta);
    let key = path.to_string_lossy().into_owned();
    let existing = cursors.get(&key);

    // Whole-file JSON is rewritten in place by Gemini CLI; skip if size + mtime + file_id match.
    if let Some(c) = existing {
        if c.file_size == file_size && c.mtime_ms == mtime_ms && c.file_id == file_id {
            return;
        }
    }

    let Ok(raw) = fs::read_to_string(path) else {
        return;
    };
    let Ok(doc) = serde_json::from_str::<Value>(&raw) else {
        return;
    };

    let external_id = doc["sessionId"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| session_stem(path));

    let mut events = Vec::new();
    if let Some(messages) = doc["messages"].as_array() {
        for msg in messages {
            let msg_ts = msg["timestamp"]
                .as_str()
                .and_then(parse_ts_ms)
                .unwrap_or(mtime_ms);
            let calls = msg["toolCalls"]
                .as_array()
                .or_else(|| msg["tool_calls"].as_array());
            if let Some(calls) = calls {
                for call in calls {
                    parse_tool_call(call, root, workspace_cwd, msg_ts, &mut events);
                }
            }
        }
    }

    let read = IncrementalRead {
        // Re-parsing a rewritten JSON file resets the session to avoid duplicating events.
        reset: existing.is_some(),
        lines: Vec::new(),
        new_offset: file_size,
        file_size,
        file_id,
        mtime_ms,
        cursor_dirty: true,
    };

    if events.is_empty() && !read.reset {
        return;
    }

    push_file_session_poll(
        output,
        project_id,
        AGENT_ID,
        &external_id,
        None,
        path,
        &read,
        events,
        now_ms,
    );
}

fn poll_jsonl_session_file(
    path: &Path,
    project_id: Option<&str>,
    root: &Path,
    workspace_cwd: Option<&Path>,
    cursors: &HashMap<String, AgentCursorRecord>,
    now_ms: i64,
    enforce_window: bool,
    output: &mut ProviderPollOutput,
) {
    let Ok(meta) = fs::metadata(path) else {
        return;
    };
    if !meta.is_file() || (enforce_window && file_idle_duration(&meta) > SESSION_WINDOW) {
        return;
    }
    let key = path.to_string_lossy().into_owned();
    let Some(read) = read_incremental_lines(path, cursors.get(&key)) else {
        return;
    };
    if !read.reset && read.lines.is_empty() && !read.cursor_dirty {
        return;
    }
    let mut events = Vec::new();
    for line in &read.lines {
        let Ok(rec) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        let ts_ms = rec["timestamp"]
            .as_str()
            .and_then(parse_ts_ms)
            .unwrap_or(read.mtime_ms);
        if let Some(calls) = rec["toolCalls"]
            .as_array()
            .or_else(|| rec["tool_calls"].as_array())
        {
            for call in calls {
                parse_tool_call(call, root, workspace_cwd, ts_ms, &mut events);
            }
        } else if rec["name"].is_string() && rec["args"].is_object() {
            parse_tool_call(&rec, root, workspace_cwd, ts_ms, &mut events);
        }
    }
    if events.is_empty() && !read.reset {
        return;
    }
    push_file_session_poll(
        output,
        project_id,
        AGENT_ID,
        &session_stem(path),
        None,
        path,
        &read,
        events,
        now_ms,
    );
}

pub fn poll_gemini_cli_dir(
    tmp_dir: &Path,
    project_id: Option<&str>,
    root: &Path,
    cursors: &HashMap<String, AgentCursorRecord>,
    now_ms: i64,
    enforce_window: bool,
) -> ProviderPollOutput {
    let mut output = ProviderPollOutput::default();
    let Ok(workspaces) = fs::read_dir(tmp_dir) else {
        return output;
    };

    for ws_entry in workspaces.flatten() {
        let ws_dir = ws_entry.path();
        if !ws_dir.is_dir() {
            continue;
        }
        let project_root_file = ws_dir.join(".project_root");
        let workspace_cwd = fs::read_to_string(&project_root_file)
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .map(PathBuf::from);

        if let Some(ref cwd) = workspace_cwd {
            if !paths_overlap(cwd, root) {
                continue;
            }
        }

        let scan_dirs = [ws_dir.join("chats"), ws_dir.clone()];
        for dir in scan_dirs {
            let Ok(entries) = fs::read_dir(&dir) else {
                continue;
            };
            for entry in entries.flatten() {
                let path = entry.path();
                if !path.is_file() {
                    continue;
                }
                match path.extension().and_then(|e| e.to_str()) {
                    Some("json") => poll_json_session_file(
                        &path,
                        project_id,
                        root,
                        workspace_cwd.as_deref(),
                        cursors,
                        now_ms,
                        enforce_window,
                        &mut output,
                    ),
                    Some("jsonl") => poll_jsonl_session_file(
                        &path,
                        project_id,
                        root,
                        workspace_cwd.as_deref(),
                        cursors,
                        now_ms,
                        enforce_window,
                        &mut output,
                    ),
                    _ => {}
                }
            }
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
    let Some(dir) = default_tmp_dir() else {
        return ProviderPollOutput::default();
    };
    poll_gemini_cli_dir(&dir, project_id, root, cursors, now_ms, true)
}
