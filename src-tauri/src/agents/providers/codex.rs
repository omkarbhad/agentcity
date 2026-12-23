//! Codex CLI transcript provider (`~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`).
//!
//! Extracts `apply_patch` (`Update` / `Add` / `Delete File`) operations as well as
//! heuristic shell reads (`sed`, `cat`, `head`, `tail`, `rg`, `grep`, `ls`, etc.)
//! marked `kind: "read"` with redacted command `summary`.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};

use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::Value;

use crate::agents::providers::{
    file_idle_duration, path_matches_root, paths_overlap, push_file_session_poll,
    read_incremental_lines, redact_and_cap_summary, relative_to_root, session_stem,
    ProviderPollOutput, SESSION_WINDOW,
};
use crate::agents::turn::TurnReader;
use crate::agents::types::{parse_ts_ms, AgentEventKind};
use crate::analysis::db::{AgentCursorRecord, NewAgentEvent};

pub const AGENT_ID: &str = "codex";

/// Matches `*** (Update|Add|Delete) File: <path>` inside either raw patch text or a JSON string.
pub static CODEX_PATCH_FILE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"\*\*\* (Update|Add|Delete) File: ([^\\"\n\r]+)"#).expect("valid codex patch regex")
});

pub fn default_sessions_dir() -> Option<PathBuf> {
    if let Ok(dir) = std::env::var("CODEX_HOME") {
        let trimmed = dir.trim();
        if !trimmed.is_empty() {
            return Some(PathBuf::from(trimmed).join("sessions"));
        }
    }
    dirs::home_dir().map(|home| home.join(".codex").join("sessions"))
}

fn collect_jsonl_depth(dir: &Path, depth: usize, enforce_window: bool, found: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if meta.is_dir() {
            if depth > 0 {
                collect_jsonl_depth(&path, depth - 1, enforce_window, found);
            }
        } else if path.extension().is_some_and(|ext| ext == "jsonl")
            && (!enforce_window || file_idle_duration(&meta) <= SESSION_WINDOW)
        {
            found.push(path);
        }
    }
}

