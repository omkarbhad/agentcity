//! Loopback-only HTTP & OTLP ingest server (`127.0.0.1:<port>`), direct RPC ingestion,
//! and copyable hook configuration snippets.
//!
//! Security guarantees (§8):
//! - Binds strictly to `127.0.0.1` (never `0.0.0.0`).
//! - Rejects requests whose `Host` is not `127.0.0.1:<port>` or `localhost:<port>` (`403`).
//! - Rejects requests carrying an `Origin` header (`403`, blocks browser CSRF).
//! - Requires `Authorization: Bearer <token>` matching the stored token (`401`).
//! - Requires `Content-Type: application/json` (`415`).
//! - Enforces a strict 256 KiB max body size (`413`).

use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;

use crate::agents::providers::{
    dropfolder, normalize_ts_ms, redact_and_cap_summary, relative_to_root,
};
use crate::agents::types::{
    make_session_id, parse_ts_ms, AgentEvent, AgentEventKind, AgentHookSnippet,
    IngestServerStatus,
};
use crate::analysis::db::{AgentPollWrite, AgentSessionRecord, NewAgentEvent, DEFAULT_INGEST_PORT};
use crate::analysis::Database;

pub const MAX_BODY_BYTES: usize = 256 * 1024; // 256 KiB
const MAX_HEADER_BYTES: usize = 16 * 1024;
const READ_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IncomingEventPayload {
    pub agent_id: String,
    pub session_id: String,
    #[serde(default)]
    pub parent_session_id: Option<String>,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub file_path: Option<String>,
    #[serde(default)]
    pub kind: Option<String>,
    #[serde(default)]
    pub tool_name: Option<String>,
    #[serde(default)]
    pub summary: Option<String>,
    #[serde(default)]
    pub ts_ms: Option<i64>,
    #[serde(default)]
    pub at: Option<String>,
    #[serde(default)]
    pub lines_added: Option<i64>,
    #[serde(default)]
    pub lines_removed: Option<i64>,
}

/// Normalizes and persists one incoming event to SQLite by matching its `cwd`/`filePath`
/// (or explicit `project_id`/`root`) against known local projects, then emits `agents:event`.
pub fn persist_incoming_event(
    db: &Database,
    app_handle: Option<&AppHandle>,
    explicit_project: Option<(&str, &Path)>,
    all_projects: &[(String, PathBuf)],
    payload: &IncomingEventPayload,
) -> Result<bool, String> {
    let result = persist_matched_event(db, app_handle, explicit_project, all_projects, payload);
    if result.is_err() && explicit_project.is_none() {
        // A refresh can replace the matched project after `all_projects` was read; the
        // write then fails on its foreign key. Match against the projects as they are now.
        let now = db.local_project_roots().unwrap_or_default();
        if now != all_projects {
            return persist_matched_event(db, app_handle, None, &now, payload);
        }
    }
    result
}

