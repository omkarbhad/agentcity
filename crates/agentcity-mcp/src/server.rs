//! rmcp server. Owns the snapshot, exposes query tools plus `report_activity`.
//!
//! The tool surface is intentionally a set of graphify-style primitives,
//! not one big "answer my question" endpoint. The agent composes them:
//! `overview` to get oriented, `entry_points` / `hubs` to find the spine,
//! `explain` to dig into a node, `find_callers` / `find_callees` for
//! locality, `find_path` for connectivity questions, and `report_activity`
//! to self-report trail events into Agentcity's local drop folder.

use agentcity_core::layout::CitySnapshot;
use rmcp::{
    handler::server::{router::tool::ToolRouter, wrapper::Parameters},
    model::*,
    schemars,
    tool, tool_handler, tool_router, ErrorData as McpError, ServerHandler,
};
use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::loader::SnapshotSource;
use crate::query::{AmbiguousResponse, NetworkIndex, RecentChangesError, Resolution, SourceError};

#[derive(Clone)]
pub struct AgentcityMcp {
    snapshot: Arc<CitySnapshot>,
    /// Lookup tables over `snapshot`, built once since the snapshot never changes.
    index: Arc<NetworkIndex>,
    source_label: String,
    /// Filesystem root for `get_source` reads. `None` when launched with
    /// `--snapshot path.json` and no `--source-root` override; the source
    /// tool then returns a clear "no source root configured" error rather
    /// than silently failing or guessing a path.
    source_root: Option<PathBuf>,
    // Used by rmcp's expanded `#[tool_handler]` impl; the dead-code analyzer
    // doesn't see through the macro, so suppress the warning rather than
    // pretend the field is optional.
    #[allow(dead_code)]
    tool_router: ToolRouter<AgentcityMcp>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct NameArg {
    /// File path (e.g. `crates/foo/src/bar.rs`) or bare symbol name
    /// (e.g. `from_path`). For symbols, the name must be unique across
    /// the codebase: use `find_callers` / `find_callees` on a more
    /// specific name when ambiguous.
    pub name: String,
    /// Cap how many neighbors to return on each side. Defaults to 25.
    #[serde(default)]
    pub max_neighbors: Option<usize>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct PathArg {
    /// Source file path or symbol name. Same resolution rules as `explain`.
    pub from: String,
    /// Target file path or symbol name.
    pub to: String,
    /// Follow edges in their actual direction (default true). Set false to
    /// find any connectivity regardless of who calls whom, useful for
    /// "are these in the same neighborhood?" rather than "does X reach Z?".
    #[serde(default)]
    pub directed: Option<bool>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct LimitArg {
    /// Cap the result count. Defaults to 12.
    #[serde(default)]
    pub limit: Option<usize>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct CommunityArg {
    /// Either a Louvain community id (integer as string), or any node name
    /// in the community. The agent typically gets a community id from a
    /// previous `explain` call's response.
    pub member_or_id: String,
    /// Cap on member nodes returned. Defaults to 25.
    #[serde(default)]
    pub max_members: Option<usize>,
    /// Cap on cross-boundary edges returned. Defaults to 50.
    #[serde(default)]
    pub max_external_edges: Option<usize>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct SearchArg {
    /// Substring to look for in node labels and file paths
    /// (case-insensitive). Empty queries return nothing.
    pub query: String,
    /// Cap on results. Defaults to 25.
    #[serde(default)]
    pub limit: Option<usize>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct RecentChangesArg {
    /// Look back this many days. Defaults to 14.
    #[serde(default)]
    pub days: Option<u32>,
    /// Cap on results. Defaults to 25.
    #[serde(default)]
    pub limit: Option<usize>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct ReportActivityArg {
    /// Agent identifier (e.g. `claude`, `codex`, `my-agent`). Must be a safe single path segment.
    pub agent_id: String,
    /// Session identifier (e.g. `sess-01`). Must be a safe single path segment.
    pub session_id: String,
    /// Canonical event kind: `read`, `edit`, `create`, `delete`, `search`, `command`, `subagent`, or `error`.
    pub kind: String,
    /// Name of the tool invoked (e.g. `Edit`, `Read`, `Bash`, `explain`).
    pub tool_name: String,
    /// Optional file path touched by the tool (absolute or relative to `cwd`).
    #[serde(default)]
    pub file_path: Option<String>,
    /// Optional working directory (defaults to the server's configured source root when available).
    #[serde(default)]
    pub cwd: Option<String>,
    /// Optional short summary (secrets are redacted and length is capped at 200 chars).
    #[serde(default)]
    pub summary: Option<String>,
    /// Optional parent session identifier when reporting from a subagent.
    #[serde(default)]
    pub parent_session_id: Option<String>,
}

#[tool_router]
impl AgentcityMcp {
    pub fn new(snapshot: CitySnapshot, source: SnapshotSource) -> Self {
        let source_label = match &source {
            SnapshotSource::File { snapshot, .. } => {
                format!("snapshot file {}", snapshot.display())
            }
            SnapshotSource::Repo(p) => format!("repo {}", p.display()),
        };
        let source_root = source.source_root().map(|p| p.to_path_buf());
        Self {
            index: Arc::new(NetworkIndex::build(&snapshot)),
            snapshot: Arc::new(snapshot),
            source_label,
            source_root,
            tool_router: Self::tool_router(),
        }
    }

    #[tool(
        description = "High-level snapshot stats: file count, total functions/types, network size, community count, and the languages present. Always start here when reasoning about an unfamiliar codebase."
    )]
    async fn overview(&self) -> Result<CallToolResult, McpError> {
        let result = crate::query::overview(&self.snapshot);
        json_result(&result)
    }

    #[tool(
        description = "Files that nothing imports; the top of the call/import tree. Useful for finding the public API surface, CLI entry points, test entry points, and any orphaned-but-shipped modules."
    )]
    async fn entry_points(
        &self,
        Parameters(args): Parameters<LimitArg>,
    ) -> Result<CallToolResult, McpError> {
        let limit = args.limit.unwrap_or(12);
        let result = crate::query::entry_points(&self.snapshot, limit);
        json_result(&result)
    }

    #[tool(
        description = "The most-imported files: load-bearing utilities every other module pulls in. Touching a hub safely usually requires understanding all of its callers."
    )]
    async fn hubs(
        &self,
        Parameters(args): Parameters<LimitArg>,
    ) -> Result<CallToolResult, McpError> {
        let limit = args.limit.unwrap_or(12);
        let result = crate::query::hubs(&self.snapshot, limit);
        json_result(&result)
    }

    #[tool(
        description = "Describe one file or symbol and its immediate neighborhood: callers, callees, and other members of its Louvain community. \
                       Accepts a file path or a bare symbol name. Ambiguous bare names return a candidate list, pick a more specific id and retry. \
                       Example: `explain crates/core/src/lib.rs` → {node: {...}, callers: [...], callees: [...], community_siblings: [...]}."
    )]
    async fn explain(
        &self,
        Parameters(args): Parameters<NameArg>,
    ) -> Result<CallToolResult, McpError> {
        let max = args.max_neighbors.unwrap_or(25);
        resolve_to_result(crate::query::explain(&self.snapshot, &self.index, &args.name, max), &args.name)
    }

    #[tool(
        description = "Symbols/files that call into the named target, sorted by total degree (heaviest callers first). Use to estimate blast radius before changing a function or file. \
                       Example: `find_callers parse_url limit=10` → [{id, label, kind, file_path, in_degree, out_degree, community}, ...]."
    )]
    async fn find_callers(
        &self,
        Parameters(args): Parameters<NameArg>,
    ) -> Result<CallToolResult, McpError> {
        let limit = args.max_neighbors.unwrap_or(25);
        resolve_to_result(
            crate::query::find_callers(&self.snapshot, &self.index, &args.name, limit),
            &args.name,
        )
    }

    #[tool(
        description = "What the named symbol/file calls into, sorted by total degree. Use to understand downstream dependencies before reading a function. \
                       Example: `find_callees authenticate` → [{id, label, file_path, ...}]."
    )]
    async fn find_callees(
        &self,
        Parameters(args): Parameters<NameArg>,
    ) -> Result<CallToolResult, McpError> {
        let limit = args.max_neighbors.unwrap_or(25);
        resolve_to_result(
            crate::query::find_callees(&self.snapshot, &self.index, &args.name, limit),
            &args.name,
        )
    }

    #[tool(
        description = "Shortest path between two nodes (BFS, capped at 10 hops). Each step is annotated with the edge kind (`calls` / `imports`) so you can tell a real call chain from an import-only neighborhood. \
                       Set `directed=false` to find any connectivity (both directions); default `directed=true` answers 'does X actually reach Z?'. \
                       Example: `find_path from=auth.rs to=db.rs` → {hops: 3, directed: true, steps: [{type:'node',...}, {type:'edge',kind:'calls'}, {type:'node',...}, ...]}."
    )]
    async fn find_path(
        &self,
        Parameters(args): Parameters<PathArg>,
    ) -> Result<CallToolResult, McpError> {
        let directed = args.directed.unwrap_or(true);
        match crate::query::find_path(&self.snapshot, &self.index, &args.from, &args.to, directed) {
            Some(result) => json_result(&result),
            None => Ok(CallToolResult::success(vec![ContentBlock::text(format!(
                "no {} path found between {} and {} within 10 hops",
                if directed { "directed" } else { "undirected" },
                args.from,
                args.to,
            ))])),
        }
    }

    #[tool(
        description = "Read source code for a file or symbol. For symbol nodes returns just the function/class/type body via the snapshot's line span; for file nodes returns the whole file. Falls back to the whole file when no symbol span is available. \
                       Requires the server to know where the source lives (`--repo` mode, or `--source-root` with `--snapshot`). \
                       Example: `get_source from_path` → {file_path, start_line: 186, end_line: 199, content: 'pub fn from_path(...) {...}', is_symbol_body: true}."
    )]
    async fn get_source(
        &self,
        Parameters(args): Parameters<NameArg>,
    ) -> Result<CallToolResult, McpError> {
        match crate::query::get_source(
            &self.snapshot,
            &self.index,
            self.source_root.as_deref(),
            &args.name,
        ) {
            Ok(result) => json_result(&result),
            Err(SourceError::NoSourceRoot) => Ok(CallToolResult::success(vec![ContentBlock::text(
                "no source root configured: relaunch with `--repo <path>` or `--snapshot file.json --source-root <path>`",
            )])),
            Err(SourceError::FileMetadataMissing) => not_found(&args.name),
            Err(SourceError::Io(msg)) => Ok(CallToolResult::success(vec![ContentBlock::text(msg)])),
            Err(SourceError::Resolution(r)) => resolution_to_result(r, &args.name),
        }
    }

    #[tool(
        description = "Members of one Louvain community plus the edges that cross its boundary. Use to reason about a subsystem as a unit, 'what does this cluster depend on / who depends on this cluster?'. \
                       The argument is either a community id (integer) or any node name; for the latter we look up the node's community. \
                       Example: `community auth.rs` → {id, size, members: [...], external_edges: [{from, to, kind, direction}, ...]}."
    )]
    async fn community(
        &self,
        Parameters(args): Parameters<CommunityArg>,
    ) -> Result<CallToolResult, McpError> {
        let max_members = args.max_members.unwrap_or(25);
        let max_edges = args.max_external_edges.unwrap_or(50);
        resolve_to_result(
            crate::query::community(&self.snapshot, &self.index, &args.member_or_id, max_members, max_edges),
            &args.member_or_id,
        )
    }

    #[tool(
        description = "Find nodes whose label or file path contains a substring (case-insensitive). Use to discover names before calling other tools, 'find anything related to auth' → `search_symbols auth`. \
                       Example: `search_symbols parse limit=8` → [{id, label, kind, file_path, in_degree, out_degree, community}, ...]."
    )]
    async fn search_symbols(
        &self,
        Parameters(args): Parameters<SearchArg>,
    ) -> Result<CallToolResult, McpError> {
        let limit = args.limit.unwrap_or(25);
        let result = crate::query::search_symbols(&self.snapshot, &args.query, limit);
        json_result(&result)
    }

    #[tool(
        description = "Files modified in the last N days (via `git log --name-only`), ranked by edit count. Each entry is annotated with whether the file appears in the snapshot and its degree, so you can spot 'hot AND load-bearing' files at a glance. \
                       Requires the source root to be a git repo (`--repo` mode, or `--snapshot file.json --source-root <git-repo>`). \
                       Example: `recent_changes days=7 limit=10` → [{path, edits: 12, in_snapshot: true, degree: 47}, ...]."
    )]
    async fn recent_changes(
        &self,
        Parameters(args): Parameters<RecentChangesArg>,
    ) -> Result<CallToolResult, McpError> {
        let days = args.days.unwrap_or(14);
        let limit = args.limit.unwrap_or(25);
        match crate::query::recent_changes(&self.snapshot, self.source_root.as_deref(), days, limit) {
            Ok(rows) => json_result(&rows),
            Err(RecentChangesError::NoSourceRoot) => Ok(CallToolResult::success(vec![ContentBlock::text(
                "no source root configured: relaunch with `--repo <path>` or `--snapshot file.json --source-root <path>`",
            )])),
            Err(RecentChangesError::NotAGitRepo(p)) => Ok(CallToolResult::success(vec![ContentBlock::text(
                format!("source root `{p}` is not a git repository"),
            )])),
            Err(RecentChangesError::GitFailed(msg)) => Ok(CallToolResult::success(vec![ContentBlock::text(msg)])),
        }
    }

    #[tool(
        description = "Self-report an agent trail event into Agentcity's local drop folder (`~/.agentcity/trails/<agent_id>/<session_id>.jsonl`, or `AGENTCITY_TRAILS_DIR`). \
                       Use so Agentcity can visualize live reads, edits, searches, commands, and subagent hops in the 3D/2D city with zero extra hook config."
    )]
    async fn report_activity(
        &self,
        Parameters(args): Parameters<ReportActivityArg>,
    ) -> Result<CallToolResult, McpError> {
        let trails_dir = resolve_trails_dir()?;
        let default_cwd = self
            .source_root
            .as_ref()
            .map(|p| p.to_string_lossy().into_owned());
        let written = append_activity_record(&trails_dir, args, default_cwd.as_deref())?;
        Ok(CallToolResult::success(vec![ContentBlock::text(format!(
            "recorded activity to {}",
            written.display()
        ))]))
    }
}