pub fn codex_cwd(path: &Path) -> Option<PathBuf> {
    let mut file = File::open(path).ok()?;
    let mut head = vec![0_u8; 64 * 1024];
    let read = file.read(&mut head).ok()?;
    let text = String::from_utf8_lossy(&head[..read]);
    let first = text.lines().next()?;
    static CWD: Lazy<Regex> =
        Lazy::new(|| Regex::new(r#""cwd"\s*:\s*"((?:[^"\\]|\\.)*)""#).expect("valid cwd regex"));
    let raw = CWD.captures(first)?.get(1)?.as_str();
    let cwd: String = serde_json::from_str(&format!("\"{raw}\"")).ok()?;
    Some(PathBuf::from(cwd))
}

fn extract_shell_command(record: &Value) -> Option<String> {
    let payload = &record["payload"];
    let ptype = payload["type"].as_str().unwrap_or_default();

    if ptype == "local_shell_call" {
        return command_from_value(&payload["action"]["command"]);
    }

    if ptype == "function_call" || ptype == "custom_tool_call" {
        let name = payload["name"].as_str().unwrap_or_default();
        if matches!(name, "shell" | "shell_command" | "exec_command" | "local_shell_call") {
            let args_val = match &payload["arguments"] {
                Value::String(raw) => serde_json::from_str::<Value>(raw).ok()?,
                other => other.clone(),
            };
            return command_from_value(&args_val["command"])
                .or_else(|| command_from_value(&args_val["cmd"]));
        }
    }

    None
}

fn command_from_value(val: &Value) -> Option<String> {
    match val {
        Value::String(s) => {
            let t = s.trim();
            (!t.is_empty()).then(|| t.to_string())
        }
        Value::Array(items) => {
            let parts: Vec<&str> = items.iter().filter_map(|v| v.as_str()).collect();
            if parts.is_empty() {
                return None;
            }
            // Unwrap `bash -lc "<cmd>"` / `sh -c "<cmd>"` / `zsh -lc "<cmd>"`
            if parts.len() >= 3
                && matches!(
                    parts[0],
                    "bash" | "/bin/bash" | "sh" | "/bin/sh" | "zsh" | "/bin/zsh"
                )
                && matches!(parts[1], "-c" | "-lc" | "-cl")
            {
                return Some(parts[2].to_string());
            }
            Some(parts.join(" "))
        }
        _ => None,
    }
}

/// Tokenizes a simple shell command string, stripping matching outer quotes.
fn split_shell_tokens(cmd: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut cur = String::new();
    let mut quote: Option<char> = None;
    let mut escaped = false;

    for ch in cmd.chars() {
        if escaped {
            cur.push(ch);
            escaped = false;
            continue;
        }
        if ch == '\\' && quote != Some('\'') {
            escaped = true;
            continue;
        }
        match quote {
            Some(q) if ch == q => {
                quote = None;
            }
            Some(_) => cur.push(ch),
            None => match ch {
                '\'' | '"' => quote = Some(ch),
                c if c.is_whitespace() => {
                    if !cur.is_empty() {
                        tokens.push(std::mem::take(&mut cur));
                    }
                }
                '|' | ';' | '&' => {
                    if !cur.is_empty() {
                        tokens.push(std::mem::take(&mut cur));
                    }
                    break;
                }
                _ => cur.push(ch),
            },
        }
    }
    if !cur.is_empty() {
        tokens.push(cur);
    }
    tokens
}

fn is_read_command(bin: &str) -> bool {
    let base = Path::new(bin)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(bin);
    matches!(
        base,
        "sed"
            | "cat"
            | "head"
            | "tail"
            | "rg"
            | "grep"
            | "ls"
            | "find"
            | "nl"
            | "less"
            | "more"
            | "awk"
            | "wc"
            | "tree"
            | "bat"
            | "view"
    )
}

fn looks_like_sed_expr(tok: &str) -> bool {
    tok.ends_with('p') && tok.chars().all(|c| c.is_ascii_digit() || c == ',' || c == 'p' || c == '$')
        || tok.starts_with("s/")
        || tok.starts_with('/')
}

fn extract_read_paths(tokens: &[String], root: &Path, cwd: &Path) -> Vec<String> {
    if tokens.is_empty() {
        return Vec::new();
    }
    let bin = Path::new(&tokens[0])
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(&tokens[0]);

    let mut paths = Vec::new();
    let mut skip_next = false;
    let mut skipped_pattern = false;

    for tok in &tokens[1..] {
        if skip_next {
            skip_next = false;
            continue;
        }
        if tok == "--" {
            continue;
        }
        if tok.starts_with('-') {
            // Flags that take an immediate argument value
            if matches!(
                tok.as_str(),
                "-n" | "-c" | "-e" | "-f" | "-g" | "-t" | "-A" | "-B" | "-C" | "-m" | "-maxdepth" | "-name" | "-type"
            ) && !(bin == "sed" && tok == "-n")
            {
                skip_next = true;
            }
            continue;
        }
        if bin == "sed" && !skipped_pattern && looks_like_sed_expr(tok) {
            skipped_pattern = true;
            continue;
        }
        if matches!(bin, "rg" | "grep" | "awk") && !skipped_pattern {
            skipped_pattern = true;
            continue;
        }
        if let Some(rel) = relative_to_root(root, tok, Some(cwd)) {
            paths.push(rel);
        }
    }
    paths
}

/// Name for shell commands that only look at files.
const LOOK_TOOL: &str = "look";

/// Exit codes other than 0, as Codex writes them into the result of a command.
static FAILED_EXIT: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"(?:exit_code"\s*:\s*|[Ee]xit code: |exited with code )[1-9]"#).expect("valid exit regex")
});

fn follow_turn(record: &Value, ts_ms: i64, turn: &mut TurnReader) {
    let payload = &record["payload"];
    let call_id = payload["call_id"].as_str().or(payload["id"].as_str()).unwrap_or_default();
    match payload["type"].as_str().unwrap_or_default() {
        "task_started" | "turn_started" | "user_message" => turn.start(ts_ms),
        "task_complete" | "turn_complete" | "turn_aborted" => turn.end(ts_ms),
        "reasoning" => turn.think(ts_ms),
        "function_call" | "custom_tool_call" | "local_shell_call" => {
            let looks = extract_shell_command(record)
                .is_some_and(|cmd| split_shell_tokens(&cmd).first().is_some_and(|bin| is_read_command(bin)));
            let tool = if looks { LOOK_TOOL } else { payload["name"].as_str().unwrap_or("shell") };
            turn.call(call_id, tool, ts_ms);
        }
        "function_call_output" | "custom_tool_call_output" => {
            let output = &payload["output"];
            let text = output.as_str().or(output["content"].as_str()).unwrap_or_default();
            let head: String = text.chars().take(400).collect();
            // A search that finds nothing exits with 1 as well.
            let failed = FAILED_EXIT.is_match(&head) && turn.tool_of(call_id) != Some(LOOK_TOOL);
            turn.result(call_id, failed, ts_ms);
        }
        _ => {}
    }
}