fn persist_matched_event(
    db: &Database,
    app_handle: Option<&AppHandle>,
    explicit_project: Option<(&str, &Path)>,
    all_projects: &[(String, PathBuf)],
    payload: &IncomingEventPayload,
) -> Result<bool, String> {
    let agent_id = payload.agent_id.trim();
    let external_id = payload.session_id.trim();
    if agent_id.is_empty() || external_id.is_empty() {
        return Err("agentId and sessionId are required".to_string());
    }

    let raw_fp = payload
        .file_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let raw_cwd = payload
        .cwd
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let (project_id, project_root): (String, PathBuf) = match explicit_project {
        Some((pid, root)) => (pid.to_string(), root.to_path_buf()),
        None => {
            let target: PathBuf = match (raw_fp, raw_cwd) {
                (Some(fp), Some(cwd)) => {
                    let p = Path::new(fp);
                    if p.is_absolute() {
                        p.to_path_buf()
                    } else {
                        Path::new(cwd).join(p)
                    }
                }
                (Some(fp), None) => {
                    let p = Path::new(fp);
                    if p.is_absolute() {
                        p.to_path_buf()
                    } else {
                        return Ok(false);
                    }
                }
                (None, Some(cwd)) => {
                    let p = Path::new(cwd);
                    if p.is_absolute() {
                        p.to_path_buf()
                    } else {
                        return Ok(false);
                    }
                }
                (None, None) => return Ok(false),
            };
            let Some((pid, root)) = dropfolder::match_project_longest_prefix(all_projects, &target)
            else {
                return Ok(false);
            };
            (pid.clone(), root.clone())
        }
    };

    let rel_file_path = raw_fp.and_then(|fp| {
        relative_to_root(
            &project_root,
            fp,
            raw_cwd.map(Path::new).or(Some(project_root.as_path())),
        )
    });

    let now_ms = chrono::Utc::now().timestamp_millis();
    let ts_ms = payload
        .ts_ms
        .map(normalize_ts_ms)
        .filter(|&t| t > 0)
        .or_else(|| payload.at.as_deref().and_then(parse_ts_ms))
        .unwrap_or(now_ms);

    let tool_name = payload
        .tool_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("hook")
        .to_string();

    let kind = payload
        .kind
        .as_deref()
        .map(AgentEventKind::from_str_lossy)
        .unwrap_or_else(|| AgentEventKind::from_str_lossy(&tool_name));

    let summary = payload
        .summary
        .as_deref()
        .map(redact_and_cap_summary)
        .filter(|s| !s.is_empty());

    let composite_id = make_session_id(Some(&project_id), agent_id, external_id);
    let parent_session_id = payload
        .parent_session_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|p| {
            if p.contains(':') {
                p.to_string()
            } else {
                make_session_id(Some(&project_id), agent_id, p)
            }
        });

    let event = NewAgentEvent {
        ts_ms,
        kind: kind.as_str().to_string(),
        file_path: rel_file_path.clone(),
        tool_name: tool_name.clone(),
        summary: summary.clone(),
        lines_added: payload.lines_added,
        lines_removed: payload.lines_removed,
    };

    let write = AgentPollWrite {
        reset_session_ids: Vec::new(),
        sessions: vec![AgentSessionRecord {
            id: composite_id.clone(),
            project_id: project_id.clone(),
            agent_id: agent_id.to_string(),
            external_id: external_id.to_string(),
            parent_session_id,
            source_path: None,
            started_at_ms: ts_ms,
            last_event_at_ms: ts_ms,
            status: "active".to_string(),
        }],
        new_events: vec![(composite_id.clone(), vec![event])],
        cursor: None,
    };

    db.commit_agent_poll_batch(&[write])?;

    if let Some(handle) = app_handle {
        let notif = json!({
            "projectId": project_id,
            "agentId": agent_id,
            "sessionId": composite_id,
            "kind": kind.as_str(),
            "filePath": rel_file_path,
            "toolName": tool_name,
            "tsMs": ts_ms,
        });
        let _ = handle.emit("agents:event", &notif);
    }

    Ok(true)
}

/// Direct RPC ingestion (`agents.ingest`).
#[allow(clippy::too_many_arguments)]
pub fn ingest_rpc_event(
    db: &Database,
    app_handle: Option<&AppHandle>,
    explicit_project: Option<(&str, &Path)>,
    agent_id: &str,
    session_id: &str,
    parent_session_id: Option<&str>,
    cwd: Option<&str>,
    event: &AgentEvent,
) -> Result<bool, String> {
    let all_projects = if explicit_project.is_some() {
        Vec::new()
    } else {
        db.local_project_roots().unwrap_or_default()
    };
    let payload = IncomingEventPayload {
        agent_id: agent_id.to_string(),
        session_id: session_id.to_string(),
        parent_session_id: parent_session_id.map(str::to_string),
        cwd: cwd.map(str::to_string),
        file_path: event.file_path.clone(),
        kind: Some(event.kind.as_str().to_string()),
        tool_name: Some(event.tool_name.clone()),
        summary: event.summary.clone(),
        ts_ms: (event.ts_ms > 0).then_some(event.ts_ms),
        at: (!event.at.trim().is_empty()).then(|| event.at.clone()),
        lines_added: event.lines_added,
        lines_removed: event.lines_removed,
    };
    persist_incoming_event(db, app_handle, explicit_project, &all_projects, &payload)
}

// ── OTLP/HTTP JSON Trace Span Normalization (`POST /v1/traces`) ────────────

fn otlp_attr_map(attrs: Option<&Vec<Value>>) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let Some(items) = attrs else {
        return map;
    };
    for item in items {
        let Some(key) = item["key"].as_str() else {
            continue;
        };
        let v = &item["value"];
        let extracted = v["stringValue"]
            .as_str()
            .map(str::to_string)
            .or_else(|| v["intValue"].as_str().map(str::to_string))
            .or_else(|| v["intValue"].as_i64().map(|n| n.to_string()))
            .or_else(|| v["doubleValue"].as_f64().map(|f| f.to_string()))
            .or_else(|| v["boolValue"].as_bool().map(|b| b.to_string()));
        if let Some(s) = extracted {
            map.insert(key.to_string(), s);
        }
    }
    map
}