#[tool_handler]
impl ServerHandler for AgentcityMcp {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(
            ServerCapabilities::builder().enable_tools().build(),
        )
        // Identify ourselves as `agentcity-mcp` rather than rmcp's default
        // `from_build_env()` which reports `rmcp` (the SDK crate name).
        // Clients route, cache, and display by serverInfo.name; they
        // need to see *our* identity, not the transport library's.
        .with_server_info(Implementation::new(
            "agentcity-mcp",
            env!("CARGO_PKG_VERSION"),
        ))
        .with_protocol_version(ProtocolVersion::V_2024_11_05)
        .with_instructions(format!(
            "agentcity-mcp: query a code-graph snapshot of {}. \
             Start with `overview` for orientation, then use `entry_points` / `hubs` to find architecturally important files. \
             For specific files or symbols, use `explain` (one-shot context), `find_callers` / `find_callees` (focused lists), or `get_source` (read the actual code). \
             Use `find_path` (directed by default; tagged with `calls` / `imports` per step) to ask connectivity questions. \
             Use `community` to see a subsystem as a unit; use `search_symbols` to discover names by substring before drilling in. \
             Use `report_activity` to append live agent trail events to Agentcity's local drop folder. \
             Resolution accepts file paths and unique bare symbol names; ambiguous names return a candidate list, pick one and retry. \
             `get_source` requires source-root configuration{}.",
            self.source_label,
            if self.source_root.is_some() {
                ""
            } else {
                " (currently unavailable: relaunch with --repo or --source-root)"
            }
        ))
    }
}

