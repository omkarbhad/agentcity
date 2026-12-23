//! VS Code / IDE Extension providers:
//! - Cline (`globalStorage/saoudrizwan.claude-dev/tasks/<task-id>/`)
//! - Roo Code (`globalStorage/RooVeterinaryInc.roo-cline/tasks/<task-id>/`)
//! - Windsurf (`workspaceStorage/<hash>/workspace.json` + read-only `state.vscdb`)

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::Value;

use crate::agents::providers::{
    decode_file_uri, file_identity, file_idle_duration, file_mtime_ms, map_generic_tool_call,
    normalize_ts_ms, open_readonly_sqlite, path_matches_root, paths_overlap,
    push_file_session_poll, redact_and_cap_summary, relative_to_root, IncrementalRead,
    ProviderPollOutput, SESSION_WINDOW,
};
use crate::agents::types::{
    build_session_from_events, format_ts_ms, make_session_id, parse_ts_ms, AgentEvent,
    AgentEventKind, ACTIVE_WINDOW_SECS,
};
use crate::analysis::db::{AgentCursorRecord, AgentPollWrite, AgentSessionRecord, NewAgentEvent};

pub const CLINE_AGENT_ID: &str = "cline";
pub const ROO_AGENT_ID: &str = "roo-code";
pub const WINDSURF_AGENT_ID: &str = "windsurf";

const CLINE_EXT_ID: &str = "saoudrizwan.claude-dev";
const ROO_EXT_ID: &str = "RooVeterinaryInc.roo-cline";

fn ide_user_dirs() -> Vec<PathBuf> {
    let mut dirs_out = Vec::new();
    let ides = ["Code", "Code - Insiders", "Cursor", "Windsurf"];
    if let Some(config) = dirs::config_dir() {
        for ide in ides {
            dirs_out.push(config.join(ide).join("User"));
        }
    }
    if let Some(home) = dirs::home_dir() {
        for ide in ides {
            let mac = home.join("Library/Application Support").join(ide).join("User");
            if !dirs_out.contains(&mac) {
                dirs_out.push(mac);
            }
            let linux = home.join(".config").join(ide).join("User");
            if !dirs_out.contains(&linux) {
                dirs_out.push(linux);
            }
        }
    }
    dirs_out
}

pub fn default_cline_tasks_dirs() -> Vec<PathBuf> {
    let mut dirs_out = Vec::new();
    if let Ok(dir) = std::env::var("CLINE_TASKS_DIR") {
        let trimmed = dir.trim();
        if !trimmed.is_empty() {
            dirs_out.push(PathBuf::from(trimmed));
        }
    }
    for user_dir in ide_user_dirs() {
        dirs_out.push(user_dir.join("globalStorage").join(CLINE_EXT_ID).join("tasks"));
    }
    dirs_out
}

pub fn default_roo_tasks_dirs() -> Vec<PathBuf> {
    let mut dirs_out = Vec::new();
    if let Ok(dir) = std::env::var("ROO_CODE_TASKS_DIR") {
        let trimmed = dir.trim();
        if !trimmed.is_empty() {
            dirs_out.push(PathBuf::from(trimmed));
        }
    }
    for user_dir in ide_user_dirs() {
        dirs_out.push(user_dir.join("globalStorage").join(ROO_EXT_ID).join("tasks"));
    }
    dirs_out
}

pub fn default_windsurf_storage_dirs() -> Vec<PathBuf> {
    let mut dirs_out = Vec::new();
    if let Ok(dir) = std::env::var("WINDSURF_STORAGE_DIR") {
        let trimmed = dir.trim();
        if !trimmed.is_empty() {
            dirs_out.push(PathBuf::from(trimmed));
        }
    }
    if let Some(config) = dirs::config_dir() {
        dirs_out.push(config.join("Windsurf/User/workspaceStorage"));
    }
    if let Some(home) = dirs::home_dir() {
        let mac = home.join("Library/Application Support/Windsurf/User/workspaceStorage");
        if !dirs_out.contains(&mac) {
            dirs_out.push(mac);
        }
        let linux = home.join(".config/Windsurf/User/workspaceStorage");
        if !dirs_out.contains(&linux) {
            dirs_out.push(linux);
        }
    }
    dirs_out
}