fn normalize_otlp_agent_id(raw: &str) -> String {
    let lower = raw.trim().to_ascii_lowercase();
    if lower.contains("claude") || lower == "anthropic" {
        "claude".to_string()
    } else if lower.contains("codex") || lower == "openai" {
        "codex".to_string()
    } else if lower.contains("cursor") {
        "cursor".to_string()
    } else if lower.contains("gemini") {
        "gemini-cli".to_string()
    } else if lower.is_empty() {
        "otlp".to_string()
    } else {
        lower
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                    c
                } else {
                    '-'
                }
            })
            .collect()
    }
}

fn infer_otlp_kind(op_name: &str, tool_name: &str, status_code: Option<i64>) -> AgentEventKind {
    if status_code == Some(2) {
        return AgentEventKind::Error;
    }
    let lower_tool = tool_name.trim().to_ascii_lowercase();
    let lower_op = op_name.trim().to_ascii_lowercase();

    for candidate in [lower_tool.as_str(), lower_op.as_str()] {
        if candidate.contains("write") || candidate.contains("create") {
            return AgentEventKind::Create;
        }
        if candidate.contains("delete") || candidate.contains("remove") {
            return AgentEventKind::Delete;
        }
        if candidate.contains("edit")
            || candidate.contains("patch")
            || candidate.contains("replace")
            || candidate.contains("modify")
        {
            return AgentEventKind::Edit;
        }
        if candidate.contains("read") || candidate.contains("view") || candidate.contains("open") {
            return AgentEventKind::Read;
        }
        if candidate.contains("grep")
            || candidate.contains("glob")
            || candidate.contains("search")
            || candidate.contains("find")
        {
            return AgentEventKind::Search;
        }
        if candidate.contains("bash")
            || candidate.contains("shell")
            || candidate.contains("command")
            || candidate.contains("exec")
            || candidate.contains("terminal")
        {
            return AgentEventKind::Command;
        }
        if candidate.contains("subagent") || candidate.contains("delegate") || candidate == "task" {
            return AgentEventKind::Subagent;
        }
    }
    AgentEventKind::Read
}

/// Parses an OTLP/HTTP JSON `ExportTraceServiceRequest` into normalized `IncomingEventPayload`s.
pub fn parse_otlp_traces(body: &Value) -> Vec<IncomingEventPayload> {
    let mut out = Vec::new();
    let Some(resource_spans) = body["resourceSpans"].as_array() else {
        return out;
    };

    for rs in resource_spans {
        let res_attrs = otlp_attr_map(rs["resource"]["attributes"].as_array());
        let default_agent = res_attrs
            .get("gen_ai.system")
            .or_else(|| res_attrs.get("service.name"))
            .map(|s| normalize_otlp_agent_id(s))
            .unwrap_or_else(|| "otlp".to_string());
        let default_cwd = res_attrs
            .get("cwd")
            .or_else(|| res_attrs.get("workspace.root"))
            .or_else(|| res_attrs.get("process.working_directory"))
            .cloned();

        let Some(scope_spans) = rs["scopeSpans"].as_array() else {
            continue;
        };
        for ss in scope_spans {
            let Some(spans) = ss["spans"].as_array() else {
                continue;
            };
            for span in spans {
                let attrs = otlp_attr_map(span["attributes"].as_array());
                let agent_id = attrs
                    .get("gen_ai.system")
                    .or_else(|| attrs.get("ai.agent.id"))
                    .map(|s| normalize_otlp_agent_id(s))
                    .unwrap_or_else(|| default_agent.clone());

                let op_name = attrs
                    .get("gen_ai.operation.name")
                    .cloned()
                    .unwrap_or_default();
                let tool_name = attrs
                    .get("ai.agent.tool.name")
                    .or_else(|| attrs.get("gen_ai.tool.name"))
                    .or_else(|| attrs.get("tool.name"))
                    .cloned()
                    .or_else(|| span["name"].as_str().map(str::to_string))
                    .unwrap_or_else(|| {
                        if op_name.is_empty() {
                            "span".to_string()
                        } else {
                            op_name.clone()
                        }
                    });

                let file_path = attrs
                    .get("ai.agent.file_path")
                    .or_else(|| attrs.get("file.path"))
                    .or_else(|| attrs.get("code.filepath"))
                    .or_else(|| attrs.get("file_path"))
                    .cloned();
                let cwd = attrs
                    .get("cwd")
                    .or_else(|| attrs.get("workspace.root"))
                    .or_else(|| attrs.get("process.working_directory"))
                    .cloned()
                    .or_else(|| default_cwd.clone());

                // Only keep spans that look like agent/tool/gen_ai operations or carry a file path
                if file_path.is_none()
                    && op_name.is_empty()
                    && !attrs.contains_key("ai.agent.tool.name")
                    && !attrs.contains_key("gen_ai.tool.name")
                    && !attrs.contains_key("gen_ai.system")
                {
                    continue;
                }

                let session_id = attrs
                    .get("gen_ai.conversation.id")
                    .or_else(|| attrs.get("session.id"))
                    .or_else(|| attrs.get("ai.agent.session_id"))
                    .cloned()
                    .or_else(|| {
                        span["traceId"]
                            .as_str()
                            .filter(|s| !s.is_empty())
                            .map(str::to_string)
                    })
                    .unwrap_or_else(|| "otlp-session".to_string());

                let ts_ms = span["startTimeUnixNano"]
                    .as_str()
                    .and_then(|s| s.parse::<i64>().ok())
                    .or_else(|| span["startTimeUnixNano"].as_i64())
                    .or_else(|| {
                        span["endTimeUnixNano"]
                            .as_str()
                            .and_then(|s| s.parse::<i64>().ok())
                    })
                    .or_else(|| span["endTimeUnixNano"].as_i64())
                    .map(|ns| ns / 1_000_000);

                let status_code = span["status"]["code"].as_i64();
                let kind = infer_otlp_kind(&op_name, &tool_name, status_code);
                let summary = attrs
                    .get("ai.agent.command")
                    .or_else(|| attrs.get("process.command_line"))
                    .or_else(|| attrs.get("gen_ai.tool.call.arguments"))
                    .or_else(|| attrs.get("summary"))
                    .cloned();

                out.push(IncomingEventPayload {
                    agent_id,
                    session_id,
                    parent_session_id: attrs.get("ai.agent.parent_session_id").cloned(),
                    cwd,
                    file_path,
                    kind: Some(kind.as_str().to_string()),
                    tool_name: Some(tool_name),
                    summary,
                    ts_ms,
                    at: None,
                    lines_added: None,
                    lines_removed: None,
                });
            }
        }
    }

    out
}