/// Serialize a typed result and emit it as both structured content (for
/// rmcp ≥ 0.4 clients that consume `structured_content` directly) and a
/// pretty-printed text mirror (for older or text-only clients). The two
/// always describe the same payload: `CallToolResult::structured` does
/// the mirroring internally.
fn json_result<T: serde::Serialize>(value: &T) -> Result<CallToolResult, McpError> {
    let json = serde_json::to_value(value)
        .map_err(|e| McpError::internal_error(format!("serialization failed: {e}"), None))?;
    Ok(CallToolResult::structured(json))
}

/// Map any tool that returns `Result<T, Resolution>` into a single response
/// shape. On Ambiguous, hands the agent a candidate list so it can pick a
/// more specific id and retry: much better UX than a flat "not found."
fn resolve_to_result<T: serde::Serialize>(
    result: Result<T, Resolution>,
    query: &str,
) -> Result<CallToolResult, McpError> {
    match result {
        Ok(value) => json_result(&value),
        Err(r) => resolution_to_result(r, query),
    }
}

fn resolution_to_result(r: Resolution, query: &str) -> Result<CallToolResult, McpError> {
    match r {
        Resolution::NotFound => not_found(query),
        Resolution::Ambiguous(candidates) => {
            let body = AmbiguousResponse {
                query: query.to_string(),
                message: format!(
                    "'{query}' matches {} nodes; retry with a specific id from `candidates`",
                    candidates.len()
                ),
                candidates,
            };
            json_result(&body)
        }
    }
}

