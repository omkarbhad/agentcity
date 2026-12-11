//! GitHub Copilot CLI provider (`~/.copilot/session-state/<session-id>/events.jsonl`).

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::agents::providers::{
    file_idle_duration, map_generic_tool_call, normalize_ts_ms, path_matches_root, paths_overlap,
    push_file_session_poll, read_incremental_lines, ProviderPollOutput, SESSION_WINDOW,
};
use crate::agents::types::parse_ts_ms;
use crate::analysis::db::{AgentCursorRecord, NewAgentEvent};

pub const AGENT_ID: &str = "copilot";

pub fn default_session_state_dir() -> Option<PathBuf> {
    if let Ok(dir) = std::env::var("COPILOT_SESSION_DIR") {
        let trimmed = dir.trim();
        if !trimmed.is_empty() {
            return Some(PathBuf::from(trimmed));
        }
    }
    dirs::home_dir().map(|home| home.join(".copilot").join("session-state"))
}

fn read_session_cwd_from_head(events_path: &Path) -> Option<PathBuf> {
    let mut file = File::open(events_path).ok()?;
    let mut head = vec![0u8; 32 * 1024];
    let n = file.read(&mut head).ok()?;
    let text = String::from_utf8_lossy(&head[..n]);
    for line in text.lines().take(10) {
        let Ok(rec) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        if let Some(cwd) = rec["data"]["cwd"]
            .as_str()
            .or_else(|| rec["data"]["workspacePath"].as_str())
            .or_else(|| rec["cwd"].as_str())
            .filter(|s| !s.trim().is_empty())
        {
            return Some(PathBuf::from(cwd));
        }
    }
    None
}

fn parse_copilot_line(
    line: &str,
    root: &Path,
    session_cwd: &mut Option<PathBuf>,
    fallback_ts_ms: i64,
    out: &mut Vec<NewAgentEvent>,
) {
    let Ok(rec) = serde_json::from_str::<Value>(line) else {
        return;
    };

    if let Some(cwd) = rec["data"]["cwd"]
        .as_str()
        .or_else(|| rec["data"]["workspacePath"].as_str())
        .or_else(|| rec["cwd"].as_str())
        .filter(|s| !s.trim().is_empty())
    {
        *session_cwd = Some(PathBuf::from(cwd));
    }

    let event_type = rec["type"].as_str().unwrap_or_default();
    if !matches!(
        event_type,
        "tool.execution_start" | "tool.call" | "tool_use" | "assistant.tool_call"
    ) && rec["toolName"].is_null()
        && rec["data"]["toolName"].is_null()
    {
        return;
    }

    let ts_ms = rec["timestamp"]
        .as_str()
        .and_then(parse_ts_ms)
        .or_else(|| rec["timestamp"].as_i64().map(normalize_ts_ms))
        .or_else(|| rec["tsMs"].as_i64().map(normalize_ts_ms))
        .unwrap_or(fallback_ts_ms);

    let data = if rec["data"].is_object() {
        &rec["data"]
    } else {
        &rec
    };

    let Some(tool_name) = data["toolName"]
        .as_str()
        .or_else(|| data["name"].as_str())
        .or_else(|| data["tool"].as_str())
    else {
        return;
    };

    let args = if data["arguments"].is_object() {
        data["arguments"].clone()
    } else if let Some(raw) = data["arguments"].as_str() {
        serde_json::from_str::<Value>(raw).unwrap_or(Value::Null)
    } else if data["input"].is_object() {
        data["input"].clone()
    } else {
        data.clone()
    };

    let session_in_root = session_cwd
        .as_deref()
        .is_some_and(|c| path_matches_root(root, c));
    let is_error = data["status"].as_str() == Some("error") || event_type.contains("error");

    if let Some(ev) = map_generic_tool_call(
        tool_name,
        &args,
        ts_ms,
        root,
        session_cwd.as_deref(),
        session_in_root,
        is_error,
    ) {
        out.push(ev);
    }
}

pub fn poll_copilot_dir(
    session_state_dir: &Path,
    project_id: Option<&str>,
    root: &Path,
    cursors: &HashMap<String, AgentCursorRecord>,
    now_ms: i64,
    enforce_window: bool,
) -> ProviderPollOutput {
    let mut output = ProviderPollOutput::default();
    let Ok(entries) = fs::read_dir(session_state_dir) else {
        return output;
    };

    for entry in entries.flatten() {
        let sess_dir = entry.path();
        if !sess_dir.is_dir() {
            continue;
        }
        let events_path = sess_dir.join("events.jsonl");
        let Ok(meta) = fs::metadata(&events_path) else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        if enforce_window && file_idle_duration(&meta) > SESSION_WINDOW {
            continue;
        }

        let mut session_cwd = read_session_cwd_from_head(&events_path);
        if let Some(ref cwd) = session_cwd {
            if !paths_overlap(cwd, root) {
                continue;
            }
        }

        let session_id = entry.file_name().to_string_lossy().into_owned();
        let key = events_path.to_string_lossy().into_owned();
        let Some(read) = read_incremental_lines(&events_path, cursors.get(&key)) else {
            continue;
        };
        if !read.reset && read.lines.is_empty() && !read.cursor_dirty {
            continue;
        }

        let mut events = Vec::new();
        for line in &read.lines {
            parse_copilot_line(line, root, &mut session_cwd, read.mtime_ms, &mut events);
        }

        if events.is_empty() && !read.reset && session_cwd.is_none() {
            continue;
        }

        push_file_session_poll(
            &mut output,
            project_id,
            AGENT_ID,
            &session_id,
            None,
            &events_path,
            &read,
            events,
            now_ms,
        );
    }

    output
}

pub fn poll_default(
    project_id: Option<&str>,
    root: &Path,
    cursors: &HashMap<String, AgentCursorRecord>,
    now_ms: i64,
) -> ProviderPollOutput {
    let Some(dir) = default_session_state_dir() else {
        return ProviderPollOutput::default();
    };
    poll_copilot_dir(&dir, project_id, root, cursors, now_ms, true)
}

pub fn discover(root: Option<&Path>) -> (Vec<String>, usize, usize) {
    let mut detected = Vec::new();
    let mut total = 0usize;
    let mut project = 0usize;
    if let Some(dir) = default_session_state_dir() {
        if dir.is_dir() {
            detected.push(dir.to_string_lossy().into_owned());
            if let Ok(entries) = fs::read_dir(&dir) {
                for entry in entries.flatten() {
                    let events_path = entry.path().join("events.jsonl");
                    if !events_path.is_file() {
                        continue;
                    }
                    total += 1;
                    if let (Some(r), Some(cwd)) = (root, read_session_cwd_from_head(&events_path)) {
                        if paths_overlap(&cwd, r) {
                            project += 1;
                        }
                    }
                }
            }
        }
    }
    (detected, total, project)
}