// ── Minimal Async HTTP/1.1 Loopback Server ─────────────────────────────────

struct ParsedHttpRequest {
    method: String,
    path: String,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

enum HttpReadError {
    BadRequest(&'static str),
    PayloadTooLarge,
}

async fn write_http_response(
    stream: &mut TcpStream,
    status: u16,
    reason: &str,
    body: &str,
) {
    let resp = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        body.len(),
        body
    );
    let _ = stream.write_all(resp.as_bytes()).await;
    let _ = stream.shutdown().await;
}

async fn read_http_request(stream: &mut TcpStream) -> Result<ParsedHttpRequest, HttpReadError> {
    let mut buf = Vec::with_capacity(4096);
    let mut tmp = [0u8; 4096];
    let header_end;

    loop {
        let n = tokio::time::timeout(READ_TIMEOUT, stream.read(&mut tmp))
            .await
            .map_err(|_| HttpReadError::BadRequest("Read timeout"))?
            .map_err(|_| HttpReadError::BadRequest("Read error"))?;
        if n == 0 {
            return Err(HttpReadError::BadRequest("Unexpected EOF"));
        }
        buf.extend_from_slice(&tmp[..n]);
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            header_end = pos + 4;
            break;
        }
        if buf.len() > MAX_HEADER_BYTES {
            return Err(HttpReadError::BadRequest("Headers too large"));
        }
    }

    let head_text = std::str::from_utf8(&buf[..header_end - 4])
        .map_err(|_| HttpReadError::BadRequest("Invalid UTF-8 headers"))?;
    let mut lines = head_text.split("\r\n");
    let request_line = lines
        .next()
        .ok_or(HttpReadError::BadRequest("Missing request line"))?;
    let mut req_parts = request_line.split_whitespace();
    let method = req_parts
        .next()
        .ok_or(HttpReadError::BadRequest("Missing method"))?
        .to_string();
    let raw_target = req_parts
        .next()
        .ok_or(HttpReadError::BadRequest("Missing target"))?;
    let path = raw_target
        .split('?')
        .next()
        .unwrap_or(raw_target)
        .to_string();

