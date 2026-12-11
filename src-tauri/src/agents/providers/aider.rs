//! Aider provider (`<repo>/.aider.chat.history.md`).
//!
//! Incrementally tails `.aider.chat.history.md` inside the project root, splitting
//! sessions on `# aider chat started at ...` headers and extracting file reads, edits,
//! creations, deletions, and `/run` commands.

use std::collections::HashMap;
use std::fs;
use std::path::Path;

use once_cell::sync::Lazy;
use regex::Regex;

use crate::agents::providers::{
    file_idle_duration, push_file_session_poll, read_incremental_lines, redact_and_cap_summary,
    relative_to_root, ProviderPollOutput, SESSION_WINDOW,
};
use crate::agents::types::{parse_ts_ms, AgentEventKind};
use crate::analysis::db::{AgentCursorRecord, NewAgentEvent};

pub const AGENT_ID: &str = "aider";
pub const HISTORY_FILENAME: &str = ".aider.chat.history.md";

static SESSION_HEADER_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"^#\s+aider chat started at\s+(.+?)\s*$").expect("valid aider header regex")
});
static APPLIED_EDIT_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"^(?:Applied edit to|Edited)\s+`?([^\s`]+)`?").expect("valid aider edit regex")
});
static CREATED_FILE_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"^(?:Created|Wrote)\s+`?([^\s`]+)`?").expect("valid aider create regex")
});
static DELETED_FILE_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"^(?:Removed|Deleted)\s+`?([^\s`]+)`?").expect("valid aider delete regex")
});
static ADDED_CHAT_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"^Added\s+`?([^\s`]+)`?\s+to the chat").expect("valid aider add regex")
});
static SLASH_CMD_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"^####\s+/(add|read-only|drop|run)\s+(.+?)\s*$").expect("valid aider slash regex")
});

fn parse_aider_lines(
    lines: &[String],
    root: &Path,
    fallback_ts_ms: i64,
) -> (String, Vec<NewAgentEvent>) {
    let mut current_session_id = "aider-history".to_string();
    let mut current_ts_ms = fallback_ts_ms;
    let mut events = Vec::new();
    let mut prev_non_empty: Option<String> = None;

    for raw in lines {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }

        if let Some(cap) = SESSION_HEADER_RE.captures(line) {
            let raw_ts = cap[1].trim();
            if let Some(ts) = parse_ts_ms(raw_ts) {
                current_ts_ms = ts;
            }
            let slug: String = raw_ts
                .chars()
                .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
                .collect();
            if !slug.is_empty() {
                current_session_id = format!("aider-{slug}");
            }
            prev_non_empty = Some(line.to_string());
            continue;
        }

        if let Some(cap) = SLASH_CMD_RE.captures(line) {
            let cmd = &cap[1];
            let arg = cap[2].trim();
            match cmd {
                "add" | "read-only" => {
                    for tok in arg.split_whitespace() {
                        if let Some(rel) = relative_to_root(root, tok, Some(root)) {
                            events.push(NewAgentEvent {
                                ts_ms: current_ts_ms,
                                kind: AgentEventKind::Read.as_str().to_string(),
                                file_path: Some(rel),
                                tool_name: format!("/{cmd}"),
                                summary: None,
                                lines_added: None,
                                lines_removed: None,
                            });
                        }
                    }
                }
                "run" => {
                    let summary = redact_and_cap_summary(arg);
                    if !summary.is_empty() {
                        events.push(NewAgentEvent {
                            ts_ms: current_ts_ms,
                            kind: AgentEventKind::Command.as_str().to_string(),
                            file_path: None,
                            tool_name: "/run".to_string(),
                            summary: Some(summary),
                            lines_added: None,
                            lines_removed: None,
                        });
                    }
                }
                _ => {}
            }
            prev_non_empty = Some(line.to_string());
            continue;
        }

        if let Some(cap) = APPLIED_EDIT_RE.captures(line) {
            if let Some(rel) = relative_to_root(root, &cap[1], Some(root)) {
                events.push(NewAgentEvent {
                    ts_ms: current_ts_ms,
                    kind: AgentEventKind::Edit.as_str().to_string(),
                    file_path: Some(rel),
                    tool_name: "aider_edit".to_string(),
                    summary: None,
                    lines_added: None,
                    lines_removed: None,
                });
            }
        } else if let Some(cap) = CREATED_FILE_RE.captures(line) {
            if let Some(rel) = relative_to_root(root, &cap[1], Some(root)) {
                events.push(NewAgentEvent {
                    ts_ms: current_ts_ms,
                    kind: AgentEventKind::Create.as_str().to_string(),
                    file_path: Some(rel),
                    tool_name: "aider_create".to_string(),
                    summary: None,
                    lines_added: None,
                    lines_removed: None,
                });
            }
        } else if let Some(cap) = DELETED_FILE_RE.captures(line) {
            if let Some(rel) = relative_to_root(root, &cap[1], Some(root)) {
                events.push(NewAgentEvent {
                    ts_ms: current_ts_ms,
                    kind: AgentEventKind::Delete.as_str().to_string(),
                    file_path: Some(rel),
                    tool_name: "aider_delete".to_string(),
                    summary: None,
                    lines_added: None,
                    lines_removed: None,
                });
            }
        } else if let Some(cap) = ADDED_CHAT_RE.captures(line) {
            if let Some(rel) = relative_to_root(root, &cap[1], Some(root)) {
                events.push(NewAgentEvent {
                    ts_ms: current_ts_ms,
                    kind: AgentEventKind::Read.as_str().to_string(),
                    file_path: Some(rel),
                    tool_name: "aider_add".to_string(),
                    summary: None,
                    lines_added: None,
                    lines_removed: None,
                });
            }
        } else if line.starts_with("<<<<<<< SEARCH") {
            // Search/replace block where the preceding non-empty line is the file path.
            if let Some(ref prev) = prev_non_empty {
                let candidate = prev.trim().trim_matches('`');
                if !candidate.starts_with("```") && !candidate.contains(' ') {
                    if let Some(rel) = relative_to_root(root, candidate, Some(root)) {
                        events.push(NewAgentEvent {
                            ts_ms: current_ts_ms,
                            kind: AgentEventKind::Edit.as_str().to_string(),
                            file_path: Some(rel),
                            tool_name: "aider_search_replace".to_string(),
                            summary: None,
                            lines_added: None,
                            lines_removed: None,
                        });
                    }
                }
            }
        }

        if !line.starts_with("```") {
            prev_non_empty = Some(line.to_string());
        }
    }

    (current_session_id, events)
}

