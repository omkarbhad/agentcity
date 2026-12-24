//! `agentcity-cli hook`: universal coding-agent hook ingestor.
//!
//! Reads a hook JSON payload from stdin (Claude Code `PreToolUse`/`PostToolUse`,
//! Cursor `~/.cursor/hooks.json`, Codex `.codex/hooks.json`, Gemini CLI
//! `BeforeTool`/`AfterTool`, or generic JSON), normalizes it into a canonical
//! `AgentEvent` payload, and delivers it to Agentcity's loopback HTTP listener
//! (`POST /v1/agent-events`) with a 300ms timeout. If the listener is unreachable
//! or returns a non-2xx status, falls back to appending a JSONL line to the
//! drop folder (`~/.agentcity/trails/<agent-id>/<session-id>.jsonl`).
//!
//! Never blocks or fails the host coding agent: callers exit with code `0` even
//! on malformed stdin or transport errors.

use std::fs::{self, OpenOptions};
use std::io::{self, Read, Write};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const DEFAULT_INGEST_URL: &str = "http://127.0.0.1:4319";
pub const DEFAULT_INGEST_PATH: &str = "/v1/agent-events";
const HTTP_TIMEOUT: Duration = Duration::from_millis(300);
const MAX_STDIN_BYTES: u64 = 2 * 1024 * 1024;
const MAX_SUMMARY_CHARS: usize = 200;
const MAX_SEGMENT_LEN: usize = 128;

#[derive(Debug, Clone)]
pub struct HookConfig {
    pub agent: String,
    pub url: String,
    pub token: Option<String>,
    pub drop_dir: Option<PathBuf>,
}

impl HookConfig {
    pub fn resolve_drop_dir(&self) -> Result<PathBuf, String> {
        if let Some(dir) = &self.drop_dir {
            return Ok(dir.clone());
        }
        if let Ok(env_dir) = std::env::var("AGENTCITY_TRAILS_DIR") {
            let trimmed = env_dir.trim();
            if !trimmed.is_empty() {
                return Ok(PathBuf::from(trimmed));
            }
        }
        home_dir()
            .map(|h| h.join(".agentcity").join("trails"))
            .ok_or_else(|| "could not determine home directory for drop folder".to_string())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NormalizedAgentEvent {
    pub agent_id: String,
    pub session_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent_session_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    pub kind: String,
    pub file_path: Option<String>,
    pub tool_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    pub ts_ms: i64,
    pub at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lines_added: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lines_removed: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DeliveryOutcome {
    Http,
    DropFolder(PathBuf),
}

/// Top-level CLI entry point for `agentcity-cli hook`.
/// Logs errors to stderr only and never fails so the host coding agent always sees exit code 0.
pub fn run_hook(config: HookConfig) {
    let _ = run_hook_from_reader(config, io::stdin());
}

/// Testable core of `run_hook`: reads from any `Read`, logs errors to stderr only,
/// and always returns exit code `0`.
pub fn run_hook_from_reader<R: Read>(config: HookConfig, reader: R) -> i32 {
    let mut raw = String::new();
    let mut limited = reader.take(MAX_STDIN_BYTES);
    if let Err(err) = limited.read_to_string(&mut raw) {
        eprintln!("agentcity-cli hook: failed to read stdin: {err}");
        return 0;
    }
    if raw.trim().is_empty() {
        return 0;
    }
    if let Err(err) = process_hook_payload(&config, &raw) {
        eprintln!("agentcity-cli hook: {err}");
    }
    0
}

/// Normalizes `raw_stdin`, tries HTTP POST to the loopback listener, and falls back to the drop folder.
pub fn process_hook_payload(
    config: &HookConfig,
    raw_stdin: &str,
) -> Result<DeliveryOutcome, String> {
    let event = normalize_hook_payload(&config.agent, raw_stdin, now_ms())?;
    let body = serde_json::to_string(&event)
        .map_err(|e| format!("failed to serialize normalized event: {e}"))?;

    match post_loopback_http(&config.url, config.token.as_deref(), body.as_bytes()) {
        Ok(_) => Ok(DeliveryOutcome::Http),
        Err(http_err) => {
            let drop_dir = config.resolve_drop_dir()?;
            let written =
                append_drop_folder(&drop_dir, &event.agent_id, &event.session_id, &body)
                    .map_err(|io_err| {
                        format!("http failed ({http_err}); drop-folder fallback failed ({io_err})")
                    })?;
            Ok(DeliveryOutcome::DropFolder(written))
        }
    }
}

/// Normalizes hook JSON from Claude Code, Cursor, Codex, Gemini CLI, or generic hooks
/// into a canonical `NormalizedAgentEvent`.
pub fn normalize_hook_payload(
    agent: &str,
    raw_stdin: &str,
    fallback_ts_ms: i64,
) -> Result<NormalizedAgentEvent, String> {
    let trimmed = raw_stdin.trim();
    if trimmed.is_empty() {
        return Err("empty hook payload".to_string());
    }
    let record: Value =
        serde_json::from_str(trimmed).map_err(|e| format!("malformed hook JSON: {e}"))?;
    if !record.is_object() {
        return Err("hook payload must be a JSON object".to_string());
    }

    let agent_id = sanitize_identifier(agent, "custom");

    let event_name = first_non_empty_str(
        &record,
        &["hook_event_name", "hookEventName", "event", "type"],
    );

    let session_id = first_non_empty_str(
        &record,
        &[
            "session_id",
            "sessionId",
            "conversation_id",
            "conversationId",
            "thread_id",
            "threadId",
            "generation_id",
        ],
    )
    .map(|s| s.to_string())
    .unwrap_or_else(|| "default".to_string());

    let parent_session_id =
        first_non_empty_str(&record, &["parent_session_id", "parentSessionId"])
            .map(|s| s.to_string());

    let cwd = extract_cwd(&record);

    // Extract tool input object (some hooks pass stringified JSON in `tool_input` / `arguments`).
    let parsed_input = extract_tool_input(&record);
    let input_ref = parsed_input.as_ref();

    let raw_tool_name = first_non_empty_str(&record, &["tool_name", "toolName", "tool", "name"])
        .or_else(|| {
            event_name.and_then(|ev| match ev.to_ascii_lowercase().as_str() {
                "afterfileedit" | "beforefileedit" => Some(ev),
                "beforereadfile" | "afterreadfile" => Some(ev),
                "beforeshellexecution" | "aftershellexecution" => Some("shell"),
                "beforemcpexecution" | "aftermcpexecution" => {
                    first_non_empty_str(&record, &["mcp_tool_name", "tool_name"]).or(Some("mcp"))
                }
                _ => None,
            })
        })
        .or(event_name)
        .unwrap_or("hook");
    let tool_name = raw_tool_name.to_string();

    // Handle Codex `apply_patch` payloads to extract file path & create/edit/delete kind.
    let patch_info = extract_apply_patch_info(&tool_name, &record, input_ref);

    let mut file_path = extract_file_path(&record, input_ref);
    if file_path.is_none() {
        if let Some((ref patch_path, _)) = patch_info {
            file_path = Some(patch_path.clone());
        }
    }

    let kind = infer_kind(
        &record,
        event_name,
        &tool_name,
        patch_info.as_ref().map(|(_, k)| *k),
        file_path.is_some(),
    );

    let raw_summary = extract_summary(&record, input_ref, kind);
    let summary = raw_summary
        .as_deref()
        .map(redact_and_cap_summary)
        .filter(|s| !s.is_empty());

    let (lines_added, lines_removed) = extract_line_stats(&record, input_ref);

    let ts_ms = record
        .get("tsMs")
        .and_then(Value::as_i64)
        .or_else(|| record.get("ts_ms").and_then(Value::as_i64))
        .unwrap_or(fallback_ts_ms);
    let at = record
        .get("at")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format_iso8601_utc(ts_ms));

    Ok(NormalizedAgentEvent {
        agent_id,
        session_id,
        parent_session_id,
        cwd,
        kind: kind.to_string(),
        file_path,
        tool_name,
        summary,
        ts_ms,
        at,
        lines_added,
        lines_removed,
    })
}

fn first_non_empty_str<'a>(obj: &'a Value, keys: &[&str]) -> Option<&'a str> {
    for key in keys {
        if let Some(s) = obj.get(*key).and_then(Value::as_str) {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return Some(trimmed);
            }
        }
    }
    None
}

