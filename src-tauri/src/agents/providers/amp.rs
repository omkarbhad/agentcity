//! Sourcegraph Amp provider (`~/.local/share/amp/threads/T-*.json`).
//! Env override: `AMP_THREADS_DIR`.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::agents::providers::{
    decode_file_uri, file_identity, file_idle_duration, file_mtime_ms, map_generic_tool_call,
    normalize_ts_ms, path_matches_root, paths_overlap, push_file_session_poll, session_stem,
    IncrementalRead, ProviderPollOutput, SESSION_WINDOW,
};
use crate::agents::types::parse_ts_ms;
use crate::analysis::db::AgentCursorRecord;

pub const AGENT_ID: &str = "amp";

pub fn default_threads_dir() -> Option<PathBuf> {
    if let Ok(dir) = std::env::var("AMP_THREADS_DIR") {
        let trimmed = dir.trim();
        if !trimmed.is_empty() {
            return Some(PathBuf::from(trimmed));
        }
    }
    if let Some(home) = dirs::home_dir() {
        let linux_style = home.join(".local/share/amp/threads");
        if linux_style.is_dir() {
            return Some(linux_style);
        }
        if let Some(data_local) = dirs::data_local_dir() {
            let local_style = data_local.join("amp/threads");
            if local_style.is_dir() {
                return Some(local_style);
            }
        }
        return Some(linux_style);
    }
    dirs::data_local_dir().map(|d| d.join("amp/threads"))
}

fn thread_workspace(doc: &Value) -> Option<PathBuf> {
    doc["env"]["initial"]["trees"]
        .as_array()
        .and_then(|arr| arr.first())
        .and_then(|t| t["uri"].as_str())
        .and_then(decode_file_uri)
        .or_else(|| doc["cwd"].as_str().map(PathBuf::from))
        .or_else(|| doc["workspace"].as_str().and_then(decode_file_uri))
}

pub fn poll_amp_dir(
    threads_dir: &Path,
    project_id: Option<&str>,
    root: &Path,
    cursors: &HashMap<String, AgentCursorRecord>,
    now_ms: i64,
    enforce_window: bool,
) -> ProviderPollOutput {
    let mut output = ProviderPollOutput::default();
    let Ok(entries) = fs::read_dir(threads_dir) else {
        return output;
    };

    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let fname = entry.file_name().to_string_lossy().into_owned();
        if !fname.starts_with("T-") || !fname.ends_with(".json") {
            continue;
        }
        if enforce_window && file_idle_duration(&meta) > SESSION_WINDOW {
            continue;
        }

        let file_size = meta.len();
        let file_id = file_identity(&meta);
        let mtime_ms = file_mtime_ms(&meta);
        let key = path.to_string_lossy().into_owned();
        let existing = cursors.get(&key);

        if let Some(c) = existing {
            if c.file_size == file_size && c.mtime_ms == mtime_ms && c.file_id == file_id {
                continue;
            }
        }

        let Ok(raw) = fs::read_to_string(&path) else {
            continue;
        };
        let Ok(doc) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };

        let ws = thread_workspace(&doc);
        if let Some(ref w) = ws {
            if !paths_overlap(w, root) {
                continue;
            }
        }
        let session_in_root = ws
            .as_deref()
            .is_some_and(|w| path_matches_root(root, w));

        let external_id = doc["id"]
            .as_str()
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| session_stem(&path));

        let mut events = Vec::new();
        if let Some(messages) = doc["messages"].as_array() {
            for msg in messages {
                let msg_ts = msg["timestamp"]
                    .as_i64()
                    .or_else(|| msg["created"].as_i64())
                    .map(normalize_ts_ms)
                    .or_else(|| msg["timestamp"].as_str().and_then(parse_ts_ms))
                    .unwrap_or(mtime_ms);
                if let Some(content) = msg["content"].as_array() {
                    for block in content {
                        if block["type"].as_str() != Some("tool_use") {
                            continue;
                        }
                        let Some(name) = block["name"].as_str() else {
                            continue;
                        };
                        let input = &block["input"];
                        if let Some(ev) = map_generic_tool_call(
                            name,
                            input,
                            msg_ts,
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

        if events.is_empty() && existing.is_none() {
            continue;
        }

        let read = IncrementalRead {
            reset: existing.is_some(),
            lines: Vec::new(),
            new_offset: file_size,
            file_size,
            file_id,
            mtime_ms,
            cursor_dirty: true,
            turn: Default::default(),
        };
        push_file_session_poll(
            &mut output,
            project_id,
            AGENT_ID,
            &external_id,
            None,
            &path,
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
    let Some(dir) = default_threads_dir() else {
        return ProviderPollOutput::default();
    };
    poll_amp_dir(&dir, project_id, root, cursors, now_ms, true)
}

pub fn discover(root: Option<&Path>) -> (Vec<String>, usize, usize) {
    let mut detected = Vec::new();
    let mut total = 0usize;
    let mut project = 0usize;
    if let Some(dir) = default_threads_dir() {
        if dir.is_dir() {
            detected.push(dir.to_string_lossy().into_owned());
            if let Ok(entries) = fs::read_dir(&dir) {
                for entry in entries.flatten() {
                    let fname = entry.file_name().to_string_lossy().into_owned();
                    if fname.starts_with("T-") && fname.ends_with(".json") && entry.path().is_file() {
                        total += 1;
                        if let Some(r) = root {
                            // Light check on first 4 KiB without parsing the full thread.
                            if let Ok(mut f) = fs::File::open(entry.path()) {
                                use std::io::Read;
                                let mut buf = vec![0u8; 4096];
                                if let Ok(n) = f.read(&mut buf) {
                                    let head = String::from_utf8_lossy(&buf[..n]);
                                    if head.contains(&*r.to_string_lossy()) {
                                        project += 1;
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    (detected, total, project)
}
