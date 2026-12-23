//! Canonical data types and full built-in agent profile catalog.

use std::collections::HashMap;

use chrono::{DateTime, SecondsFormat, Utc};
use serde::{Deserialize, Serialize};

use crate::agents::turn::{Turn, TurnReader, TurnState};
use crate::analysis::db::{AgentEventRecord, AgentProfileRecord, AgentSessionWithEvents};

/// A session whose latest event is within this window counts as active now.
pub const ACTIVE_WINDOW_SECS: u64 = 120;
/// Maximum rolled-up files returned per session.
pub const MAX_FILES_PER_SESSION: usize = 400;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AgentEventKind {
    Read,
    Edit,
    Create,
    Delete,
    Search,
    Command,
    Subagent,
    Error,
}

impl AgentEventKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Read => "read",
            Self::Edit => "edit",
            Self::Create => "create",
            Self::Delete => "delete",
            Self::Search => "search",
            Self::Command => "command",
            Self::Subagent => "subagent",
            Self::Error => "error",
        }
    }

    pub fn from_str_lossy(value: &str) -> Self {
        match value.trim().to_ascii_lowercase().as_str() {
            "read" | "view" | "open" | "cat" => Self::Read,
            "edit" | "modify" | "update" | "patch" | "replace" | "apply_diff" => Self::Edit,
            "create" | "write" | "add" | "new" => Self::Create,
            "delete" | "remove" | "rm" | "unlink" => Self::Delete,
            "search" | "grep" | "glob" | "find" | "ripgrep" | "list" => Self::Search,
            "command" | "bash" | "shell" | "exec" | "terminal" | "run" => Self::Command,
            "subagent" | "agent" | "task" | "delegate" => Self::Subagent,
            "error" | "fail" | "failed" | "err" => Self::Error,
            _ => Self::Read,
        }
    }

    pub fn is_file_edit(self) -> bool {
        matches!(self, Self::Edit | Self::Create | Self::Delete)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentEvent {
    #[serde(default)]
    pub seq: i64,
    #[serde(default)]
    pub ts_ms: i64,
    #[serde(default)]
    pub at: String,
    pub kind: AgentEventKind,
    #[serde(default)]
    pub file_path: Option<String>,
    #[serde(default)]
    pub tool_name: String,
    #[serde(default)]
    pub summary: Option<String>,
    #[serde(default)]
    pub lines_added: Option<i64>,
    #[serde(default)]
    pub lines_removed: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentFile {
    pub path: String,
    pub edited: bool,
    pub edits: u32,
    pub at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSession {
    pub agent: String,
    pub id: String,
    pub parent_session_id: Option<String>,
    pub active: bool,
    pub idle_seconds: u64,
    pub current_file: Option<String>,
    pub files: Vec<AgentFile>,
    pub events: Vec<AgentEvent>,
    /// What the log says the agent is doing; `None` for agents whose log does not.
    #[serde(default)]
    pub turn: Option<Turn>,
    /// The name of the conversation, and the app that runs the agent, when known.
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub app: Option<String>,
}

impl AgentSession {
    /// Replaces the guess from the clock with what the log itself says.
    pub fn with_turn(mut self, turn: Option<Turn>, now_ms: i64) -> Self {
        if let Some(turn) = &turn {
            self.active = turn.is_active(now_ms);
            // Agents go on writing small notes into a log after the turn is over.
            if turn.state == TurnState::Done {
                self.idle_seconds = ((now_ms - turn.since_ms).max(0) / 1000) as u64;
            }
        }
        self.turn = turn;
        self
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AgentSourceKind {
    Builtin,
    Jsonl,
    Regex,
    Sqlite,
    Hook,
    Otlp,
    Dropfolder,
}

impl AgentSourceKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Builtin => "builtin",
            Self::Jsonl => "jsonl",
            Self::Regex => "regex",
            Self::Sqlite => "sqlite",
            Self::Hook => "hook",
            Self::Otlp => "otlp",
            Self::Dropfolder => "dropfolder",
        }
    }

    pub fn from_str_lossy(value: &str) -> Self {
        match value.trim().to_ascii_lowercase().as_str() {
            "builtin" => Self::Builtin,
            "jsonl" => Self::Jsonl,
            "regex" => Self::Regex,
            "sqlite" => Self::Sqlite,
            "hook" => Self::Hook,
            "otlp" => Self::Otlp,
            "dropfolder" => Self::Dropfolder,
            _ => Self::Jsonl,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentProfile {
    pub id: String,
    pub name: String,
    pub color: String,
    #[serde(default = "default_icon")]
    pub icon: String,
    #[serde(default)]
    pub builtin: bool,
    #[serde(default = "default_true")]
    pub enabled: bool,
    pub source_kind: AgentSourceKind,
    #[serde(default = "default_config")]
    pub config: serde_json::Value,
}

fn default_icon() -> String {
    "robot".to_string()
}

fn default_true() -> bool {
    true
}

fn default_config() -> serde_json::Value {
    serde_json::json!({})
}

impl AgentProfile {
    pub fn from_record(rec: AgentProfileRecord) -> Self {
        let config = serde_json::from_str(&rec.config_json)
            .unwrap_or_else(|_| serde_json::json!({}));
        Self {
            id: rec.id,
            name: rec.name,
            color: rec.color,
            icon: rec.icon,
            builtin: rec.builtin,
            enabled: rec.enabled,
            source_kind: AgentSourceKind::from_str_lossy(&rec.source_kind),
            config,
        }
    }

    pub fn to_record(&self) -> AgentProfileRecord {
        AgentProfileRecord {
            id: self.id.clone(),
            name: self.name.clone(),
            color: self.color.clone(),
            icon: self.icon.clone(),
            builtin: self.builtin,
            enabled: self.enabled,
            source_kind: self.source_kind.as_str().to_string(),
            config_json: serde_json::to_string(&self.config).unwrap_or_else(|_| "{}".to_string()),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredAgent {
    pub id: String,
    pub name: String,
    pub detected: bool,
    pub enabled: bool,
    pub detected_paths: Vec<String>,
    pub total_sessions: usize,
    pub project_sessions: usize,
    pub supports_hook_install: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TestProfileResult {
    pub matched_events: Vec<AgentEvent>,
    pub skipped_lines: usize,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentHookSnippet {
    pub agent_id: String,
    pub title: String,
    pub format: String,
    pub snippet: String,
    pub target_path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IngestServerStatus {
    pub enabled: bool,
    pub running: bool,
    pub port: u16,
    pub token: String,
    pub drop_folder_path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentActivity {
    pub sessions: Vec<AgentSession>,
    pub uncommitted: Vec<String>,
    pub profiles: Vec<AgentProfile>,
}

/// Complete built-in agent profile catalog (the PC providers, and T3 Code, which runs several of them).
pub fn builtin_profiles() -> Vec<AgentProfile> {
    let entries: &[(&str, &str, &str)] = &[
        ("claude", "Claude Code", "#d97757"),
        ("codex", "Codex", "#5b7cfa"),
        ("cursor", "Cursor", "#22d3ee"),
        ("opencode", "OpenCode", "#6366f1"),
        ("antigravity", "Antigravity", "#3b82f6"),
        ("gemini-cli", "Gemini CLI", "#4285f4"),
        ("cline", "Cline", "#a855f7"),
        ("roo-code", "Roo Code", "#ec4899"),
        ("windsurf", "Windsurf", "#06b6d4"),
        ("copilot", "Copilot CLI", "#6e7681"),
        ("aider", "Aider", "#84cc16"),
        ("goose", "Goose", "#f59e0b"),
        ("amp", "Amp", "#f97316"),
        ("zed", "Zed Agent", "#0ea5e9"),
        ("t3code", "T3 Code", "#8b8f98"),
    ];
    entries
        .iter()
        .map(|(id, name, color)| AgentProfile {
            id: (*id).to_string(),
            name: (*name).to_string(),
            color: (*color).to_string(),
            icon: "robot".to_string(),
            builtin: true,
            enabled: true,
            source_kind: AgentSourceKind::Builtin,
            config: serde_json::json!({}),
        })
        .collect()
}

pub fn is_builtin_agent_id(id: &str) -> bool {
    matches!(
        id,
        "claude"
            | "codex"
            | "cursor"
            | "opencode"
            | "antigravity"
            | "gemini-cli"
            | "cline"
            | "roo-code"
            | "windsurf"
            | "copilot"
            | "aider"
            | "goose"
            | "amp"
            | "zed"
            | "t3code"
    )
}

pub fn supports_hook_install(id: &str) -> bool {
    matches!(id, "claude" | "codex" | "cursor" | "gemini-cli")
}

/// Deterministic pleasant hex color for a custom/drop-folder agent ID.
pub fn color_for_agent_id(id: &str) -> String {
    const PALETTE: &[&str] = &[
        "#f59e0b", "#ec4899", "#8b5cf6", "#14b8a6", "#06b6d4", "#84cc16", "#f97316", "#e11d48",
    ];
    let hash = id
        .bytes()
        .fold(5381u64, |acc, b| acc.wrapping_mul(33).wrapping_add(b as u64));
    PALETTE[(hash as usize) % PALETTE.len()].to_string()
}

/// Human-friendly title from an arbitrary agent slug (e.g. `"my-agent"` -> `"My Agent"`).
pub fn display_name_for_agent_id(id: &str) -> String {
    let words: Vec<String> = id
        .split(['-', '_', ' '])
        .filter(|part| !part.is_empty())
        .map(|part| {
            let mut chars = part.chars();
            match chars.next() {
                Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
                None => String::new(),
            }
        })
        .collect();
    if words.is_empty() {
        id.to_string()
    } else {
        words.join(" ")
    }
}

/// Composite session ID scoped to a single project: `"{project_id}:{agent_id}:{external_id}"`.
pub fn make_session_id(project_id: Option<&str>, agent_id: &str, external_id: &str) -> String {
    let scope = project_id.unwrap_or("ephemeral");
    format!("{scope}:{agent_id}:{external_id}")
}

pub fn format_ts_ms(ts_ms: i64) -> String {
    DateTime::<Utc>::from_timestamp_millis(ts_ms)
        .unwrap_or_else(Utc::now)
        .to_rfc3339_opts(SecondsFormat::Millis, true)
}

pub fn parse_ts_ms(at: &str) -> Option<i64> {
    let trimmed = at.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(trimmed) {
        return Some(dt.timestamp_millis());
    }
    if let Ok(n) = trimmed.parse::<i64>() {
        if n > 1_000_000_000_000_000 {
            // microseconds or nanoseconds
            if n > 1_000_000_000_000_000_000 {
                return Some(n / 1_000_000);
            }
            return Some(n / 1_000);
        } else if n > 1_000_000_000_000 {
            return Some(n);
        } else if n > 1_000_000_000 {
            return Some(n * 1000);
        }
    }
    if let Ok(naive) = chrono::NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%d %H:%M:%S") {
        return Some(naive.and_utc().timestamp_millis());
    }
    None
}

pub fn event_from_record(rec: AgentEventRecord) -> AgentEvent {
    AgentEvent {
        seq: rec.seq,
        ts_ms: rec.ts_ms,
        at: format_ts_ms(rec.ts_ms),
        kind: AgentEventKind::from_str_lossy(&rec.kind),
        file_path: rec.file_path,
        tool_name: rec.tool_name,
        summary: rec.summary,
        lines_added: rec.lines_added,
        lines_removed: rec.lines_removed,
    }
}

pub fn build_session_from_events(
    agent: String,
    id: String,
    parent_session_id: Option<String>,
    last_event_at_ms: i64,
    now_ms: i64,
    events: Vec<AgentEvent>,
) -> AgentSession {
    let mut file_map: HashMap<String, AgentFile> = HashMap::new();
    let mut current_file: Option<String> = None;

    for ev in &events {
        if let Some(ref path) = ev.file_path {
            let entry = file_map.entry(path.clone()).or_insert_with(|| AgentFile {
                path: path.clone(),
                edited: false,
                edits: 0,
                at: String::new(),
            });
            if ev.kind.is_file_edit() {
                entry.edited = true;
                entry.edits += 1;
            }
            entry.at = ev.at.clone();
            current_file = Some(path.clone());
        }
    }

    let mut files: Vec<AgentFile> = file_map.into_values().collect();
    files.sort_by(|a, b| b.at.cmp(&a.at).then_with(|| a.path.cmp(&b.path)));
    files.truncate(MAX_FILES_PER_SESSION);

    let effective_last = events
        .last()
        .map(|e| e.ts_ms.max(last_event_at_ms))
        .unwrap_or(last_event_at_ms);
    let idle_seconds = ((now_ms - effective_last).max(0) / 1000) as u64;

    AgentSession {
        agent,
        id,
        parent_session_id,
        active: idle_seconds <= ACTIVE_WINDOW_SECS,
        idle_seconds,
        current_file,
        files,
        events,
        turn: None,
        title: None,
        app: None,
    }
}

pub fn session_from_db_record(row: AgentSessionWithEvents, now_ms: i64) -> AgentSession {
    let events: Vec<AgentEvent> = row.events.into_iter().map(event_from_record).collect();
    let turn = TurnReader::from_json(row.turn.as_deref()).0;
    build_session_from_events(
        row.session.agent_id,
        row.session.id,
        row.session.parent_session_id,
        row.session.last_event_at_ms,
        now_ms,
        events,
    )
    .with_turn(turn, now_ms)
}