fn parse_codex_line(
    line: &str,
    root: &Path,
    cwd: &Path,
    fallback_ts_ms: i64,
    turn: &mut TurnReader,
    out: &mut Vec<NewAgentEvent>,
) {
    let parsed = serde_json::from_str::<Value>(line).ok();
    let ts_ms = parsed
        .as_ref()
        .and_then(|rec| rec["timestamp"].as_str())
        .and_then(parse_ts_ms)
        .unwrap_or(fallback_ts_ms);
    if let Some(record) = &parsed {
        follow_turn(record, ts_ms, turn);
    }

    let mut matched_patch = false;
    if line.contains("*** ") {
        for capture in CODEX_PATCH_FILE.captures_iter(line) {
            let op = &capture[1];
            let raw_path = &capture[2];
            let kind = match op {
                "Add" => AgentEventKind::Create,
                "Delete" => AgentEventKind::Delete,
                _ => AgentEventKind::Edit,
            };
            if let Some(rel) = relative_to_root(root, raw_path, Some(cwd)) {
                matched_patch = true;
                out.push(NewAgentEvent {
                    ts_ms,
                    kind: kind.as_str().to_string(),
                    file_path: Some(rel),
                    tool_name: "apply_patch".to_string(),
                    summary: None,
                    lines_added: None,
                    lines_removed: None,
                });
            }
        }
    }

    if matched_patch {
        return;
    }

    let Some(ref record) = parsed else {
        return;
    };
    let Some(cmd) = extract_shell_command(record) else {
        return;
    };

    let tokens = split_shell_tokens(&cmd);
    let Some(first) = tokens.first() else {
        return;
    };

    // Strip leading `ENV=val` assignments before identifying the binary.
    let cmd_start = tokens
        .iter()
        .position(|t| !t.contains('=') || t.starts_with('-'))
        .unwrap_or(0);
    let effective_tokens = &tokens[cmd_start..];
    let bin = effective_tokens.first().map(String::as_str).unwrap_or(first);
    let redacted = redact_and_cap_summary(&cmd);

    if is_read_command(bin) {
        let matched_paths = extract_read_paths(effective_tokens, root, cwd);
        if !matched_paths.is_empty() {
            for rel in matched_paths {
                out.push(NewAgentEvent {
                    ts_ms,
                    kind: AgentEventKind::Read.as_str().to_string(),
                    file_path: Some(rel),
                    tool_name: "shell".to_string(),
                    summary: Some(redacted.clone()),
                    lines_added: None,
                    lines_removed: None,
                });
            }
        } else if path_matches_root(root, cwd) {
            out.push(NewAgentEvent {
                ts_ms,
                kind: AgentEventKind::Read.as_str().to_string(),
                file_path: None,
                tool_name: "shell".to_string(),
                summary: Some(redacted),
                lines_added: None,
                lines_removed: None,
            });
        }
    } else if path_matches_root(root, cwd) {
        out.push(NewAgentEvent {
            ts_ms,
            kind: AgentEventKind::Command.as_str().to_string(),
            file_path: None,
            tool_name: "shell".to_string(),
            summary: Some(redacted),
            lines_added: None,
            lines_removed: None,
        });
    }
}

pub fn poll_codex_dir(
    sessions_dir: &Path,
    project_id: Option<&str>,
    root: &Path,
    cursors: &HashMap<String, AgentCursorRecord>,
    now_ms: i64,
    enforce_window: bool,
) -> ProviderPollOutput {
    let mut output = ProviderPollOutput::default();
    let mut transcripts = Vec::new();
    collect_jsonl_depth(sessions_dir, 3, enforce_window, &mut transcripts);

    for path in transcripts {
        let Some(cwd) = codex_cwd(&path) else {
            continue;
        };
        if !paths_overlap(&cwd, root) {
            continue;
        }
        let key = path.to_string_lossy().into_owned();
        let existing = cursors.get(&key);
        let Some(mut read) = read_incremental_lines(&path, existing) else {
            continue;
        };
        if !read.reset && read.lines.is_empty() && !read.cursor_dirty {
            continue;
        }
        let mut events = Vec::new();
        for line in &read.lines {
            parse_codex_line(line, root, &cwd, read.mtime_ms, &mut read.turn, &mut events);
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

    output
}

pub fn poll_default(
    project_id: Option<&str>,
    root: &Path,
    cursors: &HashMap<String, AgentCursorRecord>,
    now_ms: i64,
) -> ProviderPollOutput {
    let Some(dir) = default_sessions_dir() else {
        return ProviderPollOutput::default();
    };
    poll_codex_dir(&dir, project_id, root, cursors, now_ms, true)
}