fn not_found(name: &str) -> Result<CallToolResult, McpError> {
    Ok(CallToolResult::success(vec![ContentBlock::text(format!(
        "no node found for '{name}' (file path or unique symbol name expected)"
    ))]))
}

const MAX_SEGMENT_LEN: usize = 128;
const MAX_SUMMARY_CHARS: usize = 200;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DropFolderEventRecord {
    agent_id: String,
    session_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    parent_session_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cwd: Option<String>,
    kind: String,
    file_path: Option<String>,
    tool_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    summary: Option<String>,
    ts_ms: i64,
    at: String,
}

fn resolve_trails_dir() -> Result<PathBuf, McpError> {
    if let Ok(env_dir) = std::env::var("AGENTCITY_TRAILS_DIR") {
        let trimmed = env_dir.trim();
        if !trimmed.is_empty() {
            return Ok(PathBuf::from(trimmed));
        }
    }
    dirs::home_dir()
        .map(|home| home.join(".agentcity").join("trails"))
        .ok_or_else(|| {
            McpError::internal_error(
                "could not resolve home directory for ~/.agentcity/trails",
                None,
            )
        })
}

fn validate_path_segment(field: &str, raw: &str) -> Result<String, McpError> {
    if raw.is_empty() || raw.len() > MAX_SEGMENT_LEN {
        return Err(McpError::invalid_params(
            format!("{field} must be 1..={MAX_SEGMENT_LEN} characters"),
            None,
        ));
    }
    if raw.starts_with('.')
        || raw.ends_with('.')
        || raw.contains("..")
        || raw.contains('/')
        || raw.contains('\\')
        || raw.contains('\0')
    {
        return Err(McpError::invalid_params(
            format!("{field} contains forbidden path characters"),
            None,
        ));
    }
    if !raw
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
    {
        return Err(McpError::invalid_params(
            format!("{field} may only contain ASCII letters, digits, '-', '_', or '.'"),
            None,
        ));
    }
    Ok(raw.to_string())
}