fn extract_cwd(record: &Value) -> Option<String> {
    if let Some(s) = first_non_empty_str(
        record,
        &[
            "cwd",
            "working_directory",
            "workingDirectory",
            "workspace_root",
            "workspaceRoot",
            "project_root",
        ],
    ) {
        return Some(s.to_string());
    }
    for key in &["workspace_roots", "workspaceRoots"] {
        if let Some(arr) = record.get(*key).and_then(Value::as_array) {
            if let Some(first) = arr
                .iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .find(|s| !s.is_empty())
            {
                return Some(first.to_string());
            }
        }
    }
    None
}

fn extract_tool_input(record: &Value) -> Option<Value> {
    for key in &["tool_input", "toolInput", "input", "arguments", "params"] {
        if let Some(val) = record.get(*key) {
            if val.is_object() {
                return Some(val.clone());
            }
            if let Some(s) = val.as_str() {
                if let Ok(parsed) = serde_json::from_str::<Value>(s) {
                    if parsed.is_object() {
                        return Some(parsed);
                    }
                }
            }
        }
    }
    None
}

fn extract_file_path(record: &Value, input: Option<&Value>) -> Option<String> {
    const KEYS: &[&str] = &[
        "file_path",
        "filePath",
        "notebook_path",
        "target_file",
        "targetFile",
        "path",
        "filename",
        "file",
    ];
    if let Some(inp) = input {
        if let Some(s) = first_non_empty_str(inp, KEYS) {
            return Some(s.to_string());
        }
    }
    first_non_empty_str(record, KEYS).map(str::to_string)
}

fn extract_apply_patch_info(
    tool_name: &str,
    record: &Value,
    input: Option<&Value>,
) -> Option<(String, &'static str)> {
    if !tool_name.eq_ignore_ascii_case("apply_patch") {
        return None;
    }
    let patch_text = input
        .and_then(|inp| first_non_empty_str(inp, &["patch", "input", "diff", "content"]))
        .or_else(|| first_non_empty_str(record, &["patch", "tool_input", "input"]))?;

    for line in patch_text.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("*** Update File:") {
            let p = rest.trim();
            if !p.is_empty() {
                return Some((p.to_string(), "edit"));
            }
        } else if let Some(rest) = trimmed.strip_prefix("*** Add File:") {
            let p = rest.trim();
            if !p.is_empty() {
                return Some((p.to_string(), "create"));
            }
        } else if let Some(rest) = trimmed.strip_prefix("*** Delete File:") {
            let p = rest.trim();
            if !p.is_empty() {
                return Some((p.to_string(), "delete"));
            }
        }
    }
    None
}

fn normalize_kind_str(raw: &str) -> Option<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "read" => Some("read"),
        "edit" | "modify" | "update" | "patch" => Some("edit"),
        "create" | "write" | "add" => Some("create"),
        "delete" | "remove" => Some("delete"),
        "search" | "grep" | "glob" => Some("search"),
        "command" | "bash" | "shell" | "exec" => Some("command"),
        "subagent" | "agent" | "task" => Some("subagent"),
        "error" | "fail" | "failed" => Some("error"),
        _ => None,
    }
}