// ── Cline & Roo Code XML + JSON Task History Parsing ───────────────────────

static XML_TOOL_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(
        r"(?s)<(read_file|write_to_file|replace_in_file|apply_diff|insert_content|search_files|list_files|execute_command|new_task)>(.*?)</(?:read_file|write_to_file|replace_in_file|apply_diff|insert_content|search_files|list_files|execute_command|new_task)>",
    )
    .expect("valid cline xml tool regex")
});

fn extract_xml_tag(body: &str, tag: &str) -> Option<String> {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let start = body.find(&open)? + open.len();
    let end = body[start..].find(&close)?;
    let inner = body[start..start + end].trim();
    (!inner.is_empty()).then(|| inner.to_string())
}

fn parse_xml_tools(
    text: &str,
    ts_ms: i64,
    root: &Path,
    task_cwd: Option<&Path>,
    session_in_root: bool,
    out: &mut Vec<NewAgentEvent>,
) {
    for cap in XML_TOOL_RE.captures_iter(text) {
        let tool = &cap[1];
        let body = &cap[2];
        let mut args = serde_json::Map::new();
        if let Some(p) = extract_xml_tag(body, "path") {
            args.insert("path".to_string(), Value::String(p));
        }
        if let Some(c) = extract_xml_tag(body, "content") {
            args.insert("content".to_string(), Value::String(c));
        }
        if let Some(cmd) = extract_xml_tag(body, "command") {
            args.insert("command".to_string(), Value::String(cmd));
        }
        if let Some(regex_q) = extract_xml_tag(body, "regex") {
            args.insert("regex".to_string(), Value::String(regex_q));
        }
        if let Some(msg) = extract_xml_tag(body, "message") {
            args.insert("message".to_string(), Value::String(msg));
        }
        let val = Value::Object(args);
        if let Some(ev) = map_generic_tool_call(
            tool,
            &val,
            ts_ms,
            root,
            task_cwd,
            session_in_root,
            false,
        ) {
            out.push(ev);
        }
    }
}

fn detect_task_cwd(task_dir: &Path, messages: &[Value]) -> Option<PathBuf> {
    // 1. Optional task_metadata.json
    if let Ok(raw) = fs::read_to_string(task_dir.join("task_metadata.json")) {
        if let Ok(v) = serde_json::from_str::<Value>(&raw) {
            for key in ["cwd", "workspacePath", "workspace", "root", "projectPath"] {
                if let Some(s) = v[key].as_str().filter(|s| !s.trim().is_empty()) {
                    return decode_file_uri(s);
                }
            }
        }
    }
    // 2. Look for "Current Working Directory" hint inside early conversation text
    static CWD_HINT_RE: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r"(?i)(?:Current Working Directory|Workspace Root|cwd)[:\s]+\(?([^\n\r)]+)\)?")
            .expect("valid cwd hint regex")
    });
    for msg in messages.iter().take(4) {
        if let Some(cwd) = msg["cwd"].as_str().filter(|s| !s.trim().is_empty()) {
            return Some(PathBuf::from(cwd));
        }
        let text = match &msg["content"] {
            Value::String(s) => s.as_str(),
            Value::Array(arr) => arr
                .first()
                .and_then(|item| item["text"].as_str())
                .unwrap_or(""),
            _ => "",
        };
        if let Some(cap) = CWD_HINT_RE.captures(text) {
            let candidate = cap[1].trim().trim_matches('`').trim_matches('"');
            if Path::new(candidate).is_absolute() {
                return Some(PathBuf::from(candidate));
            }
        }
    }
    None
}