    let mut headers = HashMap::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }

    let content_length: usize = match headers.get("content-length") {
        Some(raw) => raw
            .parse::<usize>()
            .map_err(|_| HttpReadError::BadRequest("Invalid Content-Length"))?,
        None => 0,
    };
    if content_length > MAX_BODY_BYTES {
        return Err(HttpReadError::PayloadTooLarge);
    }

    let mut body = buf[header_end..].to_vec();
    if body.len() > MAX_BODY_BYTES {
        return Err(HttpReadError::PayloadTooLarge);
    }

    while body.len() < content_length {
        let remaining = content_length - body.len();
        let to_read = remaining.min(tmp.len());
        let n = tokio::time::timeout(READ_TIMEOUT, stream.read(&mut tmp[..to_read]))
            .await
            .map_err(|_| HttpReadError::BadRequest("Body read timeout"))?
            .map_err(|_| HttpReadError::BadRequest("Body read error"))?;
        if n == 0 {
            break;
        }
        body.extend_from_slice(&tmp[..n]);
        if body.len() > MAX_BODY_BYTES {
            return Err(HttpReadError::PayloadTooLarge);
        }
    }

    if content_length > 0 && body.len() > content_length {
        body.truncate(content_length);
    }

    Ok(ParsedHttpRequest {
        method,
        path,
        headers,
        body,
    })
}