fn infer_kind(
    record: &Value,
    event_name: Option<&str>,
    tool_name: &str,
    patch_kind: Option<&'static str>,
    has_file_path: bool,
) -> &'static str {
    if let Some(explicit) = record.get("kind").and_then(Value::as_str) {
        if let Some(k) = normalize_kind_str(explicit) {
            return k;
        }
    }

    if let Some(ev) = event_name {
        let lower_ev = ev.to_ascii_lowercase();
        if lower_ev.contains("failure") || lower_ev.ends_with("error") {
            return "error";
        }
    }
    if record
        .get("is_error")
        .and_then(Value::as_bool)
        .unwrap_or(false)
        || record
            .get("error")
            .map(|v| v.as_bool() == Some(true) || v.as_str().is_some_and(|s| !s.trim().is_empty()))
            .unwrap_or(false)
    {
        return "error";
    }

    if let Some(pk) = patch_kind {
        return pk;
    }

    let lower = tool_name.trim().to_ascii_lowercase();
    match lower.as_str() {
        "edit"
        | "multiedit"
        | "notebookedit"
        | "edit_file"
        | "replace"
        | "replace_file_content"
        | "multi_replace_file_content"
        | "apply_diff"
        | "apply_patch"
        | "str_replace"
        | "str_replace_editor"
        | "search_replace"
        | "update_file"
        | "patch"
        | "afterfileedit"
        | "beforefileedit" => "edit",

        "write"
        | "write_file"
        | "write_to_file"
        | "create_file"
        | "new_file"
        | "create" => "create",

        "delete" | "delete_file" | "remove_file" | "rm" => "delete",

        "read"
        | "read_file"
        | "view_file"
        | "view"
        | "open_file"
        | "cat"
        | "list_dir"
        | "list_directory"
        | "ls"
        | "beforereadfile"
        | "afterreadfile" => "read",

        "grep"
        | "glob"
        | "ripgrep"
        | "rg"
        | "search"
        | "search_files"
        | "find_by_name"
        | "grep_search"
        | "codebase_search"
        | "websearch"
        | "web_search" => "search",

        "bash"
        | "shell"
        | "run_command"
        | "run_shell_command"
        | "run_terminal_cmd"
        | "execute_command"
        | "exec_command"
        | "terminal"
        | "cmd"
        | "beforeshellexecution"
        | "aftershellexecution" => "command",

        "agent" | "task" | "subagent" | "invoke_subagent" | "spawn_agent" => "subagent",

        _ => {
            if has_file_path {
                "read"
            } else {
                "command"
            }
        }
    }
}

fn extract_summary(record: &Value, input: Option<&Value>, kind: &str) -> Option<String> {
    if let Some(s) = first_non_empty_str(record, &["summary"]) {
        return Some(s.to_string());
    }
    match kind {
        "command" => input
            .and_then(|inp| first_non_empty_str(inp, &["command", "cmd", "commandLine"]))
            .or_else(|| first_non_empty_str(record, &["command", "cmd"]))
            .map(str::to_string),
        "search" => input
            .and_then(|inp| first_non_empty_str(inp, &["pattern", "query", "regex", "glob"]))
            .or_else(|| first_non_empty_str(record, &["pattern", "query"]))
            .map(str::to_string),
        "subagent" => input
            .and_then(|inp| first_non_empty_str(inp, &["description", "prompt", "task"]))
            .or_else(|| first_non_empty_str(record, &["description", "prompt"]))
            .map(str::to_string),
        "error" => first_non_empty_str(record, &["error", "message"])
            .or_else(|| input.and_then(|inp| first_non_empty_str(inp, &["command", "error"])))
            .map(str::to_string),
        _ => input
            .and_then(|inp| first_non_empty_str(inp, &["description", "summary"]))
            .map(str::to_string),
    }
}

fn count_lines(text: &str) -> i64 {
    if text.is_empty() {
        0
    } else {
        text.lines().count() as i64
    }
}

fn extract_line_stats(record: &Value, input: Option<&Value>) -> (Option<i64>, Option<i64>) {
    let explicit_add = record
        .get("linesAdded")
        .or_else(|| record.get("lines_added"))
        .and_then(Value::as_i64);
    let explicit_rem = record
        .get("linesRemoved")
        .or_else(|| record.get("lines_removed"))
        .and_then(Value::as_i64);
    if explicit_add.is_some() || explicit_rem.is_some() {
        return (explicit_add, explicit_rem);
    }

    // Claude `Edit` / `Write` inside `tool_input`
    if let Some(inp) = input {
        let old_str = inp.get("old_string").and_then(Value::as_str);
        let new_str = inp.get("new_string").and_then(Value::as_str);
        if old_str.is_some() || new_str.is_some() {
            return (new_str.map(count_lines), old_str.map(count_lines));
        }
        if let Some(content) = inp.get("content").and_then(Value::as_str) {
            return (Some(count_lines(content)), None);
        }
    }

    // Cursor `afterFileEdit` `edits: [{ old_string, new_string }]`
    if let Some(edits) = record.get("edits").and_then(Value::as_array) {
        let mut added = 0i64;
        let mut removed = 0i64;
        let mut found = false;
        for edit in edits {
            if let Some(new_s) = edit.get("new_string").and_then(Value::as_str) {
                added += count_lines(new_s);
                found = true;
            }
            if let Some(old_s) = edit.get("old_string").and_then(Value::as_str) {
                removed += count_lines(old_s);
                found = true;
            }
        }
        if found {
            return (Some(added), Some(removed));
        }
    }

    (None, None)
}