pub fn poll_cline_like_tasks_dir(
    tasks_dir: &Path,
    agent_id: &str,
    project_id: Option<&str>,
    root: &Path,
    cursors: &HashMap<String, AgentCursorRecord>,
    now_ms: i64,
    enforce_window: bool,
) -> ProviderPollOutput {
    let mut output = ProviderPollOutput::default();
    let Ok(entries) = fs::read_dir(tasks_dir) else {
        return output;
    };

    for entry in entries.flatten() {
        let task_dir = entry.path();
        if !task_dir.is_dir() {
            continue;
        }
        let task_id = entry.file_name().to_string_lossy().into_owned();
        let history_path = task_dir.join("api_conversation_history.json");
        let ui_path = task_dir.join("ui_messages.json");
        let primary_path = if history_path.is_file() {
            history_path
        } else if ui_path.is_file() {
            ui_path
        } else {
            continue;
        };

        let Ok(meta) = fs::metadata(&primary_path) else {
            continue;
        };
        if enforce_window && file_idle_duration(&meta) > SESSION_WINDOW {
            continue;
        }

        let file_size = meta.len();
        let file_id = file_identity(&meta);
        let mtime_ms = file_mtime_ms(&meta);
        let key = primary_path.to_string_lossy().into_owned();
        let existing = cursors.get(&key);

        if let Some(c) = existing {
            if c.file_size == file_size && c.mtime_ms == mtime_ms && c.file_id == file_id {
                continue;
            }
        }

        let Ok(raw) = fs::read_to_string(&primary_path) else {
            continue;
        };
        let Ok(doc) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        let Some(messages) = doc.as_array() else {
            continue;
        };

        let task_cwd = detect_task_cwd(&task_dir, messages);
        if let Some(ref cwd) = task_cwd {
            if !paths_overlap(cwd, root) {
                continue;
            }
        }
        let session_in_root = task_cwd
            .as_deref()
            .is_some_and(|c| path_matches_root(root, c));

        let mut events = Vec::new();
        for (idx, msg) in messages.iter().enumerate() {
            let msg_ts = msg["ts"]
                .as_i64()
                .or_else(|| msg["timestamp"].as_i64())
                .map(normalize_ts_ms)
                .or_else(|| msg["timestamp"].as_str().and_then(parse_ts_ms))
                .unwrap_or_else(|| mtime_ms.saturating_sub((messages.len() - idx) as i64 * 1000));

            match &msg["content"] {
                Value::String(text) => {
                    parse_xml_tools(
                        text,
                        msg_ts,
                        root,
                        task_cwd.as_deref(),
                        session_in_root,
                        &mut events,
                    );
                }
                Value::Array(items) => {
                    for item in items {
                        match item["type"].as_str().unwrap_or_default() {
                            "tool_use" => {
                                if let Some(name) = item["name"].as_str() {
                                    if let Some(ev) = map_generic_tool_call(
                                        name,
                                        &item["input"],
                                        msg_ts,
                                        root,
                                        task_cwd.as_deref(),
                                        session_in_root,
                                        false,
                                    ) {
                                        events.push(ev);
                                    }
                                }
                            }
                            "text" => {
                                if let Some(text) = item["text"].as_str() {
                                    parse_xml_tools(
                                        text,
                                        msg_ts,
                                        root,
                                        task_cwd.as_deref(),
                                        session_in_root,
                                        &mut events,
                                    );
                                }
                            }
                            _ => {}
                        }
                    }
                }
                _ => {
                    // ui_messages.json format: `{ say: "tool", text: "{\"tool\":\"editedExistingFile\",\"path\":...}" }`
                    if let Some(text) = msg["text"].as_str() {
                        if let Ok(inner) = serde_json::from_str::<Value>(text) {
                            if let Some(tool) = inner["tool"].as_str() {
                                let mapped_name = match tool {
                                    "editedExistingFile" => "edit_file",
                                    "newFileCreated" => "write_file",
                                    "readFile" => "read_file",
                                    "listFilesTopLevel" | "listFilesRecursive" | "searchFiles" => {
                                        "search_files"
                                    }
                                    other => other,
                                };
                                if let Some(ev) = map_generic_tool_call(
                                    mapped_name,
                                    &inner,
                                    msg_ts,
                                    root,
                                    task_cwd.as_deref(),
                                    session_in_root,
                                    false,
                                ) {
                                    events.push(ev);
                                }
                            }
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
            agent_id,
            &task_id,
            None,
            &primary_path,
            &read,
            events,
            now_ms,
        );
    }

    output
}

// ── Windsurf Workspace Storage Provider ────────────────────────────────────

fn read_workspace_folder(ws_dir: &Path) -> Option<PathBuf> {
    let raw = fs::read_to_string(ws_dir.join("workspace.json")).ok()?;
    let val = serde_json::from_str::<Value>(&raw).ok()?;
    let uri = val["folder"]
        .as_str()
        .or_else(|| val["workspace"].as_str())?;
    decode_file_uri(uri)
}

fn parse_windsurf_value(
    val: &Value,
    root: &Path,
    ws_root: &Path,
    fallback_ts_ms: i64,
    events_by_session: &mut HashMap<String, Vec<NewAgentEvent>>,
) {
    let session_in_root = path_matches_root(root, ws_root);

    let parse_steps = |sid: &str, steps: &[Value], out: &mut HashMap<String, Vec<NewAgentEvent>>| {
        let bucket = out.entry(sid.to_string()).or_default();
        for step in steps {
            let ts_ms = step["timestamp"]
                .as_i64()
                .or_else(|| step["tsMs"].as_i64())
                .map(normalize_ts_ms)
                .or_else(|| step["timestamp"].as_str().and_then(parse_ts_ms))
                .unwrap_or(fallback_ts_ms);

            if let Some(tool) = step["tool"]
                .as_str()
                .or_else(|| step["toolName"].as_str())
                .or_else(|| step["type"].as_str())
            {
                let input = if step["args"].is_object() {
                    &step["args"]
                } else if step["input"].is_object() {
                    &step["input"]
                } else {
                    step
                };
                if let Some(ev) = map_generic_tool_call(
                    tool,
                    input,
                    ts_ms,
                    root,
                    Some(ws_root),
                    session_in_root,
                    step["status"].as_str() == Some("error"),
                ) {
                    bucket.push(ev);
                    continue;
                }
            }

            // Fallback: step with explicit filePath + action/kind
            if let Some(fp) = step["filePath"]
                .as_str()
                .or_else(|| step["file_path"].as_str())
                .or_else(|| step["path"].as_str())
            {
                if let Some(rel) = relative_to_root(root, fp, Some(ws_root)) {
                    let kind = step["kind"]
                        .as_str()
                        .or_else(|| step["action"].as_str())
                        .map(AgentEventKind::from_str_lossy)
                        .unwrap_or(AgentEventKind::Edit);
                    let summary = step["summary"]
                        .as_str()
                        .map(redact_and_cap_summary)
                        .filter(|s| !s.is_empty());
                    bucket.push(NewAgentEvent {
                        ts_ms,
                        kind: kind.as_str().to_string(),
                        file_path: Some(rel),
                        tool_name: step["toolName"]
                            .as_str()
                            .unwrap_or("cascade")
                            .to_string(),
                        summary,
                        lines_added: None,
                        lines_removed: None,
                    });
                }
            }
        }
    };

    if let Some(threads) = val["threads"]
        .as_array()
        .or_else(|| val["trajectories"].as_array())
        .or_else(|| val["cascades"].as_array())
    {
        for (idx, thread) in threads.iter().enumerate() {
            let sid = thread["id"]
                .as_str()
                .or_else(|| thread["cascadeId"].as_str())
                .map(str::to_string)
                .unwrap_or_else(|| format!("cascade-{idx}"));
            if let Some(steps) = thread["steps"]
                .as_array()
                .or_else(|| thread["events"].as_array())
            {
                parse_steps(&sid, steps, events_by_session);
            }
        }
    } else if let Some(steps) = val["steps"]
        .as_array()
        .or_else(|| val["events"].as_array())
    {
        let sid = val["id"]
            .as_str()
            .or_else(|| val["cascadeId"].as_str())
            .unwrap_or("cascade-main");
        parse_steps(sid, steps, events_by_session);
    }
}

pub fn poll_windsurf_storage_dir(
    storage_dir: &Path,
    project_id: Option<&str>,
    root: &Path,
    cursors: &HashMap<String, AgentCursorRecord>,
    now_ms: i64,
    enforce_window: bool,
) -> ProviderPollOutput {
    let mut output = ProviderPollOutput::default();
    let Ok(entries) = fs::read_dir(storage_dir) else {
        return output;
    };

    for entry in entries.flatten() {
        let ws_dir = entry.path();
        if !ws_dir.is_dir() {
            continue;
        }
        let Some(ws_root) = read_workspace_folder(&ws_dir) else {
            continue;
        };
        if !paths_overlap(&ws_root, root) {
            continue;
        }

        let db_path = ws_dir.join("state.vscdb");
        let Ok(meta) = fs::metadata(&db_path) else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        if enforce_window && file_idle_duration(&meta) > SESSION_WINDOW {
            continue;
        }

        let file_size = meta.len();
        let file_id = file_identity(&meta);
        let mtime_ms = file_mtime_ms(&meta);
        let source_key = db_path.to_string_lossy().into_owned();
        let existing = cursors.get(&source_key);

        if let Some(c) = existing {
            if c.file_size == file_size && c.mtime_ms == mtime_ms && c.file_id == file_id {
                continue;
            }
        }

        let Some(conn) = open_readonly_sqlite(&db_path) else {
            continue;
        };
        let Ok(mut stmt) = conn.prepare(
            "SELECT key, value FROM ItemTable
              WHERE lower(key) LIKE '%cascade%'
                 OR lower(key) LIKE '%codeium%'
                 OR lower(key) LIKE '%trajectory%'",
        ) else {
            continue;
        };

        let mut events_by_session: HashMap<String, Vec<NewAgentEvent>> = HashMap::new();
        let Ok(rows) = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        else {
            continue;
        };
        for row in rows.flatten() {
            let (_k, raw_val) = row;
            if let Ok(val) = serde_json::from_str::<Value>(&raw_val) {
                parse_windsurf_value(&val, root, &ws_root, mtime_ms, &mut events_by_session);
            }
        }

        if let Some(pid) = project_id {
            let mut reset_session_ids = Vec::new();
            let mut session_records = Vec::new();
            let mut new_events = Vec::new();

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
                let composite_id = make_session_id(Some(pid), WINDSURF_AGENT_ID, &ext_id);
                if existing.is_some() {
                    reset_session_ids.push(composite_id.clone());
                }
                let started = events
                    .iter()
                    .map(|e| e.ts_ms)
                    .filter(|&t| t > 0)
                    .min()
                    .unwrap_or(mtime_ms);
                let last_ts = events.iter().map(|e| e.ts_ms).max().unwrap_or(mtime_ms);
                let idle_secs = ((now_ms - last_ts).max(0) / 1000) as u64;
                session_records.push(AgentSessionRecord {
                    id: composite_id.clone(),
                    project_id: pid.to_string(),
                    agent_id: WINDSURF_AGENT_ID.to_string(),
                    external_id: ext_id,
                    parent_session_id: None,
                    source_path: Some(source_key.clone()),
                    started_at_ms: started,
                    last_event_at_ms: last_ts,
                    status: if idle_secs <= ACTIVE_WINDOW_SECS {
                        "active"
                    } else {
                        "idle"
                    }
                    .to_string(),
                });
                new_events.push((composite_id, events));
            }

            if !session_records.is_empty() || existing.is_some() {
                output.writes.push(AgentPollWrite {
                    reset_session_ids,
                    sessions: session_records,
                    new_events,
                    cursor: Some(AgentCursorRecord {
                        project_id: pid.to_string(),
                        source_path: source_key,
                        agent_id: WINDSURF_AGENT_ID.to_string(),
                        byte_offset: file_size,
                        last_rowid: 0,
                        file_size,
                        file_id,
                        mtime_ms,
                        turn: None,
                    }),
                });
            }
        } else {
            for (ext_id, events) in events_by_session {
                if events.is_empty() {
                    continue;
                }
                let last_ts = events.iter().map(|e| e.ts_ms).max().unwrap_or(mtime_ms);
                let mapped: Vec<AgentEvent> = events
                    .into_iter()
                    .enumerate()
                    .map(|(i, e)| AgentEvent {
                        seq: (i + 1) as i64,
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
                    WINDSURF_AGENT_ID.to_string(),
                    make_session_id(None, WINDSURF_AGENT_ID, &ext_id),
                    None,
                    last_ts,
                    now_ms,
                    mapped,
                ));
            }
        }
    }

    output
}

pub fn poll_cline_default(
    project_id: Option<&str>,
    root: &Path,
    cursors: &HashMap<String, AgentCursorRecord>,
    now_ms: i64,
) -> ProviderPollOutput {
    let mut output = ProviderPollOutput::default();
    for dir in default_cline_tasks_dirs() {
        if dir.is_dir() {
            output.extend(poll_cline_like_tasks_dir(
                &dir,
                CLINE_AGENT_ID,
                project_id,
                root,
                cursors,
                now_ms,
                true,
            ));
        }
    }
    output
}

pub fn poll_roo_default(
    project_id: Option<&str>,
    root: &Path,
    cursors: &HashMap<String, AgentCursorRecord>,
    now_ms: i64,
) -> ProviderPollOutput {
    let mut output = ProviderPollOutput::default();
    for dir in default_roo_tasks_dirs() {
        if dir.is_dir() {
            output.extend(poll_cline_like_tasks_dir(
                &dir,
                ROO_AGENT_ID,
                project_id,
                root,
                cursors,
                now_ms,
                true,
            ));
        }
    }
    output
}

pub fn poll_windsurf_default(
    project_id: Option<&str>,
    root: &Path,
    cursors: &HashMap<String, AgentCursorRecord>,
    now_ms: i64,
) -> ProviderPollOutput {
    let mut output = ProviderPollOutput::default();
    for dir in default_windsurf_storage_dirs() {
        if dir.is_dir() {
            output.extend(poll_windsurf_storage_dir(
                &dir, project_id, root, cursors, now_ms, true,
            ));
        }
    }
    output
}

pub fn discover_cline(root: Option<&Path>) -> (Vec<String>, usize, usize) {
    discover_tasks_dirs(&default_cline_tasks_dirs(), root)
}

pub fn discover_roo(root: Option<&Path>) -> (Vec<String>, usize, usize) {
    discover_tasks_dirs(&default_roo_tasks_dirs(), root)
}

fn discover_tasks_dirs(dirs: &[PathBuf], root: Option<&Path>) -> (Vec<String>, usize, usize) {
    let mut detected = Vec::new();
    let mut total = 0usize;
    let mut project = 0usize;
    for dir in dirs {
        if !dir.is_dir() {
            continue;
        }
        detected.push(dir.to_string_lossy().into_owned());
        if let Ok(entries) = fs::read_dir(dir) {
            for entry in entries.flatten() {
                let task_dir = entry.path();
                if !task_dir.is_dir() {
                    continue;
                }
                total += 1;
                if let Some(r) = root {
                    if let Ok(raw) = fs::read_to_string(task_dir.join("task_metadata.json")) {
                        if let Ok(v) = serde_json::from_str::<Value>(&raw) {
                            if let Some(cwd) = v["cwd"]
                                .as_str()
                                .or_else(|| v["workspacePath"].as_str())
                                .and_then(decode_file_uri)
                            {
                                if paths_overlap(&cwd, r) {
                                    project += 1;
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

pub fn discover_windsurf(root: Option<&Path>) -> (Vec<String>, usize, usize) {
    let mut detected = Vec::new();
    let mut total = 0usize;
    let mut project = 0usize;
    for dir in default_windsurf_storage_dirs() {
        if !dir.is_dir() {
            continue;
        }
        detected.push(dir.to_string_lossy().into_owned());
        if let Ok(entries) = fs::read_dir(&dir) {
            for entry in entries.flatten() {
                let ws_dir = entry.path();
                if !ws_dir.is_dir() || !ws_dir.join("state.vscdb").is_file() {
                    continue;
                }
                total += 1;
                if let (Some(r), Some(ws_root)) = (root, read_workspace_folder(&ws_dir)) {
                    if paths_overlap(&ws_root, r) {
                        project += 1;
                    }
                }
            }
        }
    }
    (detected, total, project)
}