fn is_valid_loopback_host(host: &str, bound_port: u16) -> bool {
    let lower = host.trim().to_ascii_lowercase();
    lower == format!("127.0.0.1:{bound_port}") || lower == format!("localhost:{bound_port}")
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

async fn handle_connection(
    mut stream: TcpStream,
    bound_port: u16,
    expected_token: Arc<String>,
    db: Database,
    app_handle: Option<AppHandle>,
) {
    let req = match read_http_request(&mut stream).await {
        Ok(r) => r,
        Err(HttpReadError::PayloadTooLarge) => {
            write_http_response(
                &mut stream,
                413,
                "Payload Too Large",
                r#"{"error":"Request body exceeds 256 KiB limit"}"#,
            )
            .await;
            return;
        }
        Err(HttpReadError::BadRequest(msg)) => {
            let body = json!({ "error": msg }).to_string();
            write_http_response(&mut stream, 400, "Bad Request", &body).await;
            return;
        }
    };

    // Security check 1: strictly loopback Host header (`127.0.0.1:<port>` or `localhost:<port>`)
    let host_ok = req
        .headers
        .get("host")
        .is_some_and(|h| is_valid_loopback_host(h, bound_port));
    if !host_ok {
        write_http_response(
            &mut stream,
            403,
            "Forbidden",
            r#"{"error":"Invalid Host header; loopback only"}"#,
        )
        .await;
        return;
    }

    // Security check 2: reject any Origin header (blocks browser CSRF)
    if req.headers.contains_key("origin") {
        write_http_response(
            &mut stream,
            403,
            "Forbidden",
            r#"{"error":"Cross-origin requests are forbidden"}"#,
        )
        .await;
        return;
    }

    // Security check 3: Bearer token auth
    let auth_ok = req
        .headers
        .get("authorization")
        .and_then(|h| h.strip_prefix("Bearer ").or_else(|| h.strip_prefix("bearer ")))
        .is_some_and(|tok| constant_time_eq(tok.trim().as_bytes(), expected_token.as_bytes()));
    if !auth_ok {
        write_http_response(
            &mut stream,
            401,
            "Unauthorized",
            r#"{"error":"Missing or invalid Bearer token"}"#,
        )
        .await;
        return;
    }

    // Only POST is accepted
    if req.method != "POST" {
        write_http_response(
            &mut stream,
            405,
            "Method Not Allowed",
            r#"{"error":"Only POST is supported"}"#,
        )
        .await;
        return;
    }

    // Security check 4: Content-Type must be application/json
    let ct_ok = req.headers.get("content-type").is_some_and(|ct| {
        ct.split(';')
            .next()
            .unwrap_or("")
            .trim()
            .eq_ignore_ascii_case("application/json")
    });
    if !ct_ok {
        write_http_response(
            &mut stream,
            415,
            "Unsupported Media Type",
            r#"{"error":"Content-Type must be application/json"}"#,
        )
        .await;
        return;
    }

    // Double-check body cap
    if req.body.len() > MAX_BODY_BYTES {
        write_http_response(
            &mut stream,
            413,
            "Payload Too Large",
            r#"{"error":"Request body exceeds 256 KiB limit"}"#,
        )
        .await;
        return;
    }

    let parsed_json: Value = match serde_json::from_slice(&req.body) {
        Ok(v) => v,
        Err(e) => {
            let body = json!({ "error": format!("Invalid JSON body: {e}") }).to_string();
            write_http_response(&mut stream, 400, "Bad Request", &body).await;
            return;
        }
    };

    match req.path.as_str() {
        "/v1/agent-events" => {
            let payloads: Vec<IncomingEventPayload> = if parsed_json.is_array() {
                match serde_json::from_value(parsed_json) {
                    Ok(v) => v,
                    Err(e) => {
                        let body = json!({ "error": format!("Invalid event array: {e}") }).to_string();
                        write_http_response(&mut stream, 400, "Bad Request", &body).await;
                        return;
                    }
                }
            } else if parsed_json.get("events").is_some_and(Value::is_array) {
                match serde_json::from_value(parsed_json["events"].clone()) {
                    Ok(v) => v,
                    Err(e) => {
                        let body = json!({ "error": format!("Invalid events field: {e}") }).to_string();
                        write_http_response(&mut stream, 400, "Bad Request", &body).await;
                        return;
                    }
                }
            } else {
                match serde_json::from_value::<IncomingEventPayload>(parsed_json) {
                    Ok(single) => vec![single],
                    Err(e) => {
                        let body = json!({ "error": format!("Invalid event payload: {e}") }).to_string();
                        write_http_response(&mut stream, 400, "Bad Request", &body).await;
                        return;
                    }
                }
            };

            let res = tokio::task::spawn_blocking(move || -> Result<usize, String> {
                let all_projects = db.local_project_roots().unwrap_or_default();
                let mut count = 0usize;
                for item in &payloads {
                    if persist_incoming_event(
                        &db,
                        app_handle.as_ref(),
                        None,
                        &all_projects,
                        item,
                    )? {
                        count += 1;
                    }
                }
                Ok(count)
            })
            .await;

            match res {
                Ok(Ok(count)) => {
                    let body = json!({ "ok": true, "ingested": count }).to_string();
                    write_http_response(&mut stream, 200, "OK", &body).await;
                }
                Ok(Err(err)) => {
                    let body = json!({ "error": err }).to_string();
                    write_http_response(&mut stream, 400, "Bad Request", &body).await;
                }
                Err(err) => {
                    let body = json!({ "error": format!("Internal error: {err}") }).to_string();
                    write_http_response(&mut stream, 500, "Internal Server Error", &body).await;
                }
            }
        }
        "/v1/traces" => {
            let payloads = parse_otlp_traces(&parsed_json);
            let res = tokio::task::spawn_blocking(move || -> Result<usize, String> {
                let all_projects = db.local_project_roots().unwrap_or_default();
                let mut count = 0usize;
                for item in &payloads {
                    if persist_incoming_event(
                        &db,
                        app_handle.as_ref(),
                        None,
                        &all_projects,
                        item,
                    )? {
                        count += 1;
                    }
                }
                Ok(count)
            })
            .await;

            match res {
                Ok(Ok(_count)) => {
                    write_http_response(&mut stream, 200, "OK", r#"{"partialSuccess":{}}"#).await;
                }
                Ok(Err(err)) => {
                    let body = json!({ "error": err }).to_string();
                    write_http_response(&mut stream, 400, "Bad Request", &body).await;
                }
                Err(err) => {
                    let body = json!({ "error": format!("Internal error: {err}") }).to_string();
                    write_http_response(&mut stream, 500, "Internal Server Error", &body).await;
                }
            }
        }
        _ => {
            write_http_response(&mut stream, 404, "Not Found", r#"{"error":"Not found"}"#).await;
        }
    }
}

/// Spawns the loopback listener on `127.0.0.1:<port>` (passing `0` binds an ephemeral port).
pub async fn spawn_listener(
    port: u16,
    token: String,
    db: Database,
    app_handle: Option<AppHandle>,
) -> Result<(u16, oneshot::Sender<()>), String> {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let listener = TcpListener::bind(addr)
        .await
        .map_err(|e| format!("Failed to bind loopback ingest server on 127.0.0.1:{port}: {e}"))?;
    let bound_port = listener
        .local_addr()
        .map_err(|e| e.to_string())?
        .port();

    let (tx, mut rx) = oneshot::channel::<()>();
    let token_arc = Arc::new(token);

    tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = &mut rx => {
                    break;
                }
                accept_res = listener.accept() => {
                    match accept_res {
                        Ok((stream, _peer)) => {
                            let tok = Arc::clone(&token_arc);
                            let db_clone = db.clone();
                            let app_clone = app_handle.clone();
                            tokio::spawn(async move {
                                handle_connection(stream, bound_port, tok, db_clone, app_clone).await;
                            });
                        }
                        Err(err) => {
                            log::warn!("Ingest listener accept error: {err}");
                            tokio::time::sleep(Duration::from_millis(50)).await;
                        }
                    }
                }
            }
        }
    });

    Ok((bound_port, tx))
}