/// Sends a minimal HTTP/1.1 POST request over loopback `TcpStream` with a 300ms timeout.
pub fn post_loopback_http(url: &str, token: Option<&str>, body: &[u8]) -> Result<u16, String> {
    let (addr, host_header, path) = parse_loopback_url(url)?;

    let mut stream = TcpStream::connect_timeout(&addr, HTTP_TIMEOUT)
        .map_err(|e| format!("connect {addr} failed: {e}"))?;
    let _ = stream.set_write_timeout(Some(HTTP_TIMEOUT));
    let _ = stream.set_read_timeout(Some(HTTP_TIMEOUT));

    let mut req = String::with_capacity(256 + body.len());
    req.push_str(&format!("POST {path} HTTP/1.1\r\n"));
    req.push_str(&format!("Host: {host_header}\r\n"));
    req.push_str("Content-Type: application/json\r\n");
    req.push_str(&format!("Content-Length: {}\r\n", body.len()));
    if let Some(tok) = token.map(str::trim).filter(|s| !s.is_empty()) {
        // Strip CR/LF to prevent header injection.
        let clean_tok: String = tok.chars().filter(|&c| c != '\r' && c != '\n').collect();
        if !clean_tok.is_empty() {
            req.push_str(&format!("Authorization: Bearer {clean_tok}\r\n"));
        }
    }
    req.push_str("Connection: close\r\n\r\n");

    stream
        .write_all(req.as_bytes())
        .and_then(|_| stream.write_all(body))
        .and_then(|_| stream.flush())
        .map_err(|e| format!("write to {addr} failed: {e}"))?;

    let mut resp_buf = [0u8; 512];
    let n = stream
        .read(&mut resp_buf)
        .map_err(|e| format!("read from {addr} failed: {e}"))?;
    if n == 0 {
        return Err("empty HTTP response".to_string());
    }

    let resp_head = String::from_utf8_lossy(&resp_buf[..n]);
    let status_line = resp_head.lines().next().unwrap_or_default();
    let status_code = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse::<u16>().ok())
        .ok_or_else(|| format!("invalid HTTP status line: {status_line}"))?;

    if (200..300).contains(&status_code) {
        Ok(status_code)
    } else {
        Err(format!("listener rejected event with HTTP {status_code}"))
    }
}

/// Parses an HTTP loopback URL (`http://127.0.0.1:<port>[/path]` or `http://localhost:<port>[/path]`).
/// Rejects non-loopback hosts so hook events never leave the local machine.
pub fn parse_loopback_url(url: &str) -> Result<(SocketAddr, String, String), String> {
    let trimmed = url.trim();
    let rest = trimmed
        .strip_prefix("http://")
        .ok_or_else(|| format!("unsupported URL scheme (expected http://): {trimmed}"))?;

    let (authority, raw_path) = match rest.find('/') {
        Some(idx) => (&rest[..idx], &rest[idx..]),
        None => (rest, ""),
    };

    let path = if raw_path.is_empty() || raw_path == "/" {
        DEFAULT_INGEST_PATH.to_string()
    } else {
        raw_path.to_string()
    };

    let (host, port) = if let Some(bracketed) = authority.strip_prefix('[') {
        let end = bracketed
            .find(']')
            .ok_or_else(|| format!("malformed IPv6 host in URL: {trimmed}"))?;
        let host = &bracketed[..end];
        let after = &bracketed[end + 1..];
        let port = if let Some(p) = after.strip_prefix(':') {
            p.parse::<u16>()
                .map_err(|_| format!("invalid port in URL: {trimmed}"))?
        } else if after.is_empty() {
            80
        } else {
            return Err(format!("malformed authority in URL: {trimmed}"));
        };
        (host, port)
    } else {
        match authority.rsplit_once(':') {
            Some((h, p)) => {
                let port = p
                    .parse::<u16>()
                    .map_err(|_| format!("invalid port in URL: {trimmed}"))?;
                (h, port)
            }
            None => (authority, 80),
        }
    };

    let host_lower = host.to_ascii_lowercase();
    let (ip, host_header) = match host_lower.as_str() {
        "127.0.0.1" | "localhost" => (
            IpAddr::V4(Ipv4Addr::LOCALHOST),
            format!("127.0.0.1:{port}"),
        ),
        "::1" => (IpAddr::V6(Ipv6Addr::LOCALHOST), format!("[::1]:{port}")),
        _ => {
            return Err(format!(
                "refusing non-loopback ingest host '{host}'; only 127.0.0.1 / localhost / ::1 allowed"
            ))
        }
    };

    Ok((SocketAddr::new(ip, port), host_header, path))
}

/// Appends one JSONL line to `<drop_dir>/<sanitized_agent>/<sanitized_session>.jsonl`.
pub fn append_drop_folder(
    drop_dir: &Path,
    agent_id: &str,
    session_id: &str,
    json_line: &str,
) -> Result<PathBuf, String> {
    let safe_agent = sanitize_identifier(agent_id, "custom");
    let safe_session = sanitize_identifier(session_id, "default");

    let agent_dir = drop_dir.join(&safe_agent);
    fs::create_dir_all(&agent_dir)
        .map_err(|e| format!("failed to create drop dir {}: {e}", agent_dir.display()))?;

    let file_path = agent_dir.join(format!("{safe_session}.jsonl"));
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&file_path)
        .map_err(|e| format!("failed to open {}: {e}", file_path.display()))?;

    let mut payload = String::with_capacity(json_line.len() + 1);
    payload.push_str(json_line.trim_end_matches(['\r', '\n']));
    payload.push('\n');
    file.write_all(payload.as_bytes())
        .map_err(|e| format!("failed to append to {}: {e}", file_path.display()))?;

    Ok(file_path)
}

