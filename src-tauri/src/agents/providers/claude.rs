//! Claude Code transcript provider (`~/.claude/projects/<folder>/`).
//!
//! Scans top-level `*.jsonl` sessions AND depth-2 subagent transcripts under
//! `<session-id>/subagents/agent-*.jsonl`, setting `parentSessionId` from `<session-id>`.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::agents::providers::shell::{command_event, ShellCall};
use crate::agents::providers::{
    count_lines, file_idle_duration, path_matches_root, push_file_session_poll,
    read_incremental_lines, redact_and_cap_summary, relative_to_root, session_stem,
    ProviderPollOutput, SESSION_WINDOW,
};
use crate::agents::turn::TurnReader;
use crate::agents::types::{parse_ts_ms, AgentEventKind};
use crate::analysis::db::{AgentCursorRecord, NewAgentEvent};

pub const AGENT_ID: &str = "claude";

/// The records that matter here; the rest of a transcript is not worth parsing.
const RECORDS: [&str; 4] =
    [r#""tool_use""#, r#""type":"assistant""#, r#""type":"user""#, r#""type":"system""#];

/// Claude Code names a project's transcript folder after its working directory,
/// with every character other than an ASCII letter or digit replaced by `-`.
pub fn claude_folder_name(path: &Path) -> String {
    path.to_string_lossy()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect()
}

pub fn default_projects_dir() -> Option<PathBuf> {
    if let Ok(dir) = std::env::var("CLAUDE_CONFIG_DIR") {
        let trimmed = dir.trim();
        if !trimmed.is_empty() {
            return Some(PathBuf::from(trimmed).join("projects"));
        }
    }
    dirs::home_dir().map(|home| home.join(".claude").join("projects"))
}

struct DiscoveredClaudeFile {
    path: PathBuf,
    external_id: String,
    parent_external_id: Option<String>,
    /// True when the project folder matches `root` itself or a subfolder inside `root`.
    folder_inside_root: bool,
}

fn discover_transcripts(
    projects_dir: &Path,
    root: &Path,
    enforce_window: bool,
) -> Vec<DiscoveredClaudeFile> {
    let root_folder = claude_folder_name(root);
    let mut found = Vec::new();
    let Ok(entries) = fs::read_dir(projects_dir) else {
        return found;
    };

    for entry in entries.flatten() {
        let folder_path = entry.path();
        if !folder_path.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if !root_folder.starts_with(&name) && !name.starts_with(&root_folder) {
            continue;
        }
        let folder_inside_root = name.starts_with(&root_folder);

        let Ok(children) = fs::read_dir(&folder_path) else {
            continue;
        };
        for child in children.flatten() {
            let child_path = child.path();
            let Ok(meta) = child.metadata() else {
                continue;
            };
            if meta.is_file() && child_path.extension().is_some_and(|ext| ext == "jsonl") {
                if !enforce_window || file_idle_duration(&meta) <= SESSION_WINDOW {
                    found.push(DiscoveredClaudeFile {
                        external_id: session_stem(&child_path),
                        parent_external_id: None,
                        path: child_path,
                        folder_inside_root,
                    });
                }
            } else if meta.is_dir() {
                // Depth 2: `<session-id>/subagents/agent-*.jsonl`
                let parent_id = child.file_name().to_string_lossy().into_owned();
                let subagents_dir = child_path.join("subagents");
                let Ok(sub_entries) = fs::read_dir(&subagents_dir) else {
                    continue;
                };
                for sub in sub_entries.flatten() {
                    let sub_path = sub.path();
                    let Ok(sub_meta) = sub.metadata() else {
                        continue;
                    };
                    if !sub_meta.is_file() {
                        continue;
                    }
                    let fname = sub.file_name().to_string_lossy().into_owned();
                    if fname.starts_with("agent-")
                        && fname.ends_with(".jsonl")
                        && (!enforce_window || file_idle_duration(&sub_meta) <= SESSION_WINDOW)
                    {
                        found.push(DiscoveredClaudeFile {
                            external_id: session_stem(&sub_path),
                            parent_external_id: Some(parent_id.clone()),
                            path: sub_path,
                            folder_inside_root,
                        });
                    }
                }
            }
        }
    }

    found
}

/// Moves the turn on with one record. Results come as user records, one per call.
fn follow_turn(record: &Value, ts_ms: i64, turn: &mut TurnReader) {
    let message = &record["message"];
    match record["type"].as_str() {
        Some("user") if record["isMeta"] != true => {
            if let Some(text) = message["content"].as_str() {
                return user_text(text, ts_ms, turn);
            }
            for item in message["content"].as_array().into_iter().flatten() {
                if item["type"] == "tool_result" {
                    let id = item["tool_use_id"].as_str().unwrap_or_default();
                    turn.result(id, item["is_error"] == true, ts_ms);
                } else if let Some(text) = item["text"].as_str() {
                    user_text(text, ts_ms, turn);
                }
            }
        }
        Some("assistant") => {
            for item in message["content"].as_array().into_iter().flatten() {
                match (item["type"].as_str(), item["id"].as_str(), item["name"].as_str()) {
                    (Some("tool_use"), Some(id), Some(name)) => turn.call(id, name, ts_ms),
                    _ => turn.think(ts_ms),
                }
            }
            if matches!(message["stop_reason"].as_str(), Some("end_turn" | "stop_sequence" | "refusal")) {
                turn.end(ts_ms);
            }
        }
        // Older versions leave `stop_reason` empty and only write this at the end.
        Some("system") if matches!(record["subtype"].as_str(), Some("turn_duration" | "stop_hook_summary")) => {
            turn.end(ts_ms);
        }
        _ => {}
    }
}

fn user_text(text: &str, ts_ms: i64, turn: &mut TurnReader) {
    if text.starts_with("[Request interrupted") {
        turn.end(ts_ms);
    } else if !text.starts_with('<') {
        // Text in angle brackets is written by the app: command output, notices.
        turn.start(ts_ms);
    }
}

fn parse_claude_line(
    line: &str,
    root: &Path,
    folder_inside_root: bool,
    fallback_ts_ms: i64,
    turn: &mut TurnReader,
    out: &mut Vec<NewAgentEvent>,
) {
    if !RECORDS.iter().any(|kind| line.contains(kind)) {
        return;
    }
    let Ok(record) = serde_json::from_str::<Value>(line) else {
        return;
    };
    // Newer versions also log whole requests, which repeat the messages before them.
    if record["type"] == "api-request-blob" {
        return;
    }

    let ts_ms = record["timestamp"]
        .as_str()
        .and_then(parse_ts_ms)
        .unwrap_or(fallback_ts_ms);
    follow_turn(&record, ts_ms, turn);
    let record_cwd = record["cwd"].as_str().map(PathBuf::from);
    let session_in_root = folder_inside_root
        || record_cwd
            .as_deref()
            .is_some_and(|cwd| path_matches_root(root, cwd));

    let Some(content) = record["message"]["content"].as_array() else {
        return;
    };

    for item in content {
        if item["type"] != "tool_use" {
            continue;
        }
        let Some(tool_name) = item["name"].as_str() else {
            continue;
        };
        let input = &item["input"];

        match tool_name {
            "Read" => {
                let Some(file) = input["file_path"].as_str() else {
                    continue;
                };
                let Some(rel) = relative_to_root(root, file, record_cwd.as_deref()) else {
                    continue;
                };
                out.push(NewAgentEvent {
                    ts_ms,
                    kind: AgentEventKind::Read.as_str().to_string(),
                    file_path: Some(rel),
                    tool_name: tool_name.to_string(),
                    summary: None,
                    lines_added: None,
                    lines_removed: None,
                });
            }
            "Edit" => {
                let Some(file) = input["file_path"].as_str() else {
                    continue;
                };
                let Some(rel) = relative_to_root(root, file, record_cwd.as_deref()) else {
                    continue;
                };
                let lines_added = input["new_string"].as_str().map(count_lines);
                let lines_removed = input["old_string"].as_str().map(count_lines);
                out.push(NewAgentEvent {
                    ts_ms,
                    kind: AgentEventKind::Edit.as_str().to_string(),
                    file_path: Some(rel),
                    tool_name: tool_name.to_string(),
                    summary: None,
                    lines_added,
                    lines_removed,
                });
            }
            "Write" => {
                let Some(file) = input["file_path"].as_str() else {
                    continue;
                };
                let Some(rel) = relative_to_root(root, file, record_cwd.as_deref()) else {
                    continue;
                };
                let lines_added = input["content"].as_str().map(count_lines);
                out.push(NewAgentEvent {
                    ts_ms,
                    kind: AgentEventKind::Create.as_str().to_string(),
                    file_path: Some(rel),
                    tool_name: tool_name.to_string(),
                    summary: None,
                    lines_added,
                    lines_removed: None,
                });
            }
            "MultiEdit" => {
                let Some(file) = input["file_path"].as_str() else {
                    continue;
                };
                let Some(rel) = relative_to_root(root, file, record_cwd.as_deref()) else {
                    continue;
                };
                let (added, removed) = input["edits"]
                    .as_array()
                    .map(|edits| {
                        edits.iter().fold((0i64, 0i64), |(a, r), e| {
                            (
                                a + e["new_string"].as_str().map(count_lines).unwrap_or(0),
                                r + e["old_string"].as_str().map(count_lines).unwrap_or(0),
                            )
                        })
                    })
                    .unwrap_or((0, 0));
                out.push(NewAgentEvent {
                    ts_ms,
                    kind: AgentEventKind::Edit.as_str().to_string(),
                    file_path: Some(rel),
                    tool_name: tool_name.to_string(),
                    summary: None,
                    lines_added: (added > 0).then_some(added),
                    lines_removed: (removed > 0).then_some(removed),
                });
            }
            "NotebookEdit" => {
                let Some(file) = input["notebook_path"]
                    .as_str()
                    .or_else(|| input["file_path"].as_str())
                else {
                    continue;
                };
                let Some(rel) = relative_to_root(root, file, record_cwd.as_deref()) else {
                    continue;
                };
                let lines_added = input["new_source"].as_str().map(count_lines);
                out.push(NewAgentEvent {
                    ts_ms,
                    kind: AgentEventKind::Edit.as_str().to_string(),
                    file_path: Some(rel),
                    tool_name: tool_name.to_string(),
                    summary: None,
                    lines_added,
                    lines_removed: None,
                });
            }
            "Grep" | "Glob" => {
                let file_path = if let Some(raw_path) = input["path"].as_str() {
                    if let Some(rel) = relative_to_root(root, raw_path, record_cwd.as_deref()) {
                        Some(rel)
                    } else if path_matches_root(root, Path::new(raw_path)) {
                        None
                    } else {
                        // Explicitly targets another directory outside this project.
                        continue;
                    }
                } else if session_in_root {
                    None
                } else {
                    continue;
                };
                let summary = input["pattern"]
                    .as_str()
                    .map(redact_and_cap_summary)
                    .filter(|s| !s.is_empty());
                out.push(NewAgentEvent {
                    ts_ms,
                    kind: AgentEventKind::Search.as_str().to_string(),
                    file_path,
                    tool_name: tool_name.to_string(),
                    summary,
                    lines_added: None,
                    lines_removed: None,
                });
            }
            "Bash" => {
                let call = ShellCall {
                    tool_name,
                    command: input["command"].as_str().unwrap_or_default(),
                    purpose: input["description"].as_str(),
                    failed: false,
                };
                out.extend(command_event(call, ts_ms, root, record_cwd.as_deref(), session_in_root));
            }
            "Agent" | "Task" => {
                if !session_in_root {
                    continue;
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
}

pub fn poll_claude_dir(
    projects_dir: &Path,
    project_id: Option<&str>,
    root: &Path,
    cursors: &HashMap<String, AgentCursorRecord>,
    now_ms: i64,
    enforce_window: bool,
) -> ProviderPollOutput {
    let mut output = ProviderPollOutput::default();
    let files = discover_transcripts(projects_dir, root, enforce_window);

    for file in files {
        let key = file.path.to_string_lossy().into_owned();
        let existing = cursors.get(&key);
        let Some(mut read) = read_incremental_lines(&file.path, existing) else {
            continue;
        };
        if !read.reset && read.lines.is_empty() && !read.cursor_dirty {
            continue;
        }
        let mut events = Vec::new();
        for line in &read.lines {
            parse_claude_line(
                line,
                root,
                file.folder_inside_root,
                read.mtime_ms,
                &mut read.turn,
                &mut events,
            );
        }
        push_file_session_poll(
            &mut output,
            project_id,
            AGENT_ID,
            &file.external_id,
            file.parent_external_id.as_deref(),
            &file.path,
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
    let Some(dir) = default_projects_dir() else {
        return ProviderPollOutput::default();
    };
    poll_claude_dir(&dir, project_id, root, cursors, now_ms, true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_logged_request_does_not_repeat_the_steps_in_it() {
        let message = serde_json::json!({"role": "assistant", "content": [
            {"type": "tool_use", "id": "a", "name": "Bash", "input": {"command": "cd /x; ls", "description": "List files"}}
        ]});
        let mut events = Vec::new();
        for kind in ["assistant", "api-request-blob"] {
            let line = serde_json::json!({"type": kind, "message": message}).to_string();
            parse_claude_line(&line, Path::new("/work/shop"), true, 1, &mut TurnReader::default(), &mut events);
        }
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].summary.as_deref(), Some("List files"));
    }
}