pub fn poll_aider_file(
    history_path: &Path,
    project_id: Option<&str>,
    root: &Path,
    cursors: &HashMap<String, AgentCursorRecord>,
    now_ms: i64,
    enforce_window: bool,
) -> ProviderPollOutput {
    let mut output = ProviderPollOutput::default();
    let Ok(meta) = fs::metadata(history_path) else {
        return output;
    };
    if !meta.is_file() {
        return output;
    }
    if enforce_window && file_idle_duration(&meta) > SESSION_WINDOW {
        return output;
    }

    let key = history_path.to_string_lossy().into_owned();
    let Some(read) = read_incremental_lines(history_path, cursors.get(&key)) else {
        return output;
    };
    if !read.reset && read.lines.is_empty() && !read.cursor_dirty {
        return output;
    }

    let (session_id, events) = parse_aider_lines(&read.lines, root, read.mtime_ms);
    if events.is_empty() && !read.reset {
        return output;
    }

    push_file_session_poll(
        &mut output,
        project_id,
        AGENT_ID,
        &session_id,
        None,
        history_path,
        &read,
        events,
        now_ms,
    );

    output
}

pub fn poll_default(
    project_id: Option<&str>,
    root: &Path,
    cursors: &HashMap<String, AgentCursorRecord>,
    now_ms: i64,
) -> ProviderPollOutput {
    let path = root.join(HISTORY_FILENAME);
    if !path.is_file() {
        return ProviderPollOutput::default();
    }
    poll_aider_file(&path, project_id, root, cursors, now_ms, true)
}

pub fn discover(root: Option<&Path>) -> (Vec<String>, usize, usize) {
    let mut detected = Vec::new();
    let mut project_sessions = 0usize;
    if let Some(r) = root {
        let hist = r.join(HISTORY_FILENAME);
        if hist.is_file() {
            detected.push(hist.to_string_lossy().into_owned());
            project_sessions = 1;
        }
    }
    if detected.is_empty() {
        if let Some(home) = dirs::home_dir() {
            let conf = home.join(".aider.conf.yml");
            if conf.is_file() {
                detected.push(conf.to_string_lossy().into_owned());
            }
        }
    }
    (detected, project_sessions, project_sessions)
}