// ── Managed IngestServer Handle in AppState ────────────────────────────────

struct IngestInner {
    enabled: bool,
    port: u16,
    bound_port: Option<u16>,
    token: String,
    shutdown_tx: Option<oneshot::Sender<()>>,
}

#[derive(Clone)]
pub struct IngestServer {
    db: Database,
    app_handle: Option<AppHandle>,
    inner: Arc<Mutex<IngestInner>>,
}

impl IngestServer {
    pub fn new(db: Database, app_handle: Option<AppHandle>) -> Self {
        let cfg = db.get_ingest_config().unwrap_or(crate::analysis::db::IngestConfig {
            enabled: true,
            port: DEFAULT_INGEST_PORT,
        });
        let token = db
            .get_or_create_ingest_token()
            .unwrap_or_else(|_| uuid::Uuid::new_v4().simple().to_string());
        Self {
            db,
            app_handle,
            inner: Arc::new(Mutex::new(IngestInner {
                enabled: cfg.enabled,
                port: cfg.port,
                bound_port: None,
                token,
                shutdown_tx: None,
            })),
        }
    }

    pub fn drop_folder_path_string() -> String {
        dropfolder::default_trails_dir()
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_else(|| "~/.agentcity/trails".to_string())
    }

    pub fn status(&self) -> IngestServerStatus {
        let guard = self.inner.lock().expect("ingest lock");
        IngestServerStatus {
            enabled: guard.enabled,
            running: guard.shutdown_tx.is_some() && guard.bound_port.is_some(),
            port: guard.bound_port.unwrap_or(guard.port),
            token: guard.token.clone(),
            drop_folder_path: Self::drop_folder_path_string(),
        }
    }

    pub async fn start_if_enabled(&self) {
        let (enabled, port) = {
            let guard = self.inner.lock().expect("ingest lock");
            (guard.enabled, guard.port)
        };
        if enabled {
            if let Err(err) = self.configure(true, Some(port)).await {
                log::warn!("Loopback agent ingest server did not start on port {port}: {err}");
            }
        }
    }

    pub async fn configure(
        &self,
        enabled: bool,
        port: Option<u16>,
    ) -> Result<IngestServerStatus, String> {
        let (target_port, token, prev_shutdown) = {
            let mut guard = self.inner.lock().expect("ingest lock");
            let p = port.unwrap_or(guard.port);
            let saved = self.db.set_ingest_config(enabled, p)?;
            guard.enabled = saved.enabled;
            guard.port = saved.port;
            guard.bound_port = None;
            let prev = guard.shutdown_tx.take();
            (saved.port, guard.token.clone(), prev)
        };

        if let Some(tx) = prev_shutdown {
            let _ = tx.send(());
            tokio::time::sleep(Duration::from_millis(25)).await;
        }

        if enabled {
            let (bound_port, shutdown_tx) =
                spawn_listener(target_port, token, self.db.clone(), self.app_handle.clone()).await?;
            let mut guard = self.inner.lock().expect("ingest lock");
            guard.bound_port = Some(bound_port);
            guard.shutdown_tx = Some(shutdown_tx);
        }

        Ok(self.status())
    }
}

// ── Copyable Hook Snippets ─────────────────────────────────────────────────