fn validate_event_kind(raw: &str) -> Result<&'static str, McpError> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "read" => Ok("read"),
        "edit" => Ok("edit"),
        "create" => Ok("create"),
        "delete" => Ok("delete"),
        "search" => Ok("search"),
        "command" => Ok("command"),
        "subagent" => Ok("subagent"),
        "error" => Ok("error"),
        other => Err(McpError::invalid_params(
            format!(
                "invalid kind '{other}': expected one of read, edit, create, delete, search, command, subagent, error"
            ),
            None,
        )),
    }
}

fn append_activity_record(
    trails_dir: &Path,
    args: ReportActivityArg,
    default_cwd: Option<&str>,
) -> Result<PathBuf, McpError> {
    let agent_id = validate_path_segment("agent_id", &args.agent_id)?;
    let session_id = validate_path_segment("session_id", &args.session_id)?;
    let parent_session_id = match args.parent_session_id {
        Some(ref p) if !p.trim().is_empty() => {
            Some(validate_path_segment("parent_session_id", p)?)
        }
        _ => None,
    };
    let kind = validate_event_kind(&args.kind)?;
    let tool_name = args.tool_name.trim().to_string();
    if tool_name.is_empty() {
        return Err(McpError::invalid_params("tool_name must not be empty", None));
    }

    let file_path = args
        .file_path
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let cwd = args
        .cwd
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| default_cwd.map(str::to_string));
    let summary = args
        .summary
        .as_deref()
        .map(redact_and_cap_summary)
        .filter(|s| !s.is_empty());

    let ts_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let at = format_iso8601_utc(ts_ms);

    let record = DropFolderEventRecord {
        agent_id: agent_id.clone(),
        session_id: session_id.clone(),
        parent_session_id,
        cwd,
        kind: kind.to_string(),
        file_path,
        tool_name,
        summary,
        ts_ms,
        at,
    };

    let mut line = serde_json::to_string(&record)
        .map_err(|e| McpError::internal_error(format!("serialization failed: {e}"), None))?;
    line.push('\n');

    let agent_dir = trails_dir.join(&agent_id);
    fs::create_dir_all(&agent_dir).map_err(|e| {
        McpError::internal_error(
            format!("failed to create trails directory {}: {e}", agent_dir.display()),
            None,
        )
    })?;

    let target = agent_dir.join(format!("{session_id}.jsonl"));
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&target)
        .map_err(|e| {
            McpError::internal_error(
                format!("failed to open trails file {}: {e}", target.display()),
                None,
            )
        })?;
    file.write_all(line.as_bytes()).map_err(|e| {
        McpError::internal_error(
            format!("failed to write trails file {}: {e}", target.display()),
            None,
        )
    })?;

    Ok(target)
}