/// Sanitizes an arbitrary agent or session identifier into a safe single path segment
/// free of directory traversal (`..`, `/`, `\`, NUL, leading dots).
pub fn sanitize_identifier(raw: &str, fallback: &str) -> String {
    let mut out = String::with_capacity(raw.len().min(MAX_SEGMENT_LEN));
    for ch in raw.chars() {
        if out.len() >= MAX_SEGMENT_LEN {
            break;
        }
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
            out.push(ch);
        } else if ch == '.' {
            // Avoid leading dots or consecutive dots (`..`).
            if !out.is_empty() && !out.ends_with('.') {
                out.push('.');
            }
        } else if !out.is_empty() && !out.ends_with('-') {
            out.push('-');
        }
    }
    let trimmed = out.trim_matches(['-', '.']);
    if trimmed.is_empty() || trimmed.contains("..") {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

/// Redacts common secret patterns (`KEY=`, `TOKEN=`, `Authorization:`, `--password`,
/// known token prefixes, long hex/base64 strings) and caps to 200 Unicode characters.
pub fn redact_and_cap_summary(raw: &str) -> String {
    let tokens: Vec<String> = raw.split_whitespace().map(str::to_string).collect();
    if tokens.is_empty() {
        return String::new();
    }

    let mut out: Vec<String> = Vec::with_capacity(tokens.len());
    let mut i = 0usize;
    while i < tokens.len() {
        let tok = &tokens[i];

        // Authorization: Bearer <token>  /  'Authorization: Bearer <token>'
        let trimmed_tok = tok.trim_start_matches(['\'', '"']);
        let trimmed_lower = trimmed_tok.to_ascii_lowercase();
        if trimmed_lower == "authorization:" || trimmed_lower.starts_with("authorization:") {
            let leading_quote = &tok[..tok.len() - trimmed_tok.len()];
            let after = &trimmed_tok["authorization:".len()..];
            if after.is_empty() {
                out.push(format!("{leading_quote}Authorization: [REDACTED]"));
                if i + 1 < tokens.len() {
                    let next_lower = tokens[i + 1]
                        .trim_matches(['\'', '"'])
                        .to_ascii_lowercase();
                    if matches!(
                        next_lower.as_str(),
                        "bearer" | "basic" | "token" | "apikey"
                    ) && i + 2 < tokens.len()
                    {
                        i += 3;
                        continue;
                    }
                    i += 2;
                    continue;
                }
            } else {
                out.push(format!("{leading_quote}Authorization: [REDACTED]"));
                let after_lower = after.trim_matches(['\'', '"']).to_ascii_lowercase();
                if matches!(
                    after_lower.as_str(),
                    "bearer" | "basic" | "token" | "apikey"
                ) && i + 1 < tokens.len()
                {
                    i += 2;
                    continue;
                }
            }
            i += 1;
            continue;
        }

        // CLI secret flags: --password <val> or --password=<val>
        if let Some(redacted_flag) = redact_secret_flag(tok, tokens.get(i + 1).map(String::as_str)) {
            let (replacement, consumed) = redacted_flag;
            out.push(replacement);
            i += consumed;
            continue;
        }

        // ENV assignments: API_KEY=secret, TOKEN="secret", MY_SECRET=abc
        if let Some(redacted_env) = redact_env_assignment(tok) {
            out.push(redacted_env);
            i += 1;
            continue;
        }

        // Standalone secret tokens (known prefixes, long hex, high-entropy base64)
        out.push(redact_standalone_token(tok));
        i += 1;
    }

    let joined = out.join(" ");
    if joined.chars().count() <= MAX_SUMMARY_CHARS {
        joined
    } else {
        let mut truncated: String = joined.chars().take(MAX_SUMMARY_CHARS - 3).collect();
        truncated.push_str("...");
        truncated
    }
}

fn redact_secret_flag(tok: &str, next: Option<&str>) -> Option<(String, usize)> {
    const FLAGS: &[&str] = &[
        "--password",
        "--passwd",
        "--token",
        "--api-key",
        "--apikey",
        "--secret",
        "--auth-token",
    ];
    let lower = tok.to_ascii_lowercase();
    for flag in FLAGS {
        if lower == *flag {
            if next.is_some() {
                return Some((format!("{tok} [REDACTED]"), 2));
            }
            return None;
        }
        if let Some(rest) = lower.strip_prefix(flag) {
            if rest.starts_with('=') {
                let prefix = &tok[..flag.len()];
                return Some((format!("{prefix} [REDACTED]"), 1));
            }
        }
    }
    None
}

fn redact_env_assignment(tok: &str) -> Option<String> {
    let eq_idx = tok.find('=')?;
    let key = &tok[..eq_idx];
    if key.is_empty() {
        return None;
    }
    // Strip any leading punctuation/quotes around key (e.g. export already split)
    let clean_key = key.trim_start_matches(['\'', '"', '(', ';']);
    if !clean_key
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_')
    {
        return None;
    }
    let upper = clean_key.to_ascii_uppercase();
    const SUFFIXES: &[&str] = &[
        "KEY",
        "TOKEN",
        "SECRET",
        "PASSWORD",
        "PASSWD",
        "CREDENTIAL",
        "AUTH",
    ];
    if SUFFIXES.iter().any(|suf| upper.ends_with(suf)) {
        return Some(format!("{key}=[REDACTED]"));
    }
    None
}

fn redact_standalone_token(tok: &str) -> String {
    let stripped = tok.trim_matches(|c: char| matches!(c, '"' | '\'' | ',' | ';' | ')' | '('));
    if is_known_secret_prefix(stripped) || is_long_hex(stripped) || is_high_entropy_b64(stripped) {
        return "[REDACTED]".to_string();
    }
    tok.to_string()
}

fn is_known_secret_prefix(s: &str) -> bool {
    if let Some(rest) = s.strip_prefix("sk-") {
        return rest.len() >= 16
            && rest
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    }
    for prefix in &["ghp_", "gho_", "ghu_", "ghs_", "ghr_"] {
        if let Some(rest) = s.strip_prefix(prefix) {
            return rest.len() >= 20 && rest.bytes().all(|b| b.is_ascii_alphanumeric());
        }
    }
    if let Some(rest) = s.strip_prefix("github_pat_") {
        return rest.len() >= 20
            && rest
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_');
    }
    if let Some(rest) = s.strip_prefix("AIza") {
        return rest.len() >= 20
            && rest
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    }
    if let Some(rest) = s.strip_prefix("AKIA") {
        return rest.len() == 16
            && rest
                .bytes()
                .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit());
    }
    for prefix in &["xoxb-", "xoxp-", "xoxa-", "xoxr-", "xoxs-"] {
        if let Some(rest) = s.strip_prefix(prefix) {
            return rest.len() >= 10
                && rest
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-');
        }
    }
    if s.starts_with("eyJ") {
        let parts: Vec<&str> = s.split('.').collect();
        if parts.len() == 3 && parts[0].len() >= 10 && parts[1].len() >= 10 && parts[2].len() >= 5 {
            return true;
        }
    }
    false
}