pub fn hook_snippet(agent_id: &str, port: u16, token: &str) -> AgentHookSnippet {
    let url = format!("http://127.0.0.1:{port}");
    match agent_id.trim().to_ascii_lowercase().as_str() {
        "claude" => AgentHookSnippet {
            agent_id: "claude".to_string(),
            title: "Claude Code Hooks (~/.claude/settings.json)".to_string(),
            format: "json".to_string(),
            target_path: Some("~/.claude/settings.json".to_string()),
            snippet: serde_json::to_string_pretty(&json!({
                "hooks": {
                    "PreToolUse": [{
                        "matcher": ".*",
                        "hooks": [{
                            "type": "command",
                            "command": format!("agentcity-cli hook --agent claude --url {url} --token {token}")
                        }]
                    }],
                    "PostToolUse": [{
                        "matcher": ".*",
                        "hooks": [{
                            "type": "command",
                            "command": format!("agentcity-cli hook --agent claude --url {url} --token {token}")
                        }]
                    }]
                }
            }))
            .unwrap_or_default(),
        },
        "codex" => AgentHookSnippet {
            agent_id: "codex".to_string(),
            title: "Codex CLI Hooks (.codex/hooks.json)".to_string(),
            format: "json".to_string(),
            target_path: Some(".codex/hooks.json".to_string()),
            snippet: serde_json::to_string_pretty(&json!({
                "hooks": {
                    "PostToolUse": [{
                        "type": "command",
                        "command": format!("agentcity-cli hook --agent codex --url {url} --token {token}")
                    }]
                }
            }))
            .unwrap_or_default(),
        },
        "cursor" => AgentHookSnippet {
            agent_id: "cursor".to_string(),
            title: "Cursor Hooks (~/.cursor/hooks.json)".to_string(),
            format: "json".to_string(),
            target_path: Some("~/.cursor/hooks.json".to_string()),
            snippet: serde_json::to_string_pretty(&json!({
                "version": 1,
                "hooks": {
                    "afterFileEdit": [{
                        "command": format!("agentcity-cli hook --agent cursor --url {url} --token {token}")
                    }],
                    "afterShellExecution": [{
                        "command": format!("agentcity-cli hook --agent cursor --url {url} --token {token}")
                    }]
                }
            }))
            .unwrap_or_default(),
        },
        "gemini-cli" => AgentHookSnippet {
            agent_id: "gemini-cli".to_string(),
            title: "Gemini CLI Hooks (~/.gemini/settings.json)".to_string(),
            format: "json".to_string(),
            target_path: Some("~/.gemini/settings.json".to_string()),
            snippet: serde_json::to_string_pretty(&json!({
                "hooks": {
                    "BeforeTool": [{
                        "matcher": ".*",
                        "hooks": [{
                            "type": "command",
                            "command": format!("agentcity-cli hook --agent gemini-cli --url {url} --token {token}")
                        }]
                    }],
                    "AfterTool": [{
                        "matcher": ".*",
                        "hooks": [{
                            "type": "command",
                            "command": format!("agentcity-cli hook --agent gemini-cli --url {url} --token {token}")
                        }]
                    }]
                }
            }))
            .unwrap_or_default(),
        },
        "otlp" => AgentHookSnippet {
            agent_id: "otlp".to_string(),
            title: "OpenTelemetry OTLP/HTTP Environment Variables".to_string(),
            format: "shell".to_string(),
            target_path: None,
            snippet: format!(
                "export OTEL_EXPORTER_OTLP_PROTOCOL=\"http/json\"\n\
                 export OTEL_EXPORTER_OTLP_ENDPOINT=\"{url}\"\n\
                 export OTEL_EXPORTER_OTLP_TRACES_ENDPOINT=\"{url}/v1/traces\"\n\
                 export OTEL_EXPORTER_OTLP_HEADERS=\"Authorization=Bearer {token}\""
            ),
        },
        "dropfolder" => AgentHookSnippet {
            agent_id: "dropfolder".to_string(),
            title: "Drop Folder JSONL (~/.agentcity/trails/)".to_string(),
            format: "shell".to_string(),
            target_path: Some("~/.agentcity/trails/my-agent/session-1.jsonl".to_string()),
            snippet: "mkdir -p ~/.agentcity/trails/my-agent\n\
                 echo '{\"cwd\":\"/path/to/repo\",\"filePath\":\"src/main.ts\",\"kind\":\"edit\",\"toolName\":\"edit_file\"}' >> ~/.agentcity/trails/my-agent/session-1.jsonl".to_string(),
        },
        "curl" => AgentHookSnippet {
            agent_id: "curl".to_string(),
            title: "HTTP POST via curl".to_string(),
            format: "shell".to_string(),
            target_path: None,
            snippet: format!(
                "curl -X POST {url}/v1/agent-events \\\n  \
                 -H 'Content-Type: application/json' \\\n  \
                 -H 'Authorization: Bearer {token}' \\\n  \
                 -d '{{\"agentId\":\"custom-agent\",\"sessionId\":\"s1\",\"cwd\":\"/path/to/repo\",\"filePath\":\"src/app.ts\",\"kind\":\"edit\",\"toolName\":\"edit_file\"}}'"
            ),
        },
        other => AgentHookSnippet {
            agent_id: other.to_string(),
            title: format!("Hook / HTTP Ingest for {other}"),
            format: "shell".to_string(),
            target_path: None,
            snippet: format!(
                "export AGENTCITY_INGEST_URL=\"{url}\"\n\
                 export AGENTCITY_INGEST_TOKEN=\"{token}\"\n\
                 agentcity-cli hook --agent {other}"
            ),
        },
    }
}