fn redact_and_cap_summary(raw: &str) -> String {
    let tokens: Vec<String> = raw.split_whitespace().map(str::to_string).collect();
    if tokens.is_empty() {
        return String::new();
    }

    let mut out: Vec<String> = Vec::with_capacity(tokens.len());
    let mut i = 0usize;
    while i < tokens.len() {
        let tok = &tokens[i];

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
                    if matches!(next_lower.as_str(), "bearer" | "basic" | "token" | "apikey")
                        && i + 2 < tokens.len()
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
                if matches!(after_lower.as_str(), "bearer" | "basic" | "token" | "apikey")
                    && i + 1 < tokens.len()
                {
                    i += 2;
                    continue;
                }
            }
            i += 1;
            continue;
        }

        if let Some((replacement, consumed)) =
            redact_secret_flag(tok, tokens.get(i + 1).map(String::as_str))
        {
            out.push(replacement);
            i += consumed;
            continue;
        }

        if let Some(redacted_env) = redact_env_assignment(tok) {
            out.push(redacted_env);
            i += 1;
            continue;
        }

        out.push(tok.clone());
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
        if lower == *flag && next.is_some() {
            return Some((format!("{tok} [REDACTED]"), 2));
        }
        if let Some(rest) = lower.strip_prefix(flag) {
            if rest.starts_with('=') {
                return Some((format!("{} [REDACTED]", &tok[..flag.len()]), 1));
            }
        }
    }
    None
}

