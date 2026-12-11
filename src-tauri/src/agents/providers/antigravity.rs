//! Antigravity transcript provider
//! (`~/.gemini/antigravity/brain/<conv-id>/.system_generated/logs/transcript.jsonl`).

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::agents::providers::{
    count_lines, file_idle_duration, path_matches_root, push_file_session_poll,
    read_incremental_lines, redact_and_cap_summary, relative_to_root, ProviderPollOutput,
    SESSION_WINDOW,
};
use crate::agents::types::{parse_ts_ms, AgentEventKind};
use crate::analysis::db::{AgentCursorRecord, NewAgentEvent};

pub const AGENT_ID: &str = "antigravity";

pub fn default_brain_dir() -> Option<PathBuf> {
    if let Ok(dir) = std::env::var("ANTIGRAVITY_BRAIN_DIR") {
        let trimmed = dir.trim();
        if !trimmed.is_empty() {
            return Some(PathBuf::from(trimmed));
        }
    }
    dirs::home_dir().map(|home| home.join(".gemini").join("antigravity").join("brain"))
}

/// Fast check on the leading bytes of a transcript to see if the conversation's
/// workspace header mentions `root` (so incremental command/subagent events also associate).
fn transcript_header_mentions_root(path: &Path, root_str: &str) -> bool {
    let Ok(mut file) = File::open(path) else {
        return false;
    };
    let mut head = vec![0u8; 32 * 1024];
    let Ok(n) = file.read(&mut head) else {
        return false;
    };
    let text = String::from_utf8_lossy(&head[..n]);
    text.contains(root_str)
}

fn parse_antigravity_line(
    line: &str,
    root: &Path,
    root_str: &str,
    fallback_ts_ms: i64,
    session_matched_root: &mut bool,
    out: &mut Vec<NewAgentEvent>,
) {
    let Ok(record) = serde_json::from_str::<Value>(line) else {
        return;
    };

    if !*session_matched_root {
        if let Some(content) = record["content"].as_str() {
            if content.contains(root_str) {
                *session_matched_root = true;
            }
        }
    }

    let Some(tool_calls) = record["tool_calls"].as_array() else {
        return;
    };
    let ts_ms = record["created_at"]
        .as_str()
        .and_then(parse_ts_ms)
        .unwrap_or(fallback_ts_ms);

    for call in tool_calls {
        let Some(tool_name) = call["name"].as_str() else {
            continue;
        };
        let args = &call["args"];

        match tool_name {
            "read_file" | "view_file" => {
                let Some(fp) = args["Path"]
                    .as_str()
                    .or_else(|| args["AbsolutePath"].as_str())
                    .or_else(|| args["file_path"].as_str())
                else {
                    continue;
                };
                let Some(rel) = relative_to_root(root, fp, None) else {
                    continue;
                };
                *session_matched_root = true;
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
            "edit_file" | "replace_file_content" | "multi_replace_file_content" => {
                let Some(fp) = args["Path"]
                    .as_str()
                    .or_else(|| args["TargetFile"].as_str())
                    .or_else(|| args["file_path"].as_str())
                else {
                    continue;
                };
                let Some(rel) = relative_to_root(root, fp, None) else {
                    continue;
                };
                *session_matched_root = true;
                let lines_added = args["Replacement"]
                    .as_str()
                    .or_else(|| args["ReplacementContent"].as_str())
                    .map(count_lines);
                let lines_removed = args["Target"]
                    .as_str()
                    .or_else(|| args["TargetContent"].as_str())
                    .map(count_lines);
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
            "write_file" | "write_to_file" => {
                let Some(fp) = args["Path"]
                    .as_str()
                    .or_else(|| args["TargetFile"].as_str())
                    .or_else(|| args["file_path"].as_str())
                else {
                    continue;
                };
                let Some(rel) = relative_to_root(root, fp, None) else {
                    continue;
                };
                *session_matched_root = true;
                let overwrite = args["Overwrite"].as_bool().unwrap_or(false);
                let kind = if overwrite {
                    AgentEventKind::Edit
                } else {
                    AgentEventKind::Create
                };
                let lines_added = args["Content"]
                    .as_str()
                    .or_else(|| args["CodeContent"].as_str())
                    .map(count_lines);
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
            "grep_search" | "find_by_name" => {
                let raw_path = args["SearchPath"]
                    .as_str()
                    .or_else(|| args["SearchDirectory"].as_str());
                let file_path = if let Some(p) = raw_path {
                    if let Some(rel) = relative_to_root(root, p, None) {
                        *session_matched_root = true;
                        Some(rel)
                    } else if path_matches_root(root, Path::new(p)) {
                        *session_matched_root = true;
                        None
                    } else {
                        continue;
                    }
                } else if *session_matched_root {
                    None
                } else {
                    continue;
                };
                let summary = args["Query"]
                    .as_str()
                    .or_else(|| args["Pattern"].as_str())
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
            "run_command" => {
                if !*session_matched_root {
                    continue;
                }
                let summary = args["CommandLine"]
                    .as_str()
                    .map(redact_and_cap_summary)
                    .filter(|s| !s.is_empty());
                out.push(NewAgentEvent {
                    ts_ms,
                    kind: AgentEventKind::Command.as_str().to_string(),
                    file_path: None,
                    tool_name: tool_name.to_string(),
                    summary,
                    lines_added: None,
                    lines_removed: None,
                });
            }
            "invoke_subagent" => {
                if !*session_matched_root {
                    continue;
                }
                let summary = args["Role"]
                    .as_str()
                    .or_else(|| args["TypeName"].as_str())
                    .or_else(|| args["Prompt"].as_str())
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

pub fn poll_antigravity_dir(
    brain_dir: &Path,
    project_id: Option<&str>,
    root: &Path,
    cursors: &HashMap<String, AgentCursorRecord>,
    now_ms: i64,
    enforce_window: bool,
) -> ProviderPollOutput {
    let mut output = ProviderPollOutput::default();
    let Ok(entries) = fs::read_dir(brain_dir) else {
        return output;
    };
    let root_str = root.to_string_lossy().into_owned();

    for entry in entries.flatten() {
        let conv_dir = entry.path();
        if !conv_dir.is_dir() {
            continue;
        }
        let transcript = conv_dir
            .join(".system_generated")
            .join("logs")
            .join("transcript.jsonl");
        let Ok(meta) = fs::metadata(&transcript) else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        if enforce_window && file_idle_duration(&meta) > SESSION_WINDOW {
            continue;
        }

        let conv_id = entry.file_name().to_string_lossy().into_owned();
        let key = transcript.to_string_lossy().into_owned();
        let existing = cursors.get(&key);
        let Some(read) = read_incremental_lines(&transcript, existing) else {
            continue;
        };
        if !read.reset && read.lines.is_empty() && !read.cursor_dirty {
            continue;
        }

        let mut session_matched = transcript_header_mentions_root(&transcript, &root_str);
        let mut events = Vec::new();
        for line in &read.lines {
            parse_antigravity_line(
                line,
                root,
                &root_str,
                read.mtime_ms,
                &mut session_matched,
                &mut events,
            );
        }

        // Only persist cursor/session if this conversation actually touched or matched this project.
        if events.is_empty() && !read.reset && !session_matched {
            continue;
        }

        push_file_session_poll(
            &mut output,
            project_id,
            AGENT_ID,
            &conv_id,
            None,
            &transcript,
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
    let Some(dir) = default_brain_dir() else {
        return ProviderPollOutput::default();
    };
    poll_antigravity_dir(&dir, project_id, root, cursors, now_ms, true)
}