fn is_long_hex(s: &str) -> bool {
    s.len() >= 32 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn is_high_entropy_b64(s: &str) -> bool {
    if s.len() < 40 {
        return false;
    }
    if !s.bytes().all(|b| {
        b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'=' | b'_' | b'-')
    }) {
        return false;
    }
    let looks_like_path = s.matches('/').count() >= 2 && !s.contains('=');
    if looks_like_path {
        return false;
    }
    let has_digit = s.bytes().any(|b| b.is_ascii_digit());
    let has_upper = s.bytes().any(|b| b.is_ascii_uppercase());
    let has_lower = s.bytes().any(|b| b.is_ascii_lowercase());
    let has_b64_punct = s.contains('+') || s.contains('=');
    (has_digit && (has_upper || has_lower)) || has_b64_punct
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
}

/// Formats Unix epoch milliseconds as RFC 3339 / ISO 8601 UTC (`YYYY-MM-DDTHH:MM:SS.mmmZ`).
/// Uses Howard Hinnant's civil-from-days algorithm with zero external dependencies.
pub fn format_iso8601_utc(ts_ms: i64) -> String {
    let secs = ts_ms.div_euclid(1000);
    let millis = ts_ms.rem_euclid(1000);
    let days = secs.div_euclid(86_400);
    let secs_of_day = secs.rem_euclid(86_400);

    let hour = secs_of_day / 3600;
    let minute = (secs_of_day % 3600) / 60;
    let second = secs_of_day % 60;

    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64; // [0, 146096]
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365; // [0, 399]
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100); // [0, 365]
    let mp = (5 * doy + 2) / 153; // [0, 11]
    let d = doy - (153 * mp + 2) / 5 + 1; // [1, 31]
    let m = if mp < 10 { mp + 3 } else { mp - 9 }; // [1, 12]
    let year = y + if m <= 2 { 1 } else { 0 };

    format!("{year:04}-{m:02}-{d:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::net::TcpListener;
    use std::sync::mpsc;
    use std::thread;

    /// `None` when the OS denies sockets entirely, as a locked-down sandbox does.
    fn bind_loopback() -> Option<TcpListener> {
        match TcpListener::bind("127.0.0.1:0") {
            Ok(listener) => Some(listener),
            Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => {
                eprintln!("skipping loopback test: binding is not permitted here ({e})");
                None
            }
            Err(e) => panic!("{e}"),
        }
    }

    fn unique_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "agentcity-cli-hook-test-{label}-{}-{nanos}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn formats_iso8601_utc_timestamps() {
        assert_eq!(format_iso8601_utc(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(
            format_iso8601_utc(1_700_000_000_123),
            "2023-11-14T22:13:20.123Z"
        );
    }

    #[test]
    fn parses_claude_pre_and_post_tool_use_payloads() {
        let edit_payload = r#"{
            "session_id": "claude-sess-1",
            "cwd": "/repo/app",
            "hook_event_name": "PostToolUse",
            "tool_name": "Edit",
            "tool_input": {
                "file_path": "/repo/app/src/main.rs",
                "old_string": "let x = 1;",
                "new_string": "let x = 2;\nlet y = 3;"
            }
        }"#;
        let ev = normalize_hook_payload("claude", edit_payload, 1_700_000_000_000).unwrap();
        assert_eq!(ev.agent_id, "claude");
        assert_eq!(ev.session_id, "claude-sess-1");
        assert_eq!(ev.cwd.as_deref(), Some("/repo/app"));
        assert_eq!(ev.kind, "edit");
        assert_eq!(ev.tool_name, "Edit");
        assert_eq!(ev.file_path.as_deref(), Some("/repo/app/src/main.rs"));
        assert_eq!(ev.lines_added, Some(2));
        assert_eq!(ev.lines_removed, Some(1));

        let read_payload = r#"{
            "session_id": "claude-sess-1",
            "cwd": "/repo/app",
            "hook_event_name": "PreToolUse",
            "tool_name": "Read",
            "tool_input": { "file_path": "/repo/app/Cargo.toml" }
        }"#;
        let ev = normalize_hook_payload("claude", read_payload, 1_700_000_000_100).unwrap();
        assert_eq!(ev.kind, "read");
        assert_eq!(ev.tool_name, "Read");
        assert_eq!(ev.file_path.as_deref(), Some("/repo/app/Cargo.toml"));

        let bash_payload = r#"{
            "session_id": "claude-sess-1",
            "cwd": "/repo/app",
            "hook_event_name": "PreToolUse",
            "tool_name": "Bash",
            "tool_input": {
                "command": "API_KEY=supersecret123 curl -H 'Authorization: Bearer my-secret-token' --password=hunter2 https://example.com"
            }
        }"#;
        let ev = normalize_hook_payload("claude", bash_payload, 1_700_000_000_200).unwrap();
        assert_eq!(ev.kind, "command");
        assert_eq!(ev.tool_name, "Bash");
        let summary = ev.summary.expect("bash summary present");
        assert!(!summary.contains("supersecret123"), "summary: {summary}");
        assert!(!summary.contains("my-secret-token"), "summary: {summary}");
        assert!(!summary.contains("hunter2"), "summary: {summary}");
        assert!(summary.contains("[REDACTED]"), "summary: {summary}");
    }

    #[test]
    fn parses_cursor_after_file_edit_payload() {
        let payload = r#"{
            "hook_event_name": "afterFileEdit",
            "conversation_id": "cursor-conv-42",
            "workspace_roots": ["/workspace/codecity"],
            "file_path": "/workspace/codecity/src/app.tsx",
            "edits": [
                { "old_string": "a", "new_string": "b\nc\nd" }
            ]
        }"#;
        let ev = normalize_hook_payload("cursor", payload, 1_700_000_000_500).unwrap();
        assert_eq!(ev.agent_id, "cursor");
        assert_eq!(ev.session_id, "cursor-conv-42");
        assert_eq!(ev.cwd.as_deref(), Some("/workspace/codecity"));
        assert_eq!(ev.kind, "edit");
        assert_eq!(ev.file_path.as_deref(), Some("/workspace/codecity/src/app.tsx"));
        assert_eq!(ev.lines_added, Some(3));
        assert_eq!(ev.lines_removed, Some(1));
    }

    #[test]
    fn parses_codex_and_generic_payloads() {
        let codex_patch = r#"{
            "session_id": "codex-9",
            "cwd": "/repo/app",
            "event": "PostToolUse",
            "tool_name": "apply_patch",
            "tool_input": {
                "patch": "*** Begin Patch\n*** Add File: src/new_mod.rs\n+pub fn hi() {}\n*** End Patch"
            }
        }"#;
        let ev = normalize_hook_payload("codex", codex_patch, 1_700_000_001_000).unwrap();
        assert_eq!(ev.agent_id, "codex");
        assert_eq!(ev.session_id, "codex-9");
        assert_eq!(ev.kind, "create");
        assert_eq!(ev.file_path.as_deref(), Some("src/new_mod.rs"));

        let generic = r#"{
            "session_id": "gen-7",
            "cwd": "/repo/app",
            "tool_name": "grep",
            "tool_input": { "pattern": "fn main", "path": "/repo/app/src" },
            "event": "AfterTool"
        }"#;
        let ev = normalize_hook_payload("gemini-cli", generic, 1_700_000_002_000).unwrap();
        assert_eq!(ev.agent_id, "gemini-cli");
        assert_eq!(ev.kind, "search");
        assert_eq!(ev.summary.as_deref(), Some("fn main"));
        assert_eq!(ev.file_path.as_deref(), Some("/repo/app/src"));
    }

    #[test]
    fn posts_to_local_tcp_listener_with_bearer_token_and_host_header() {
        let Some(listener) = bind_loopback() else { return };
        let port = listener.local_addr().unwrap().port();
        let (tx, rx) = mpsc::channel::<(String, Vec<String>, String)>();

        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());

            let mut request_line = String::new();
            reader.read_line(&mut request_line).unwrap();

            let mut headers = Vec::new();
            let mut content_len = 0usize;
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                let trimmed = line.trim_end_matches(['\r', '\n']);
                if trimmed.is_empty() {
                    break;
                }
                if let Some((k, v)) = trimmed.split_once(':') {
                    if k.eq_ignore_ascii_case("content-length") {
                        content_len = v.trim().parse().unwrap_or(0);
                    }
                }
                headers.push(trimmed.to_string());
            }

            let mut body_bytes = vec![0u8; content_len];
            reader.read_exact(&mut body_bytes).unwrap();
            let body = String::from_utf8(body_bytes).unwrap();

            stream
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok")
                .unwrap();
            tx.send((request_line.trim().to_string(), headers, body))
                .unwrap();
        });

        let drop_dir = unique_temp_dir("http-ok");
        let cfg = HookConfig {
            agent: "claude".to_string(),
            url: format!("http://127.0.0.1:{port}"),
            token: Some("secret-bearer-xyz".to_string()),
            drop_dir: Some(drop_dir.clone()),
        };
        let payload = r#"{
            "session_id": "s-http",
            "cwd": "/repo/app",
            "hook_event_name": "PostToolUse",
            "tool_name": "Edit",
            "tool_input": { "file_path": "/repo/app/src/lib.rs" }
        }"#;

        let outcome = process_hook_payload(&cfg, payload).unwrap();
        assert_eq!(outcome, DeliveryOutcome::Http);

        let (req_line, headers, body) = rx.recv_timeout(Duration::from_secs(2)).unwrap();
        server.join().unwrap();

        assert_eq!(req_line, "POST /v1/agent-events HTTP/1.1");
        assert!(
            headers
                .iter()
                .any(|h| h.eq_ignore_ascii_case(&format!("Host: 127.0.0.1:{port}"))),
            "missing Host header: {headers:?}"
        );
        assert!(
            headers
                .iter()
                .any(|h| h.eq_ignore_ascii_case("Content-Type: application/json")),
            "missing Content-Type header: {headers:?}"
        );
        assert!(
            headers
                .iter()
                .any(|h| h == "Authorization: Bearer secret-bearer-xyz"),
            "missing Authorization header: {headers:?}"
        );

        let parsed: Value = serde_json::from_str(&body).unwrap();
        assert_eq!(parsed["agentId"], "claude");
        assert_eq!(parsed["sessionId"], "s-http");
        assert_eq!(parsed["kind"], "edit");
        assert_eq!(parsed["filePath"], "/repo/app/src/lib.rs");

        // Ensure drop folder wasn't written when HTTP succeeded.
        assert_eq!(fs::read_dir(&drop_dir).unwrap().count(), 0);
        let _ = fs::remove_dir_all(&drop_dir);
    }

    #[test]
    fn falls_back_to_drop_folder_and_sanitizes_ids_when_listener_is_down() {
        // Reserve and immediately drop a loopback port so connection is refused.
        let Some(listener) = bind_loopback() else { return };
        let closed_port = listener.local_addr().unwrap().port();
        drop(listener);

        let drop_dir = unique_temp_dir("fallback");
        let cfg = HookConfig {
            agent: "../../evil/agent".to_string(),
            url: format!("http://127.0.0.1:{closed_port}"),
            token: None,
            drop_dir: Some(drop_dir.clone()),
        };
        let payload = r#"{
            "session_id": "../../../etc/passwd",
            "cwd": "/repo/app",
            "tool_name": "Read",
            "tool_input": { "file_path": "/repo/app/README.md" }
        }"#;

        let outcome = process_hook_payload(&cfg, payload).unwrap();
        let written_path = match outcome {
            DeliveryOutcome::DropFolder(p) => p,
            other => panic!("expected drop-folder fallback, got {other:?}"),
        };

        // Must stay strictly inside drop_dir with no path traversal.
        assert!(
            written_path.starts_with(&drop_dir),
            "escaped drop_dir: {}",
            written_path.display()
        );
        assert!(
            !written_path.to_string_lossy().contains(".."),
            "path still contains '..': {}",
            written_path.display()
        );

        let content = fs::read_to_string(&written_path).unwrap();
        let lines: Vec<&str> = content.lines().collect();
        assert_eq!(lines.len(), 1);
        let parsed: Value = serde_json::from_str(lines[0]).unwrap();
        assert_eq!(parsed["kind"], "read");
        assert_eq!(parsed["filePath"], "/repo/app/README.md");
        assert_eq!(parsed["cwd"], "/repo/app");

        let _ = fs::remove_dir_all(&drop_dir);
    }

    #[test]
    fn redacts_secrets_and_caps_summary_at_200_chars() {
        let long_cmd = format!(
            "OPENAI_API_KEY=sk-proj1234567890abcdef123456 --token mysecret99 {}",
            "cargo test --workspace ".repeat(15)
        );
        let redacted = redact_and_cap_summary(&long_cmd);
        assert!(!redacted.contains("sk-proj1234567890abcdef123456"));
        assert!(!redacted.contains("mysecret99"));
        assert!(redacted.contains("OPENAI_API_KEY=[REDACTED]"));
        assert!(redacted.contains("--token [REDACTED]"));
        assert!(redacted.chars().count() <= MAX_SUMMARY_CHARS);
        assert!(redacted.ends_with("..."));

        let hex_and_jwt = redact_and_cap_summary(
            "run deadbeef0123456789abcdef0123456789ab sk-abcdef0123456789abcdef",
        );
        assert!(!hex_and_jwt.contains("deadbeef"));
        assert!(!hex_and_jwt.contains("sk-abcdef"));
    }

    #[test]
    fn malformed_json_returns_err_internally_and_hook_runner_always_exits_zero() {
        assert!(normalize_hook_payload("claude", "{ not valid json", 0).is_err());

        let drop_dir = unique_temp_dir("malformed-exit0");
        let cfg = HookConfig {
            agent: "claude".to_string(),
            url: "http://127.0.0.1:1".to_string(),
            token: None,
            drop_dir: Some(drop_dir.clone()),
        };
        let exit_code = run_hook_from_reader(cfg, io::Cursor::new(b"{ malformed json"));
        assert_eq!(exit_code, 0, "hook must always return exit code 0");
        assert_eq!(
            fs::read_dir(&drop_dir).unwrap().count(),
            0,
            "malformed stdin should not write garbage into drop folder"
        );
        let _ = fs::remove_dir_all(&drop_dir);
    }

    #[test]
    fn non_2xx_http_response_falls_back_to_drop_folder() {
        let Some(listener) = bind_loopback() else { return };
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = [0u8; 1024];
            let _ = stream.read(&mut buf);
            let _ = stream.write_all(
                b"HTTP/1.1 401 Unauthorized\r\nContent-Length: 12\r\nConnection: close\r\n\r\nunauthorized",
            );
        });

        let drop_dir = unique_temp_dir("http-401");
        let cfg = HookConfig {
            agent: "claude".to_string(),
            url: format!("http://127.0.0.1:{port}"),
            token: Some("wrong-token".to_string()),
            drop_dir: Some(drop_dir.clone()),
        };
        let payload = r#"{
            "session_id": "s-401",
            "cwd": "/repo/app",
            "tool_name": "Write",
            "tool_input": { "file_path": "/repo/app/src/new.rs", "content": "fn a() {}\n" }
        }"#;

        let outcome = process_hook_payload(&cfg, payload).unwrap();
        server.join().unwrap();

        let written = match outcome {
            DeliveryOutcome::DropFolder(p) => p,
            other => panic!("expected drop-folder fallback on HTTP 401, got {other:?}"),
        };
        assert!(written.ends_with(Path::new("claude").join("s-401.jsonl")));
        let _ = fs::remove_dir_all(&drop_dir);
    }

    #[test]
    fn rejects_non_loopback_ingest_urls() {
        assert!(parse_loopback_url("http://example.com:4319").is_err());
        assert!(parse_loopback_url("https://127.0.0.1:4319").is_err());
        let (addr, host, path) = parse_loopback_url("http://localhost:4319").unwrap();
        assert_eq!(addr.to_string(), "127.0.0.1:4319");
        assert_eq!(host, "127.0.0.1:4319");
        assert_eq!(path, "/v1/agent-events");
    }
}