fn redact_env_assignment(tok: &str) -> Option<String> {
    let eq_idx = tok.find('=')?;
    let key = &tok[..eq_idx];
    let clean_key = key.trim_start_matches(['\'', '"', '(', ';']);
    if clean_key.is_empty()
        || !clean_key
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
    if SUFFIXES.iter().any(|s| upper.ends_with(s)) {
        return Some(format!("{key}=[REDACTED]"));
    }
    None
}

fn format_iso8601_utc(ts_ms: i64) -> String {
    let secs = ts_ms.div_euclid(1000);
    let millis = ts_ms.rem_euclid(1000);
    let days = secs.div_euclid(86_400);
    let secs_of_day = secs.rem_euclid(86_400);

    let hour = secs_of_day / 3600;
    let minute = (secs_of_day % 3600) / 60;
    let second = secs_of_day % 60;

    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if m <= 2 { 1 } else { 0 };

    format!("{year:04}-{m:02}-{d:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::sync::Mutex;

    static ENV_LOCK: Mutex<()> = Mutex::const_new(());

    fn unique_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "agentcity-mcp-test-{label}-{}-{nanos}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn dummy_server(repo_root: PathBuf) -> AgentcityMcp {
        let snapshot = agentcity_core::create_snapshot(vec![], vec![]);
        AgentcityMcp::new(snapshot, SnapshotSource::Repo(repo_root))
    }

    #[tokio::test]
    async fn report_activity_writes_valid_dropfolder_jsonl() {
        let _guard = ENV_LOCK.lock().await;
        let trails_dir = unique_temp_dir("trails");
        let repo_root = unique_temp_dir("repo");
        // SAFETY: only these tests touch the variable, and they hold ENV_LOCK.
        unsafe { std::env::set_var("AGENTCITY_TRAILS_DIR", &trails_dir) };

        let server = dummy_server(repo_root.clone());
        let first = server
            .report_activity(Parameters(ReportActivityArg {
                agent_id: "my-mcp-agent".to_string(),
                session_id: "sess_01".to_string(),
                kind: "edit".to_string(),
                tool_name: "Edit".to_string(),
                file_path: Some("src/lib.rs".to_string()),
                cwd: None,
                summary: Some("updated API_KEY=topsecret123 config".to_string()),
                parent_session_id: Some("parent_00".to_string()),
            }))
            .await
            .expect("report_activity should succeed");
        assert!(!first.content.is_empty());

        let second = server
            .report_activity(Parameters(ReportActivityArg {
                agent_id: "my-mcp-agent".to_string(),
                session_id: "sess_01".to_string(),
                kind: "read".to_string(),
                tool_name: "Read".to_string(),
                file_path: Some("src/main.rs".to_string()),
                cwd: Some("/explicit/cwd".to_string()),
                summary: None,
                parent_session_id: None,
            }))
            .await
            .expect("second report_activity should append");
        assert!(!second.content.is_empty());

        // SAFETY: only these tests touch the variable, and they hold ENV_LOCK.
        unsafe { std::env::remove_var("AGENTCITY_TRAILS_DIR") };

        let path = trails_dir.join("my-mcp-agent").join("sess_01.jsonl");
        let raw = fs::read_to_string(&path).expect("jsonl file should exist");
        let lines: Vec<&str> = raw.lines().collect();
        assert_eq!(lines.len(), 2);

        let v0: serde_json::Value = serde_json::from_str(lines[0]).unwrap();
        assert_eq!(v0["agentId"], "my-mcp-agent");
        assert_eq!(v0["sessionId"], "sess_01");
        assert_eq!(v0["parentSessionId"], "parent_00");
        assert_eq!(v0["kind"], "edit");
        assert_eq!(v0["toolName"], "Edit");
        assert_eq!(v0["filePath"], "src/lib.rs");
        assert_eq!(v0["cwd"], repo_root.to_string_lossy().as_ref());
        assert!(v0["tsMs"].as_i64().unwrap() > 0);
        assert!(v0["at"].as_str().unwrap().ends_with('Z'));
        let summary = v0["summary"].as_str().unwrap();
        assert!(!summary.contains("topsecret123"), "summary: {summary}");
        assert!(summary.contains("[REDACTED]"), "summary: {summary}");

        let v1: serde_json::Value = serde_json::from_str(lines[1]).unwrap();
        assert_eq!(v1["kind"], "read");
        assert_eq!(v1["cwd"], "/explicit/cwd");

        let _ = fs::remove_dir_all(&trails_dir);
        let _ = fs::remove_dir_all(&repo_root);
    }

    #[tokio::test]
    async fn report_activity_rejects_path_traversal_and_invalid_inputs() {
        let _guard = ENV_LOCK.lock().await;
        let trails_dir = unique_temp_dir("trails-reject");
        let repo_root = unique_temp_dir("repo-reject");
        // SAFETY: only these tests touch the variable, and they hold ENV_LOCK.
        unsafe { std::env::set_var("AGENTCITY_TRAILS_DIR", &trails_dir) };

        let server = dummy_server(repo_root.clone());

        let bad_segments = ["../etc", "..", "a/b", "a\\b", ".hidden", "", "foo/../bar"];
        for bad in bad_segments {
            let err_agent = server
                .report_activity(Parameters(ReportActivityArg {
                    agent_id: bad.to_string(),
                    session_id: "safe-session".to_string(),
                    kind: "read".to_string(),
                    tool_name: "Read".to_string(),
                    file_path: None,
                    cwd: None,
                    summary: None,
                    parent_session_id: None,
                }))
                .await;
            assert!(err_agent.is_err(), "expected error for agent_id={bad:?}");

            let err_session = server
                .report_activity(Parameters(ReportActivityArg {
                    agent_id: "safe-agent".to_string(),
                    session_id: bad.to_string(),
                    kind: "read".to_string(),
                    tool_name: "Read".to_string(),
                    file_path: None,
                    cwd: None,
                    summary: None,
                    parent_session_id: None,
                }))
                .await;
            assert!(
                err_session.is_err(),
                "expected error for session_id={bad:?}"
            );
        }

        let err_kind = server
            .report_activity(Parameters(ReportActivityArg {
                agent_id: "safe-agent".to_string(),
                session_id: "safe-session".to_string(),
                kind: "not-a-kind".to_string(),
                tool_name: "Read".to_string(),
                file_path: None,
                cwd: None,
                summary: None,
                parent_session_id: None,
            }))
            .await;
        assert!(err_kind.is_err(), "expected error for invalid kind");

        // SAFETY: only these tests touch the variable, and they hold ENV_LOCK.
        unsafe { std::env::remove_var("AGENTCITY_TRAILS_DIR") };

        assert_eq!(
            fs::read_dir(&trails_dir).unwrap().count(),
            0,
            "rejected calls must not create any files or directories"
        );
        let _ = fs::remove_dir_all(&trails_dir);
        let _ = fs::remove_dir_all(&repo_root);
    }
}
