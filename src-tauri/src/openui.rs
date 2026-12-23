use crate::openui_trace as trace;
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::{Arc, Mutex};

use codecity_core::CitySnapshot;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};
use tokio::sync::oneshot;

use crate::analysis::Database;
use crate::files;

const GATEWAY_CHAT_URL: &str = "https://api.thesys.dev/v1/chat/completions";
const OPENUI_SYSTEM_PROMPT: &str = include_str!("openui_system_prompt.txt");
const OPENUI_DIRECT_SYSTEM_PROMPT: &str = include_str!("openui_direct_system_prompt.txt");
const MAX_TOOL_ROUNDS: usize = 6;
/// Old tool outputs are replayed on every later turn; keep only enough to stay coherent.
const HISTORY_TOOL_RESULT_CHARS: usize = 1200;
const MAX_SOURCE_LINES: usize = 260;

pub const SETTING_PROVIDER: &str = "openui_provider";
pub const SETTING_BASE_URL: &str = "openui_base_url";
pub const SETTING_MODEL: &str = "openui_model";
pub const DEFAULT_DIRECT_BASE_URL: &str = "http://127.0.0.1:8080/v1";
pub const DEFAULT_DIRECT_MODEL: &str = "qwen2.5-coder";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelOption {
    pub id: &'static str,
    pub label: &'static str,
    pub provider: &'static str,
}

pub const ALLOWED_MODELS: &[ModelOption] = &[
    ModelOption {
        id: "openai/gpt-5",
        label: "GPT-5",
        provider: "OpenAI",
    },
    ModelOption {
        id: "openai/gpt-5-mini",
        label: "GPT-5 Mini",
        provider: "OpenAI",
    },
    ModelOption {
        id: "anthropic/claude-sonnet-4-5",
        label: "Claude Sonnet 4.5",
        provider: "Anthropic",
    },
    ModelOption {
        id: "anthropic/claude-opus-4-5",
        label: "Claude Opus 4.5",
        provider: "Anthropic",
    },
    ModelOption {
        id: "google/gemini-2.5-pro",
        label: "Gemini 2.5 Pro",
        provider: "Google",
    },
    ModelOption {
        id: "google/gemini-2.5-flash",
        label: "Gemini 2.5 Flash",
        provider: "Google",
    },
];

pub const DEFAULT_MODEL: &str = "openai/gpt-5";

#[derive(Default, Clone)]
pub struct ActiveStreams {
    inner: Arc<Mutex<HashMap<String, oneshot::Sender<()>>>>,
}

impl ActiveStreams {
    pub fn register(&self, request_id: String, tx: oneshot::Sender<()>) {
        if let Ok(mut map) = self.inner.lock() {
            map.insert(request_id, tx);
        }
    }

    pub fn remove(&self, request_id: &str) {
        if let Ok(mut map) = self.inner.lock() {
            map.remove(request_id);
        }
    }

    pub fn cancel(&self, request_id: &str) -> bool {
        if let Ok(mut map) = self.inner.lock() {
            if let Some(tx) = map.remove(request_id) {
                let _ = tx.send(());
                return true;
            }
        }
        false
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatRequestParams {
    pub request_id: String,
    pub project_id: String,
    pub thread_id: String,
    #[serde(default)]
    pub model: Option<String>,
    pub user_message: Value,
    /// What the user calls the assistant.
    #[serde(default)]
    pub assistant_name: Option<String>,
}

fn validate_model(requested: Option<&str>) -> Result<&'static str, String> {
    let target = requested.unwrap_or(DEFAULT_MODEL).trim();
    ALLOWED_MODELS
        .iter()
        .find(|m| m.id == target)
        .map(|m| m.id)
        .ok_or_else(|| format!("Unsupported model: {target}"))
}

fn is_sensitive_path(raw_path: &str) -> bool {
    let norm = raw_path.trim().replace('\\', "/");
    std::path::Path::new(&norm).components().any(|c| {
        let s = c.as_os_str().to_string_lossy();
        s == ".git" || s == ".env" || s.starts_with(".env.")
    })
}

fn is_ignored_dir_name(name: &str) -> bool {
    matches!(
        name,
        ".git"
            | "node_modules"
            | "target"
            | ".next"
            | "dist"
            | "build"
            | ".venv"
            | "venv"
            | "__pycache__"
            | ".turbo"
            | ".cache"
            | ".pytest_cache"
            | ".mypy_cache"
    )
}

fn is_noisy_grep_file(rel: &str) -> bool {
    let base = rel.rsplit('/').next().unwrap_or(rel);
    if matches!(
        base,
        "package-lock.json"
            | "pnpm-lock.yaml"
            | "yarn.lock"
            | "Cargo.lock"
            | "poetry.lock"
            | "uv.lock"
            | "bun.lockb"
            | "bun.lock"
    ) {
        return true;
    }
    base.ends_with(".min.js") || base.ends_with(".min.css") || base.ends_with(".map")
}

/// Normalize a model-provided path and resolve it inside `root`, falling back to
/// case-insensitive segment matching (e.g. `README.md` -> `readme.md`).
fn resolve_repo_file(
    root: &std::path::Path,
    raw_path: &str,
    snapshot: Option<&CitySnapshot>,
) -> Result<(String, std::path::PathBuf), Value> {
    let trimmed = raw_path.trim().trim_start_matches("./").trim_start_matches('/');
    if trimmed.is_empty() {
        return Err(json!({
            "error": "Path is empty.",
            "hint": "Provide a repository-relative file path such as \"README.md\"."
        }));
    }
    if is_sensitive_path(trimmed) {
        return Err(json!({ "error": "Reading .git or .env files is not permitted." }));
    }

    let make_rel = |canonical: &std::path::Path| -> String {
        canonical
            .strip_prefix(root)
            .unwrap_or(canonical)
            .to_string_lossy()
            .replace('\\', "/")
    };

    if let Ok(canonical) = files::resolve_readable_in_root(root, trimmed) {
        if canonical.is_file() {
            return Ok((make_rel(&canonical), canonical));
        }
        return Err(json!({
            "error": format!("Path is a directory, not a file: {trimmed}"),
            "hint": format!("Call `list_files` with dir=\"{trimmed}\" to see files inside.")
        }));
    }

    // Fallback: case-insensitive segment match inside `root`.
    if !trimmed.contains('\0') && !trimmed.contains('\\') {
        let mut cursor = root.to_path_buf();
        let mut matched_all = true;
        for comp in std::path::Path::new(trimmed).components() {
            match comp {
                std::path::Component::Normal(seg) => {
                    let exact = cursor.join(seg);
                    if exact.exists() {
                        cursor = exact;
                    } else if let Ok(rd) = std::fs::read_dir(&cursor) {
                        let target_lc = seg.to_string_lossy().to_ascii_lowercase();
                        let found = rd
                            .flatten()
                            .find(|e| e.file_name().to_string_lossy().to_ascii_lowercase() == target_lc);
                        if let Some(entry) = found {
                            cursor = entry.path();
                        } else {
                            matched_all = false;
                            break;
                        }
                    } else {
                        matched_all = false;
                        break;
                    }
                }
                std::path::Component::CurDir => {}
                _ => {
                    matched_all = false;
                    break;
                }
            }
        }
        if matched_all {
            if let Ok(canonical) = dunce::canonicalize(&cursor) {
                if canonical.starts_with(root) && canonical.is_file() {
                    let rel = make_rel(&canonical);
                    if !is_sensitive_path(&rel) {
                        return Ok((rel, canonical));
                    }
                }
            }
        }
    }

    // Build close suggestions from snapshot + top-level disk files so the model can self-correct.
    let q_lc = trimmed.to_ascii_lowercase();
    let base_lc = q_lc.rsplit('/').next().unwrap_or(&q_lc).to_string();
    let mut did_you_mean: Vec<String> = Vec::new();
    if let Ok(rd) = std::fs::read_dir(root) {
        for entry in rd.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if is_sensitive_path(&name) || is_ignored_dir_name(&name) {
                continue;
            }
            let n_lc = name.to_ascii_lowercase();
            if !base_lc.is_empty() && (n_lc.contains(&base_lc) || base_lc.contains(&n_lc)) {
                did_you_mean.push(name);
            }
        }
    }
    if let Some(snap) = snapshot {
        for f in &snap.files {
            let p_lc = f.path.to_ascii_lowercase();
            let f_base = p_lc.rsplit('/').next().unwrap_or(&p_lc);
            if !base_lc.is_empty()
                && (f_base.contains(&base_lc) || p_lc.contains(&q_lc))
                && !did_you_mean.contains(&f.path)
            {
                did_you_mean.push(f.path.clone());
                if did_you_mean.len() >= 6 {
                    break;
                }
            }
        }
    }
    did_you_mean.truncate(6);

    Err(json!({
        "error": format!("File not found: {trimmed}"),
        "didYouMean": did_you_mean,
        "hint": "Use `list_files` or `search` to locate the exact repository-relative path."
    }))
}

fn read_source_slice(
    path_label: &str,
    abs: &std::path::Path,
    start_line: usize,
    end_line: usize,
) -> Value {
    match files::read_text(abs) {
        Ok(content) => {
            let lines: Vec<&str> = content.lines().collect();
            let total = lines.len();
            let s_idx = start_line.saturating_sub(1).min(total);
            let e_idx = end_line.min(total).max(s_idx);
            let snippet = lines[s_idx..e_idx]
                .iter()
                .enumerate()
                .map(|(i, l)| format!("{}: {}", s_idx + i + 1, l))
                .collect::<Vec<_>>()
                .join("\n");
            json!({
                "path": path_label,
                "totalLines": total,
                "startLine": s_idx + 1,
                "endLine": e_idx,
                "content": snippet,
            })
        }
        Err(e) => json!({ "path": path_label, "error": format!("Failed to read file: {e}") }),
    }
}

fn root_disk_entries(root: &std::path::Path) -> Vec<String> {
    let Ok(rd) = std::fs::read_dir(root) else {
        return Vec::new();
    };
    let mut files_list: Vec<String> = Vec::new();
    for entry in rd.flatten() {
        let Ok(ft) = entry.file_type() else { continue };
        let name = entry.file_name().to_string_lossy().into_owned();
        if is_sensitive_path(&name) || is_ignored_dir_name(&name) {
            continue;
        }
        if ft.is_file() {
            files_list.push(name);
        }
    }
    let priority = |name: &str| -> u8 {
        let l = name.to_ascii_lowercase();
        if l.starts_with("readme") {
            0
        } else if matches!(
            l.as_str(),
            "package.json" | "pyproject.toml" | "cargo.toml" | "go.mod" | "pom.xml" | "build.gradle"
        ) {
            1
        } else if matches!(l.as_str(), "makefile" | "dockerfile" | "docker-compose.yml" | "compose.yaml") {
            2
        } else {
            3
        }
    };
    files_list.sort_by(|a, b| priority(a).cmp(&priority(b)).then_with(|| a.cmp(b)));
    files_list.truncate(16);
    files_list
}

fn build_project_summary(
    project_name: &str,
    snapshot: Option<&CitySnapshot>,
    repo_root: Option<&std::path::Path>,
) -> String {
    let Some(snap) = snapshot else {
        return format!(
            "\n\n---\nActive Agentcity Project: {project_name}\nNo snapshot loaded yet. Ask the user to analyze the project if they need architecture metrics."
        );
    };

    let mut districts: Vec<(&str, usize)> = snap
        .districts
        .iter()
        .map(|d| (d.name.as_str(), d.files.len()))
        .collect();
    districts.sort_by_key(|a| std::cmp::Reverse(a.1));
    let district_list = districts
        .iter()
        .take(10)
        .map(|(name, count)| format!("{name} ({count})"))
        .collect::<Vec<_>>()
        .join(", ");

    let mut by_in_degree: Vec<_> = snap.files.iter().collect();
    by_in_degree.sort_by_key(|a| std::cmp::Reverse(a.in_degree));
    let top_hubs = by_in_degree
        .iter()
        .take(8)
        .map(|f| format!("{} (in:{}, {} LOC)", f.path, f.in_degree, f.lines))
        .collect::<Vec<_>>()
        .join(", ");

    // Top-level folder map: lets the model pick paths directly instead of spending rounds on list_files.
    let mut top: std::collections::BTreeMap<&str, usize> = std::collections::BTreeMap::new();
    let mut root_files: Vec<String> = Vec::new();
    for f in &snap.files {
        match f.path.split_once('/') {
            Some((dir, _)) => *top.entry(dir).or_default() += 1,
            None => root_files.push(f.path.clone()),
        }
    }
    if let Some(root) = repo_root {
        for disk_file in root_disk_entries(root) {
            if !root_files.contains(&disk_file) {
                root_files.insert(0, disk_file);
            }
        }
    }
    root_files.truncate(16);

    let mut top_sorted: Vec<(&str, usize)> = top.into_iter().collect();
    top_sorted.sort_by_key(|a| std::cmp::Reverse(a.1));
    let folder_map = top_sorted
        .iter()
        .take(16)
        .map(|(d, c)| format!("{d}/ ({c})"))
        .collect::<Vec<_>>()
        .join(", ");

    let entry_points = snap
        .network
        .entry_points
        .iter()
        .take(6)
        .map(|e| e.path.as_str())
        .collect::<Vec<_>>()
        .join(", ");

    let mut by_complexity: Vec<_> = snap.files.iter().collect();
    by_complexity.sort_by_key(|a| std::cmp::Reverse(a.complexity));
    let top_complex = by_complexity
        .iter()
        .take(6)
        .map(|f| format!("{} (cx:{}, {} LOC)", f.path, f.complexity, f.lines))
        .collect::<Vec<_>>()
        .join(", ");

    let source_access = if repo_root.is_some() {
        "Full repository source on disk (including README, manifests, configs, docs, and code) is readable via `read_files`, `get_source`, `grep`, and `list_files`."
    } else {
        "Repository source checkout is not available on disk; rely on `search`, `find_symbol`, `get_district`, `explain`, `find_callers`, and `find_callees`."
    };

    format!(
        "\n\n---\nActive Agentcity Project: {project_name}\nStats: {} files, {} lines, {} functions, {} districts.\nTop districts: {district_list}\nFolders: {folder_map}\nRoot files: {}\nEntry points: {}\nTop hubs (fan-in): {top_hubs}\nTop complexity: {top_complex}\nSource access: {source_access}\n\nCodebase Navigation Playbook:\n1. The overview/folders/hubs above are already loaded. Never call `overview` or `hubs` just to repeat them.\n2. To inspect features, architecture, or how a subsystem works:\n   - Round 1: Call `read_files` on root README/manifests AND call `list_files` or `get_district` on primary source folders in parallel.\n   - Round 2: Follow concrete leads with `find_symbol`, `grep` (scope with `dir` and `file_ext`), `explain`, or `read_files` on key entry points, routes, and modules.\n   - Round 3+: Trace dependencies (`find_callers`, `find_callees`, `find_path`) or inspect exact lines (`get_source`) before answering.\n3. You have up to 6 tool rounds. Batch independent calls in parallel per round. Never guess paths, use `didYouMean` / `list_files` / `search` if a lookup misses, and never repeat an identical call.\n\nWriting & Grounding Standard (ASD-STE100):\n- Apply Simplified Technical English (ASD-STE100) silently to all prose: active voice, one idea per sentence (<=20 words for steps, <=25 words for descriptions), no semicolons (`;`), no phrasal verbs, no nominalizations, no marketing adjectives, <=3-word noun clusters, consistent term names (no synonym rotation), simple tenses, and preserved modality (`may`, `could`).\n- Never fabricate repository imports, classes, functions, parameters, or APIs. If a requested capability does not exist in this repository, state that fact clearly, cite the real extension point in source, and mark any custom snippet as not in the repository.\n- Wrap code block lines around 68 chars and keep Table / EntityList cell text concise so cards never clip in narrow sidebars.",
        snap.stats.total_files,
        snap.stats.total_lines,
        snap.stats.total_functions,
        snap.districts.len(),
        root_files.join(", "),
        if entry_points.is_empty() { "none detected".to_string() } else { entry_points },
    )
}

/// Drop bulk from earlier turns: long tool outputs are truncated so the prompt does not grow with every question.
fn compact_history(history: Vec<Value>) -> Vec<Value> {
    history
        .into_iter()
        .map(|mut m| {
            if m.get("role").and_then(|r| r.as_str()) == Some("tool") {
                if let Some(c) = m.get("content").and_then(|c| c.as_str()) {
                    if c.chars().count() > HISTORY_TOOL_RESULT_CHARS {
                        let cut: String = c.chars().take(HISTORY_TOOL_RESULT_CHARS).collect();
                        m["content"] = Value::String(format!("{cut}…[truncated]"));
                    }
                }
            }
            m
        })
        .collect()
}

fn tool_declarations() -> Value {
    json!([
        {
            "type": "function",
            "function": {
                "name": "search",
                "description": "Find files by path fragment or by function/class/type name. Use this first when you do not know the exact path.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "query": { "type": "string", "description": "Path fragment or symbol name (case-insensitive)." },
                        "limit": { "type": "integer", "minimum": 1, "maximum": 30 }
                    },
                    "required": ["query"],
                    "additionalProperties": false
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "list_files",
                "description": "List immediate child folders and files (both disk files like README/configs and analyzed code files) under a repository directory. Empty dir = repository root.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "dir": { "type": "string", "description": "Repository-relative directory, e.g. \"src/lib\"." }
                    },
                    "additionalProperties": false
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "grep",
                "description": "Regex search over repository file contents. Filter by `dir` and `file_ext` when exploring large repos; optionally include `context_lines`.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "pattern": { "type": "string", "description": "Rust-regex pattern." },
                        "dir": { "type": "string", "description": "Optional repository-relative directory to scope search." },
                        "file_ext": { "type": "string", "description": "Optional file extension filter without dot, e.g. \"ts\", \"py\", \"rs\"." },
                        "context_lines": { "type": "integer", "minimum": 0, "maximum": 3, "description": "Lines of surrounding context per match (0..3)." },
                        "ignore_case": { "type": "boolean" },
                        "limit": { "type": "integer", "minimum": 1, "maximum": 60 }
                    },
                    "required": ["pattern"],
                    "additionalProperties": false
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "get_district",
                "description": "Inspect a district or top-level module folder: returns file/line counts, subfolders, top hubs, top complexity files, entry points, and cross-district dependencies.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "name": { "type": "string", "description": "District name or folder prefix (e.g. \"src/components\" or \"phoenix\")." },
                        "limit": { "type": "integer", "minimum": 1, "maximum": 25 }
                    },
                    "required": ["name"],
                    "additionalProperties": false
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "find_symbol",
                "description": "Find exact or matching functions, classes, or types across the entire analyzed repository along with their file path, line number, and district.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "query": { "type": "string", "description": "Function, class, method, or type name (case-insensitive)." },
                        "kind": { "type": "string", "enum": ["any", "function", "class", "type"] },
                        "limit": { "type": "integer", "minimum": 1, "maximum": 30 }
                    },
                    "required": ["query"],
                    "additionalProperties": false
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "read_files",
                "description": "Batch-read slices from up to 5 repository files (e.g. README.md, package.json, entrypoints) in a single call.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "paths": {
                            "type": "array",
                            "maxItems": 5,
                            "items": {
                                "type": "object",
                                "properties": {
                                    "path": { "type": "string", "description": "Repository-relative file path." },
                                    "start_line": { "type": "integer", "minimum": 1 },
                                    "end_line": { "type": "integer", "minimum": 1 }
                                },
                                "required": ["path"],
                                "additionalProperties": false
                            }
                        }
                    },
                    "required": ["paths"],
                    "additionalProperties": false
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "overview",
                "description": "Return high-level stats, districts, top hubs, and entry points for the active Agentcity project.",
                "parameters": {
                    "type": "object",
                    "properties": {},
                    "additionalProperties": false
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "explain",
                "description": "Return parsed metadata for a specific repository file: language, lines, complexity, district, functions, classes, types, imports, and imported_by.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "path": { "type": "string", "description": "Repository-relative file path." }
                    },
                    "required": ["path"],
                    "additionalProperties": false
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "find_callers",
                "description": "List repository files that import or depend on the given file path.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "path": { "type": "string", "description": "Repository-relative file path." }
                    },
                    "required": ["path"],
                    "additionalProperties": false
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "find_callees",
                "description": "List internal repository files and external packages imported by the given file path.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "path": { "type": "string", "description": "Repository-relative file path." }
                    },
                    "required": ["path"],
                    "additionalProperties": false
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "find_path",
                "description": "Find the shortest directed import path between two repository files.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "from": { "type": "string", "description": "Starting file path." },
                        "to": { "type": "string", "description": "Destination file path." }
                    },
                    "required": ["from", "to"],
                    "additionalProperties": false
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "hubs",
                "description": "Return the top files ranked by in-degree (fan-in), out-degree (fan-out), complexity, or lines of code.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "sort_by": {
                            "type": "string",
                            "enum": ["in_degree", "out_degree", "complexity", "lines"]
                        },
                        "limit": { "type": "integer", "minimum": 1, "maximum": 25 }
                    },
                    "additionalProperties": false
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "get_source",
                "description": "Read a slice of lines (up to 200 lines) from a repository file.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "path": { "type": "string", "description": "Repository-relative file path." },
                        "start_line": { "type": "integer", "minimum": 1 },
                        "end_line": { "type": "integer", "minimum": 1 }
                    },
                    "required": ["path"],
                    "additionalProperties": false
                }
            }
        }
    ])
}

fn find_file<'a>(snap: &'a CitySnapshot, query: &str) -> Option<&'a codecity_core::layout::FileData> {
    let trimmed = query.trim().trim_start_matches("./");
    snap.files
        .iter()
        .find(|f| f.path == trimmed)
        .or_else(|| snap.files.iter().find(|f| f.path.ends_with(trimmed)))
}

/// "File not found" with the closest paths, so the model corrects itself in one step instead of guessing.
fn not_found(snap: &CitySnapshot, query: &str) -> Value {
    let q = query.trim().trim_start_matches("./").to_lowercase();
    let base = q.rsplit('/').next().unwrap_or(&q).to_string();
    let mut hits: Vec<&str> = snap
        .files
        .iter()
        .filter(|f| {
            let p = f.path.to_lowercase();
            !base.is_empty() && (p.contains(&base) || base.contains(p.rsplit('/').next().unwrap_or("")))
        })
        .map(|f| f.path.as_str())
        .take(6)
        .collect();
    hits.dedup();
    json!({
        "error": format!("File not found in snapshot: {query}"),
        "didYouMean": hits,
        "hint": "Use the `search` or `list_files` tool to find the exact path.",
    })
}

fn run_tool(
    name: &str,
    args_str: &str,
    snapshot: Option<&CitySnapshot>,
    repo_root: Option<&std::path::Path>,
) -> String {
    let args: Value = serde_json::from_str(args_str).unwrap_or_else(|_| json!({}));

    let result = match name {
        "overview" => {
            let Some(snap) = snapshot else {
                return json!({ "error": "No snapshot available for this project." }).to_string();
            };
            let mut districts: Vec<Value> = snap
                .districts
                .iter()
                .map(|d| json!({ "name": d.name, "files": d.files.len() }))
                .collect();
            districts.truncate(20);
            let hubs: Vec<Value> = snap
                .network
                .hubs
                .iter()
                .take(10)
                .map(|h| json!({ "path": h.path, "inDegree": h.in_degree }))
                .collect();
            let entry_points: Vec<Value> = snap
                .network
                .entry_points
                .iter()
                .take(10)
                .map(|e| json!({ "path": e.path, "outDegree": e.out_degree, "reachable": e.reachable }))
                .collect();
            json!({
                "totalFiles": snap.stats.total_files,
                "totalLines": snap.stats.total_lines,
                "totalFunctions": snap.stats.total_functions,
                "districts": districts,
                "hubs": hubs,
                "entryPoints": entry_points,
            })
        }
        "explain" => {
            let Some(snap) = snapshot else {
                return json!({ "error": "No snapshot available." }).to_string();
            };
            let path = args.get("path").and_then(|v| v.as_str()).unwrap_or("");
            match find_file(snap, path) {
                Some(f) => json!({
                    "path": f.path,
                    "language": f.language,
                    "lines": f.lines,
                    "complexity": f.complexity,
                    "district": f.district,
                    "inDegree": f.in_degree,
                    "outDegree": f.out_degree,
                    "functions": f.functions.iter().take(40).map(|fn_info| json!({
                        "name": fn_info.name,
                        "lines": fn_info.lines,
                        "exported": fn_info.exported,
                        "startLine": fn_info.start_line,
                    })).collect::<Vec<_>>(),
                    "classes": f.classes.iter().take(20).map(|c| &c.name).collect::<Vec<_>>(),
                    "types": f.types.iter().take(20).map(|t| &t.name).collect::<Vec<_>>(),
                    "imports": f.imports.iter().take(30).collect::<Vec<_>>(),
                    "importedBy": f.imported_by.iter().take(30).collect::<Vec<_>>(),
                    "externalImports": f.external_imports.iter().take(25).collect::<Vec<_>>(),
                }),
                None => not_found(snap, path),
            }
        }
        "find_callers" => {
            let Some(snap) = snapshot else {
                return json!({ "error": "No snapshot available." }).to_string();
            };
            let path = args.get("path").and_then(|v| v.as_str()).unwrap_or("");
            match find_file(snap, path) {
                Some(f) => json!({
                    "path": f.path,
                    "callerCount": f.imported_by.len(),
                    "callers": f.imported_by.iter().take(50).collect::<Vec<_>>(),
                }),
                None => not_found(snap, path),
            }
        }
        "find_callees" => {
            let Some(snap) = snapshot else {
                return json!({ "error": "No snapshot available." }).to_string();
            };
            let path = args.get("path").and_then(|v| v.as_str()).unwrap_or("");
            match find_file(snap, path) {
                Some(f) => json!({
                    "path": f.path,
                    "internalImports": f.imports.iter().take(50).collect::<Vec<_>>(),
                    "externalImports": f.external_imports.iter().take(50).collect::<Vec<_>>(),
                }),
                None => not_found(snap, path),
            }
        }
        "find_path" => {
            let Some(snap) = snapshot else {
                return json!({ "error": "No snapshot available." }).to_string();
            };
            let from_q = args.get("from").and_then(|v| v.as_str()).unwrap_or("");
            let to_q = args.get("to").and_then(|v| v.as_str()).unwrap_or("");
            let (Some(from_f), Some(to_f)) = (find_file(snap, from_q), find_file(snap, to_q)) else {
                return json!({ "error": "Could not locate one or both files in snapshot." })
                    .to_string();
            };
            let by_path: HashMap<&str, &codecity_core::layout::FileData> =
                snap.files.iter().map(|f| (f.path.as_str(), f)).collect();
            let mut visited: HashSet<&str> = HashSet::new();
            let mut prev: HashMap<&str, &str> = HashMap::new();
            let mut queue: VecDeque<&str> = VecDeque::new();
            visited.insert(from_f.path.as_str());
            queue.push_back(from_f.path.as_str());

            let mut found = false;
            while let Some(curr) = queue.pop_front() {
                if curr == to_f.path.as_str() {
                    found = true;
                    break;
                }
                if let Some(f) = by_path.get(curr) {
                    for imp in &f.imports {
                        if visited.insert(imp.as_str()) {
                            prev.insert(imp.as_str(), curr);
                            queue.push_back(imp.as_str());
                        }
                    }
                }
            }
            if found {
                let mut chain = vec![to_f.path.as_str()];
                let mut cursor = to_f.path.as_str();
                while let Some(&p) = prev.get(cursor) {
                    chain.push(p);
                    cursor = p;
                }
                chain.reverse();
                json!({ "found": true, "hops": chain.len().saturating_sub(1), "path": chain })
            } else {
                json!({ "found": false, "from": from_f.path, "to": to_f.path })
            }
        }
        "hubs" => {
            let Some(snap) = snapshot else {
                return json!({ "error": "No snapshot available." }).to_string();
            };
            let sort_by = args
                .get("sort_by")
                .and_then(|v| v.as_str())
                .unwrap_or("in_degree");
            let limit = args
                .get("limit")
                .and_then(|v| v.as_u64())
                .unwrap_or(10)
                .clamp(1, 25) as usize;
            let mut list: Vec<_> = snap.files.iter().collect();
            match sort_by {
                "out_degree" => list.sort_by_key(|a| std::cmp::Reverse(a.out_degree)),
                "complexity" => list.sort_by_key(|a| std::cmp::Reverse(a.complexity)),
                "lines" => list.sort_by_key(|a| std::cmp::Reverse(a.lines)),
                _ => list.sort_by_key(|a| std::cmp::Reverse(a.in_degree)),
            }
            let items: Vec<Value> = list
                .into_iter()
                .take(limit)
                .map(|f| {
                    json!({
                        "path": f.path,
                        "language": f.language,
                        "district": f.district,
                        "lines": f.lines,
                        "complexity": f.complexity,
                        "inDegree": f.in_degree,
                        "outDegree": f.out_degree,
                    })
                })
                .collect();
            json!({ "sortBy": sort_by, "files": items })
        }
        "search" => {
            let Some(snap) = snapshot else {
                return json!({ "error": "No snapshot available." }).to_string();
            };
            let q = args.get("query").and_then(|v| v.as_str()).unwrap_or("").trim().to_lowercase();
            if q.is_empty() {
                return json!({ "error": "query is required" }).to_string();
            }
            let limit = args.get("limit").and_then(|v| v.as_u64()).unwrap_or(15).clamp(1, 30) as usize;
            let mut scored: Vec<(u32, Value)> = Vec::new();
            for f in &snap.files {
                let mut score = 0u32;
                let path_l = f.path.to_lowercase();
                if path_l.rsplit('/').next().map(|n| n == q).unwrap_or(false) {
                    score += 6;
                } else if path_l.contains(&q) {
                    score += 3;
                }
                let mut symbols: Vec<String> = Vec::new();
                for sym in f
                    .functions
                    .iter()
                    .map(|x| x.name.as_str())
                    .chain(f.classes.iter().map(|x| x.name.as_str()))
                    .chain(f.types.iter().map(|x| x.name.as_str()))
                {
                    if sym.to_lowercase().contains(&q) {
                        score += 2;
                        if symbols.len() < 5 {
                            symbols.push(sym.to_string());
                        }
                    }
                }
                if score > 0 {
                    scored.push((
                        score,
                        json!({ "path": f.path, "district": f.district, "lines": f.lines, "symbols": symbols }),
                    ));
                }
            }
            scored.sort_by_key(|(s, _)| std::cmp::Reverse(*s));
            let total = scored.len();
            json!({
                "query": q,
                "totalMatches": total,
                "matches": scored.into_iter().take(limit).map(|(_, v)| v).collect::<Vec<_>>(),
            })
        }
        "list_files" => {
            let dir_raw = args.get("dir").and_then(|v| v.as_str()).unwrap_or("").trim();
            let dir = if dir_raw == "." { "" } else { dir_raw.trim_matches('/') };
            if is_sensitive_path(dir) {
                return json!({ "error": "Listing .git or .env directories is not permitted." }).to_string();
            }
            let prefix = if dir.is_empty() { String::new() } else { format!("{dir}/") };
            let mut folders: std::collections::BTreeMap<String, usize> = std::collections::BTreeMap::new();
            let mut snap_by_name: std::collections::BTreeMap<String, (usize, usize)> = std::collections::BTreeMap::new();

            if let Some(snap) = snapshot {
                for f in &snap.files {
                    let Some(rest) = f.path.strip_prefix(prefix.as_str()) else { continue };
                    match rest.split_once('/') {
                        Some((folder, _)) => *folders.entry(folder.to_string()).or_default() += 1,
                        None => {
                            snap_by_name.insert(rest.to_string(), (f.lines, f.complexity));
                        }
                    }
                }
            }

            // Merge real filesystem entries so docs/manifests/configs (README.md, pyproject.toml, etc.) appear alongside code metrics.
            let mut disk_files: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();
            if let Some(root) = repo_root {
                let target_res = if dir.is_empty() {
                    Ok(root.to_path_buf())
                } else {
                    files::resolve_readable_in_root(root, dir)
                };
                if let Ok(target) = target_res {
                    if target.is_dir() {
                        if let Ok(rd) = std::fs::read_dir(&target) {
                            for entry in rd.flatten() {
                                let name = entry.file_name().to_string_lossy().into_owned();
                                if is_sensitive_path(&name) || is_ignored_dir_name(&name) {
                                    continue;
                                }
                                let Ok(ft) = entry.file_type() else { continue };
                                if ft.is_dir() {
                                    folders.entry(name).or_insert(0);
                                } else if ft.is_file() {
                                    disk_files.insert(name);
                                }
                            }
                        }
                    }
                }
            }

            let mut file_names: std::collections::BTreeSet<String> = snap_by_name.keys().cloned().collect();
            file_names.extend(disk_files);

            if folders.is_empty() && file_names.is_empty() {
                return json!({
                    "error": format!("No files under: {dir}"),
                    "hint": "Call list_files with an empty dir for the repository root."
                })
                .to_string();
            }

            let files_json: Vec<Value> = file_names
                .into_iter()
                .take(100)
                .map(|name| {
                    if let Some((lines, complexity)) = snap_by_name.get(&name) {
                        json!({ "name": name, "lines": lines, "complexity": complexity })
                    } else {
                        json!({ "name": name })
                    }
                })
                .collect();

            json!({
                "dir": dir,
                "folders": folders.iter().map(|(n, c)| json!({ "name": n, "files": c })).collect::<Vec<_>>(),
                "files": files_json,
            })
        }
        "grep" => {
            let Some(root) = repo_root else {
                return json!({ "error": "grep is only available for local or cloned repositories. Use `search` or `find_symbol` instead." }).to_string();
            };
            let pattern = args.get("pattern").and_then(|v| v.as_str()).unwrap_or("");
            if pattern.is_empty() {
                return json!({ "error": "pattern is required" }).to_string();
            }
            let ignore_case = args.get("ignore_case").and_then(|v| v.as_bool()).unwrap_or(true);
            let limit = args.get("limit").and_then(|v| v.as_u64()).unwrap_or(30).clamp(1, 60) as usize;
            let context_lines = args.get("context_lines").and_then(|v| v.as_u64()).unwrap_or(0).clamp(0, 3) as usize;
            let file_ext = args
                .get("file_ext")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().trim_start_matches('.').to_ascii_lowercase())
                .filter(|s| !s.is_empty());

            let re = match regex::RegexBuilder::new(pattern).case_insensitive(ignore_case).size_limit(1 << 20).build() {
                Ok(r) => r,
                Err(e) => return json!({ "error": format!("Invalid regex: {e}") }).to_string(),
            };
            let sub_raw = args.get("dir").and_then(|v| v.as_str()).unwrap_or("").trim();
            let sub = if sub_raw == "." { "" } else { sub_raw.trim_matches('/') };
            if is_sensitive_path(sub) {
                return json!({ "error": "Searching inside .git or .env is not permitted." }).to_string();
            }
            let start = if sub.is_empty() {
                root.to_path_buf()
            } else {
                match files::resolve_readable_in_root(root, sub) {
                    Ok(p) => p,
                    Err(e) => return json!({ "error": e }).to_string(),
                }
            };
            let mut matches: Vec<Value> = Vec::new();
            let mut scanned = 0usize;
            let mut truncated = false;
            'walk: for entry in ignore::WalkBuilder::new(&start).max_filesize(Some(1_000_000)).build().flatten() {
                if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
                    continue;
                }
                let path = entry.path();
                let rel = path.strip_prefix(root).unwrap_or(path).to_string_lossy().replace('\\', "/");
                if rel.split('/').any(|c| is_sensitive_path(c) || is_ignored_dir_name(c)) || is_noisy_grep_file(&rel) {
                    continue;
                }
                if let Some(ref ext) = file_ext {
                    let cur_ext = path
                        .extension()
                        .and_then(|e| e.to_str())
                        .map(|s| s.to_ascii_lowercase())
                        .unwrap_or_default();
                    if cur_ext != *ext {
                        continue;
                    }
                }
                scanned += 1;
                if scanned > 6000 {
                    truncated = true;
                    break;
                }
                let Ok(text) = std::fs::read_to_string(path) else { continue };
                if context_lines == 0 {
                    for (i, line) in text.lines().enumerate() {
                        if re.is_match(line) {
                            matches.push(json!({
                                "path": rel,
                                "line": i + 1,
                                "text": line.trim().chars().take(180).collect::<String>(),
                            }));
                            if matches.len() >= limit {
                                truncated = true;
                                break 'walk;
                            }
                        }
                    }
                } else {
                    let all_lines: Vec<&str> = text.lines().collect();
                    for (i, line) in all_lines.iter().enumerate() {
                        if re.is_match(line) {
                            let s = i.saturating_sub(context_lines);
                            let e = (i + context_lines + 1).min(all_lines.len());
                            let ctx: Vec<String> = all_lines[s..e]
                                .iter()
                                .enumerate()
                                .map(|(offset, l)| format!("{}: {}", s + offset + 1, l.chars().take(160).collect::<String>()))
                                .collect();
                            matches.push(json!({
                                "path": rel,
                                "line": i + 1,
                                "text": line.trim().chars().take(180).collect::<String>(),
                                "context": ctx,
                            }));
                            if matches.len() >= limit {
                                truncated = true;
                                break 'walk;
                            }
                        }
                    }
                }
            }
            json!({ "pattern": pattern, "matches": matches, "scannedFiles": scanned, "truncated": truncated })
        }
        "get_district" => {
            let Some(snap) = snapshot else {
                return json!({ "error": "No snapshot available." }).to_string();
            };
            let query = args.get("name").and_then(|v| v.as_str()).unwrap_or("").trim();
            if query.is_empty() {
                return json!({ "error": "name is required" }).to_string();
            }
            let limit = args.get("limit").and_then(|v| v.as_u64()).unwrap_or(12).clamp(1, 25) as usize;
            let q_lc = query.trim_matches('/').to_ascii_lowercase();

            // Match exact district name (case-insensitive) OR files under a path prefix
            let matched_district = snap.districts.iter().find(|d| d.name.eq_ignore_ascii_case(query))
                .or_else(|| snap.districts.iter().find(|d| d.name.to_ascii_lowercase().contains(&q_lc)));

            let matching_files: Vec<_> = if let Some(dist) = matched_district {
                snap.files.iter().filter(|f| f.district == dist.name).collect()
            } else {
                let pfx = format!("{}/", query.trim_matches('/'));
                snap.files
                    .iter()
                    .filter(|f| f.path.to_ascii_lowercase().starts_with(&format!("{q_lc}/")) || f.path.starts_with(&pfx))
                    .collect()
            };

            if matching_files.is_empty() {
                let available: Vec<&str> = snap.districts.iter().take(15).map(|d| d.name.as_str()).collect();
                return json!({
                    "error": format!("No district or folder matched: {query}"),
                    "availableDistricts": available,
                })
                .to_string();
            }

            let scope_name = matched_district.map(|d| d.name.as_str()).unwrap_or(query);
            let total_lines: usize = matching_files.iter().map(|f| f.lines).sum();
            let mut sub_counts: std::collections::BTreeMap<String, usize> = std::collections::BTreeMap::new();
            let dist_by_path: HashMap<&str, &str> = snap.files.iter().map(|f| (f.path.as_str(), f.district.as_str())).collect();
            let mut out_districts: HashMap<&str, usize> = HashMap::new();
            let mut in_districts: HashMap<&str, usize> = HashMap::new();

            for f in &matching_files {
                if let Some(ref sf) = f.sub_folder {
                    if !sf.is_empty() {
                        *sub_counts.entry(sf.clone()).or_default() += 1;
                    }
                }
                for imp in &f.imports {
                    if let Some(&target_d) = dist_by_path.get(imp.as_str()) {
                        if target_d != f.district {
                            *out_districts.entry(target_d).or_default() += 1;
                        }
                    }
                }
                for caller in &f.imported_by {
                    if let Some(&src_d) = dist_by_path.get(caller.as_str()) {
                        if src_d != f.district {
                            *in_districts.entry(src_d).or_default() += 1;
                        }
                    }
                }
            }

            let mut by_hub = matching_files.clone();
            by_hub.sort_by_key(|f| std::cmp::Reverse((f.in_degree, f.lines)));
            let mut by_cx = matching_files.clone();
            by_cx.sort_by_key(|f| std::cmp::Reverse((f.complexity, f.lines)));

            let mut top_out: Vec<(&str, usize)> = out_districts.into_iter().collect();
            top_out.sort_by_key(|a| std::cmp::Reverse(a.1));
            let mut top_in: Vec<(&str, usize)> = in_districts.into_iter().collect();
            top_in.sort_by_key(|a| std::cmp::Reverse(a.1));

            json!({
                "scope": scope_name,
                "totalFiles": matching_files.len(),
                "totalLines": total_lines,
                "subfolders": sub_counts.into_iter().take(20).map(|(k, v)| json!({ "name": k, "files": v })).collect::<Vec<_>>(),
                "topHubs": by_hub.into_iter().take(limit).map(|f| json!({
                    "path": f.path, "lines": f.lines, "inDegree": f.in_degree, "complexity": f.complexity
                })).collect::<Vec<_>>(),
                "topComplexity": by_cx.into_iter().take(8).map(|f| json!({
                    "path": f.path, "lines": f.lines, "complexity": f.complexity
                })).collect::<Vec<_>>(),
                "dependsOnDistricts": top_out.into_iter().take(8).map(|(d, c)| json!({ "district": d, "edges": c })).collect::<Vec<_>>(),
                "usedByDistricts": top_in.into_iter().take(8).map(|(d, c)| json!({ "district": d, "edges": c })).collect::<Vec<_>>(),
            })
        }
        "find_symbol" => {
            let Some(snap) = snapshot else {
                return json!({ "error": "No snapshot available." }).to_string();
            };
            let q = args.get("query").and_then(|v| v.as_str()).unwrap_or("").trim();
            if q.is_empty() {
                return json!({ "error": "query is required" }).to_string();
            }
            let kind_filter = args.get("kind").and_then(|v| v.as_str()).unwrap_or("any");
            let limit = args.get("limit").and_then(|v| v.as_u64()).unwrap_or(20).clamp(1, 30) as usize;
            let q_lc = q.to_ascii_lowercase();

            let mut hits: Vec<(u8, u32, Value)> = Vec::new();
            let score_name = |name: &str| -> Option<u8> {
                let n_lc = name.to_ascii_lowercase();
                if n_lc == q_lc {
                    Some(3)
                } else if n_lc.starts_with(&q_lc) {
                    Some(2)
                } else if n_lc.contains(&q_lc) {
                    Some(1)
                } else {
                    None
                }
            };

            for f in &snap.files {
                if kind_filter == "any" || kind_filter == "function" {
                    for fn_info in &f.functions {
                        if let Some(rank) = score_name(&fn_info.name) {
                            hits.push((
                                rank,
                                f.in_degree,
                                json!({
                                    "symbol": fn_info.name,
                                    "kind": "function",
                                    "path": f.path,
                                    "line": fn_info.start_line,
                                    "lines": fn_info.lines,
                                    "exported": fn_info.exported,
                                    "district": f.district,
                                }),
                            ));
                        }
                    }
                }
                if kind_filter == "any" || kind_filter == "class" {
                    for cls in &f.classes {
                        if let Some(rank) = score_name(&cls.name) {
                            hits.push((
                                rank,
                                f.in_degree,
                                json!({
                                    "symbol": cls.name,
                                    "kind": "class",
                                    "path": f.path,
                                    "line": cls.start_line,
                                    "endLine": cls.end_line,
                                    "district": f.district,
                                }),
                            ));
                        }
                    }
                }
                if kind_filter == "any" || kind_filter == "type" {
                    for ty in &f.types {
                        if let Some(rank) = score_name(&ty.name) {
                            hits.push((
                                rank,
                                f.in_degree,
                                json!({
                                    "symbol": ty.name,
                                    "kind": "type",
                                    "path": f.path,
                                    "line": ty.start_line,
                                    "district": f.district,
                                }),
                            ));
                        }
                    }
                }
            }

            hits.sort_by_key(|(rank, in_deg, _)| std::cmp::Reverse((*rank, *in_deg)));
            let total = hits.len();
            json!({
                "query": q,
                "totalMatches": total,
                "matches": hits.into_iter().take(limit).map(|(_, _, v)| v).collect::<Vec<_>>(),
            })
        }
        "read_files" => {
            let Some(root) = repo_root else {
                return json!({ "error": "Source reading is not available for this project because no local/cached checkout was found." }).to_string();
            };
            let Some(arr) = args.get("paths").and_then(|v| v.as_array()) else {
                return json!({ "error": "paths array is required" }).to_string();
            };
            let results: Vec<Value> = arr
                .iter()
                .take(5)
                .map(|item| {
                    let path = item.get("path").and_then(|v| v.as_str()).unwrap_or("");
                    let start = item
                        .get("start_line")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(1)
                        .clamp(1, 1_000_000) as usize;
                    let end_req = item
                        .get("end_line")
                        .and_then(|v| v.as_u64())
                        .map(|v| v.min(1_000_000) as usize)
                        .unwrap_or_else(|| start.saturating_add(119));
                    let end = end_req.max(start).min(start.saturating_add(119));

                    match resolve_repo_file(root, path, snapshot) {
                        Ok((rel, abs)) => read_source_slice(&rel, &abs, start, end),
                        Err(err_val) => json!({ "requestedPath": path, "error": err_val }),
                    }
                })
                .collect();
            json!({ "files": results })
        }
        "get_source" => {
            let path = args.get("path").and_then(|v| v.as_str()).unwrap_or("");
            let Some(root) = repo_root else {
                return json!({ "error": "Source reading is not available for this project because no local/cached checkout was found." }).to_string();
            };
            let start = args
                .get("start_line")
                .and_then(|v| v.as_u64())
                .unwrap_or(1)
                .clamp(1, 1_000_000) as usize;
            let end_req = args
                .get("end_line")
                .and_then(|v| v.as_u64())
                .map(|v| v.min(1_000_000) as usize)
                .unwrap_or_else(|| start.saturating_add(120));
            let end = end_req
                .max(start)
                .min(start.saturating_add(MAX_SOURCE_LINES - 1));

            match resolve_repo_file(root, path, snapshot) {
                Ok((rel, abs)) => read_source_slice(&rel, &abs, start, end),
                Err(err_val) => err_val,
            }
        }
        _ => json!({ "error": format!("Unknown tool: {name}") }),
    };

    result.to_string()
}

#[derive(Default)]
struct PendingToolCall {
    id: String,
    name: String,
    arguments: String,
}

pub fn is_localhost_url(raw: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(raw.trim()) else {
        return false;
    };
    if url.scheme() != "http" && url.scheme() != "https" {
        return false;
    }
    matches!(
        url.host_str().map(|h| h.to_ascii_lowercase()).as_deref(),
        Some("localhost" | "127.0.0.1" | "[::1]" | "::1")
    )
}

pub fn validate_base_url(raw: &str) -> Result<reqwest::Url, String> {
    let url = reqwest::Url::parse(raw.trim())
        .map_err(|_| "Provider Base URL is not a valid URL".to_string())?;
    let scheme = url.scheme();
    if scheme != "http" && scheme != "https" {
        return Err("Provider Base URL must use https:// (or http:// for localhost)".to_string());
    }
    let Some(host) = url.host_str() else {
        return Err("Provider Base URL must include a hostname".to_string());
    };
    let lower = host.to_ascii_lowercase();
    let is_loopback = matches!(lower.as_str(), "localhost" | "127.0.0.1" | "[::1]" | "::1");
    if scheme == "http" && !is_loopback {
        return Err("Remote provider endpoints must use https://".to_string());
    }
    // Block cloud metadata & link-local IPs (e.g. 169.254.169.254, 0.0.0.0, fe80::).
    if let Ok(ip) = host.trim_matches(|c| c == '[' || c == ']').parse::<std::net::IpAddr>() {
        let blocked = match ip {
            std::net::IpAddr::V4(v4) => v4.is_link_local() || v4.is_unspecified() || v4.is_broadcast(),
            std::net::IpAddr::V6(v6) => {
                v6.is_unspecified() || (v6.segments()[0] & 0xffc0) == 0xfe80
            }
        };
        if blocked {
            return Err("Link-local or unspecified IP addresses are not allowed".to_string());
        }
    }
    Ok(url)
}

fn redact_url_for_error(raw: &str) -> String {
    if let Ok(mut u) = reqwest::Url::parse(raw) {
        let _ = u.set_username("");
        let _ = u.set_password(None);
        u.set_query(None);
        u.set_fragment(None);
        u.to_string()
    } else {
        "endpoint".to_string()
    }
}

pub fn chat_completions_url(base_url: &str) -> String {
    let trimmed = base_url.trim().trim_end_matches('/');
    if trimmed.ends_with("/chat/completions") {
        trimmed.to_string()
    } else {
        format!("{trimmed}/chat/completions")
    }
}

pub(crate) fn sanitize_api_key(raw: &str) -> String {
    raw.chars().filter(|c| !c.is_control() && !c.is_whitespace()).collect()
}

pub(crate) fn format_reqwest_error(e: &reqwest::Error) -> String {
    let mut parts = vec![e.to_string()];
    let mut cur = std::error::Error::source(e);
    while let Some(src) = cur {
        parts.push(src.to_string());
        cur = src.source();
    }
    parts.join(" → ")
}

pub(crate) fn build_http_client(timeout_secs: Option<u64>) -> Result<reqwest::Client, String> {
    let mut b = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(15))
        .user_agent("Agentcity/0.1.2")
        .http1_only();
    if let Some(secs) = timeout_secs {
        b = b.timeout(std::time::Duration::from_secs(secs));
    }
    b.build().map_err(|e| e.to_string())
}

fn esc_openui(s: &str) -> String {
    s.replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('\n', "\\n")
        .replace('\r', "")
}

/// Generate a live OpenUI Lang response directly from the active project's
/// `CitySnapshot` so Assistant works immediately for local testing without an API key.
fn build_demo_openui_response(
    project_name: &str,
    user_text: &str,
    snapshot: Option<&CitySnapshot>,
) -> String {
    let Some(snap) = snapshot else {
        return format!(
            "root = Stack([hdr])\nhdr = CardHeader(\"{}\", \"No snapshot analyzed yet. Run analysis on this project to inspect files, hubs, and call graphs.\")",
            esc_openui(project_name)
        );
    };

    let lower = user_text.to_lowercase();
    let mut files_by_hub: Vec<_> = snap.files.iter().collect();
    files_by_hub.sort_by_key(|f| std::cmp::Reverse((f.in_degree, f.lines)));

    let mut files_by_cplx: Vec<_> = snap.files.iter().collect();
    files_by_cplx.sort_by_key(|f| std::cmp::Reverse((f.complexity, f.lines)));

    let mut lines: Vec<String> = Vec::new();
    let mut children: Vec<String> = Vec::new();

    lines.push(format!(
        "hdr = CardHeader(\"{}: Architecture Snapshot\", \"{} files · {} lines · {} functions · {} districts\")",
        esc_openui(project_name),
        snap.stats.total_files,
        snap.stats.total_lines,
        snap.stats.total_functions,
        snap.districts.len(),
    ));
    children.push("hdr".to_string());

    // Language / district tags using built-in OpenUI TagBlock
    let mut dist_counts: Vec<(&str, usize)> = snap
        .districts
        .iter()
        .map(|d| (d.name.as_str(), d.files.len()))
        .collect();
    dist_counts.sort_by_key(|a| std::cmp::Reverse(a.1));
    if !dist_counts.is_empty() {
        let tags: Vec<String> = dist_counts
            .iter()
            .take(5)
            .map(|(name, count)| format!("Tag(\"{} ({})\")", esc_openui(name), count))
            .collect();
        lines.push(format!("tags = TagBlock([{}])", tags.join(", ")));
        children.push("tags".to_string());
    }

    // District breakdown table using built-in OpenUI Table + Col
    if dist_counts.len() >= 2 && !lower.contains("audit") {
        let names: Vec<String> = dist_counts
            .iter()
            .take(6)
            .map(|(n, _)| format!("\"{}\"", esc_openui(n)))
            .collect();
        let counts: Vec<String> = dist_counts
            .iter()
            .take(6)
            .map(|(_, c)| c.to_string())
            .collect();
        lines.push(format!(
            "tbl = Table([Col(\"District\", [{}]), Col(\"Files\", [{}], \"number\")])",
            names.join(", "),
            counts.join(", ")
        ));
        children.push("tbl".to_string());
    }

    // Build a real Mermaid flowchart from the top connected files in the snapshot.
    let mut edges: Vec<String> = Vec::new();
    for f in files_by_hub.iter().take(6) {
        let from_name = f.path.rsplit('/').next().unwrap_or(&f.path);
        let from_id = format!("n{}", edges.len());
        for imp in f.imports.iter().take(2) {
            let to_name = imp.rsplit('/').next().unwrap_or(imp);
            let to_id = format!("t{}", edges.len());
            edges.push(format!(
                "  {from_id}[\"{}\"] --> {to_id}[\"{}\"]",
                from_name.replace('"', "'"),
                to_name.replace('"', "'"),
            ));
            if edges.len() >= 8 {
                break;
            }
        }
        if edges.len() >= 8 {
            break;
        }
    }
    if !edges.is_empty() && !lower.contains("audit") {
        let mermaid = format!("flowchart LR\\n{}", edges.join("\\n"));
        lines.push(format!(
            "diag = CodeCityMermaid(\"{}\", \"Top Module Dependencies\")",
            mermaid.replace('"', "\\\"")
        ));
        children.push("diag".to_string());
    }

    // Complexity / audit list from real snapshot files
    if lower.contains("audit") || lower.contains("risk") || lower.contains("complex") {
        let findings: Vec<String> = files_by_cplx
            .iter()
            .take(5)
            .map(|f| {
                let sev = if f.complexity >= 25 {
                    "high"
                } else if f.complexity >= 10 {
                    "medium"
                } else {
                    "low"
                };
                format!(
                    "{{ severity: \"{}\", title: \"Complexity {} ({} lines, {} imports)\", path: \"{}\", line: 1, detail: \"District: {} · {} functions\" }}",
                    sev,
                    f.complexity,
                    f.lines,
                    f.imports.len(),
                    esc_openui(&f.path),
                    esc_openui(&f.district),
                    f.functions.len(),
                )
            })
            .collect();
        lines.push(format!(
            "sec = CodeCitySecurityList(\"Complexity & Coupling Hotspots\", [{}])",
            findings.join(", ")
        ));
        children.push("sec".to_string());
    }

    // Clickable CodeCityFileCard items for the top files
    let featured = if lower.contains("complex") {
        &files_by_cplx
    } else {
        &files_by_hub
    };
    for (idx, f) in featured.iter().take(4).enumerate() {
        let var = format!("f{idx}");
        let lang = if f.language.is_empty() {
            "File"
        } else {
            f.language.as_str()
        };
        let summary = format!(
            "District: {} · {} functions · {} imports · imported by {} files.",
            f.district,
            f.functions.len(),
            f.imports.len(),
            f.imported_by.len(),
        );
        lines.push(format!(
            "{var} = CodeCityFileCard(\"{}\", \"{}\", \"{}\", {}, {}, 1)",
            esc_openui(&f.path),
            esc_openui(&summary),
            esc_openui(lang),
            f.lines,
            f.complexity,
        ));
        children.push(var);
    }

    // Interactive follow-up action buttons so clicking a suggestion sends the next turn
    lines.push(
        "fBtn1 = Button(\"Highlight complexity & audit risks\", @ToAssistant(\"Highlight complexity & audit risks\"), \"secondary\", \"normal\", \"small\")"
            .to_string(),
    );
    lines.push(
        "fBtn2 = Button(\"Map core architecture and dependencies\", @ToAssistant(\"Map core architecture and dependencies\"), \"secondary\", \"normal\", \"small\")"
            .to_string(),
    );
    lines.push("followups = Buttons([fBtn1, fBtn2], \"row\")".to_string());
    children.push("followups".to_string());

    format!("root = Stack([{}])\n{}", children.join(", "), lines.join("\n"))
}

/// Keys owned by a local Hermes install, used when none is saved in the app:
/// - gateway on 127.0.0.1:8642 -> `API_SERVER_KEY` in ~/.hermes/.env
/// - the endpoint Hermes itself is set up with -> `model.api_key` in ~/.hermes/config.yaml
pub fn hermes_env_key(base_url: &str) -> Option<String> {
    let home = std::path::PathBuf::from(std::env::var("HOME").ok()?);
    let unquote = |v: &str| v.trim().trim_matches(|c| c == '"' || c == '\'').to_string();
    if is_localhost_url(base_url) && base_url.contains(":8642") {
        return std::fs::read_to_string(home.join(".hermes/.env")).ok()?.lines().find_map(|l| {
            let v = unquote(l.trim().strip_prefix("API_SERVER_KEY=")?);
            (!v.is_empty()).then_some(v)
        });
    }
    let host = reqwest::Url::parse(base_url.trim()).ok()?.host_str()?.to_ascii_lowercase();
    let cfg = std::fs::read_to_string(home.join(".hermes/config.yaml")).ok()?;
    let mut cfg_host = None;
    for line in cfg.lines() {
        let t = line.trim();
        if let Some(u) = t.strip_prefix("base_url:") {
            cfg_host = reqwest::Url::parse(&unquote(u)).ok().and_then(|u| u.host_str().map(str::to_ascii_lowercase));
        } else if let Some(k) = t.strip_prefix("api_key:") {
            if cfg_host.as_deref() == Some(host.as_str()) {
                let k = unquote(k);
                if !k.is_empty() {
                    return Some(k);
                }
            }
        }
    }
    None
}

pub async fn discover_models(base_url: &str, api_key: Option<&str>) -> Result<Vec<String>, String> {
    let _ = validate_base_url(base_url)?;
    let trimmed = base_url.trim().trim_end_matches('/');
    let url = format!("{trimmed}/models");
    let client = build_http_client(Some(8))?;
    let mut req = client.get(&url);
    if let Some(key) = api_key.map(sanitize_api_key).filter(|k| !k.is_empty()) {
        req = req.bearer_auth(key);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("Could not reach {}: {}", redact_url_for_error(&url), format_reqwest_error(&e)))?;
    if !resp.status().is_success() {
        let status = resp.status().as_u16();
        let body = resp.text().await.unwrap_or_default();
        let (_, msg) = parse_gateway_error(&body, status);
        return Err(msg);
    }
    let val: Value = resp.json().await.map_err(|e| e.to_string())?;
    let mut ids = Vec::new();
    if let Some(arr) = val.get("data").and_then(|v| v.as_array()) {
        for item in arr {
            if let Some(id) = item.get("id").and_then(|v| v.as_str()) {
                // Gemini returns "models/gemini-2.5-flash"; strip leading "models/" if present.
                ids.push(id.strip_prefix("models/").unwrap_or(id).to_string());
            }
        }
    }
    Ok(ids)
}

pub fn spawn_chat_stream(
    app_handle: AppHandle,
    db: &Database,
    streams: ActiveStreams,
    params: ChatRequestParams,
) -> Result<(), String> {
    let provider = db
        .get_setting(SETTING_PROVIDER)
        .ok()
        .flatten()
        .unwrap_or_else(|| "demo".to_string());

    let project = db
        .get_project(&params.project_id)?
        .ok_or_else(|| "Project not found".to_string())?;
    let snapshot = db.get_snapshot(&params.project_id).ok().flatten();

    // Built-in Demo mode: streams real OpenUI Lang built from the project's snapshot
    // over the exact same SSE pipeline, so Assistant works immediately without any API key.
    if provider == "demo" {
        let (cancel_tx, mut cancel_rx) = oneshot::channel::<()>();
        streams.register(params.request_id.clone(), cancel_tx);
        let event_name = format!("openui:chunk:{}", params.request_id);
        let request_id = params.request_id.clone();
        let thread_id = params.thread_id.clone();
        let user_message = params.user_message.clone();
        let user_text = user_message
            .get("content")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let project_name = project.name.clone();

        tauri::async_runtime::spawn(async move {
            let _ = app_handle.emit(&event_name, json!({
                "kind": "tool_start",
                "id": "demo-tool-1",
                "name": "overview",
                "arguments": "{\"depth\":2}",
            }));
            tokio::time::sleep(std::time::Duration::from_millis(120)).await;
            let _ = app_handle.emit(&event_name, json!({
                "kind": "tool_result",
                "id": "demo-tool-1",
                "name": "overview",
                "content": "{\"status\":\"ok\"}",
            }));
            let _ = app_handle.emit(&event_name, json!({
                "kind": "tool_start",
                "id": "demo-tool-2",
                "name": "hubs",
                "arguments": "{\"limit\":6}",
            }));
            tokio::time::sleep(std::time::Duration::from_millis(120)).await;
            let _ = app_handle.emit(&event_name, json!({
                "kind": "tool_result",
                "id": "demo-tool-2",
                "name": "hubs",
                "content": "{\"status\":\"ok\"}",
            }));

            let full = build_demo_openui_response(&project_name, &user_text, snapshot.as_ref());
            let mut cancelled = false;
            for line in full.lines() {
                if cancel_rx.try_recv().is_ok() {
                    cancelled = true;
                    break;
                }
                let piece = format!("{line}\n");
                let chunk = json!({
                    "id": format!("demo-{}", request_id),
                    "object": "chat.completion.chunk",
                    "choices": [{
                        "index": 0,
                        "delta": { "role": "assistant", "content": piece },
                        "finish_reason": Value::Null
                    }]
                });
                let _ = app_handle.emit(&event_name, json!({ "kind": "chunk", "data": chunk }));
                tokio::time::sleep(std::time::Duration::from_millis(35)).await;
            }
            if !cancelled {
                let stop_chunk = json!({
                    "id": format!("demo-{}", request_id),
                    "object": "chat.completion.chunk",
                    "choices": [{
                        "index": 0,
                        "delta": {},
                        "finish_reason": "stop"
                    }]
                });
                let _ = app_handle.emit(&event_name, json!({ "kind": "chunk", "data": stop_chunk }));
                if let Ok(write_db) = Database::new() {
                    let _ = write_db.append_openui_messages(
                        &thread_id,
                        &[user_message, json!({ "role": "assistant", "content": full })],
                    );
                }
            }
            streams.remove(&request_id);
            let _ = app_handle.emit(&event_name, json!({ "kind": "done" }));
        });
        return Ok(());
    }

    let (endpoint_url, model_id, api_key_opt, base_prompt) = if provider == "gateway" {
        let model = validate_model(params.model.as_deref())?;
        let api_key = db.thesys_api_key().map(|k| sanitize_api_key(&k)).ok_or_else(|| {
            "OpenUI Gateway needs a key. Add one in Settings, Cody, or choose another provider."
                .to_string()
        })?;
        (
            GATEWAY_CHAT_URL.to_string(),
            model.to_string(),
            Some(api_key),
            OPENUI_SYSTEM_PROMPT,
        )
    } else {
        let base_url = db
            .get_setting(SETTING_BASE_URL)
            .ok()
            .flatten()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| DEFAULT_DIRECT_BASE_URL.to_string());
        let _ = validate_base_url(&base_url)?;
        let saved_model = db
            .get_setting(SETTING_MODEL)
            .ok()
            .flatten()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| DEFAULT_DIRECT_MODEL.to_string());
        let model = params
            .model
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(saved_model.as_str())
            .to_string();
        // The container's key in ~/.hermes/.env is authoritative for the local gateway;
        // a stale saved key must not shadow it.
        let api_key = hermes_env_key(&base_url)
            .or_else(|| db.direct_api_key(&base_url))
            .map(|k| sanitize_api_key(&k))
            .filter(|k| !k.is_empty());
        if api_key.is_none() && !is_localhost_url(&base_url) {
            return Err(
                "This address needs a key. Add one in Settings, Cody."
                    .to_string(),
            );
        }
        (
            chat_completions_url(&base_url),
            model,
            api_key,
            OPENUI_DIRECT_SYSTEM_PROMPT,
        )
    };

    let history = db.get_openui_messages(&params.thread_id)?;
    let repo_root = crate::readable_project_root_path(db, &project.repo_url).ok();

    let (cancel_tx, mut cancel_rx) = oneshot::channel::<()>();
    streams.register(params.request_id.clone(), cancel_tx);

    let event_name = format!("openui:chunk:{}", params.request_id);
    let request_id = params.request_id.clone();
    let thread_id = params.thread_id.clone();
    let user_message = params.user_message.clone();
    let own_name = match params.assistant_name.as_deref().map(str::trim) {
        Some(name) if !name.is_empty() && name != "Cody" => {
            format!("\n\nThe user has renamed you. Your name is {name:?}, not Cody.")
        }
        _ => String::new(),
    };
    let system_prompt = format!(
        "{base_prompt}{own_name}{}",
        build_project_summary(&project.name, snapshot.as_ref(), repo_root.as_deref())
    );
    let snapshot_arc = Arc::new(snapshot);
    let repo_root_arc = Arc::new(repo_root);
    let is_direct = provider != "gateway";

    tauri::async_runtime::spawn(async move {
        let client = match build_http_client(None) {
            Ok(c) => c,
            Err(e) => {
                let _ = app_handle.emit(&event_name, json!({
                    "kind": "error",
                    "errorType": "client_error",
                    "message": e,
                }));
                streams.remove(&request_id);
                let _ = app_handle.emit(&event_name, json!({ "kind": "done" }));
                return;
            }
        };
        let tools = tool_declarations();
        let mut send_tools = true;

        let mut conversation: Vec<Value> = Vec::with_capacity(history.len() + 2);
        conversation.push(json!({ "role": "system", "content": system_prompt }));
        let history = compact_history(history);
        let history_chars: usize = history.iter().map(|m| m.to_string().len()).sum();
        let history_len = history.len();
        let turn_started = std::time::Instant::now();
        trace::record(
            &app_handle,
            &request_id,
            "turn_start",
            &model_id,
            None,
            json!({
                "endpoint": redact_url_for_error(&endpoint_url),
                "systemChars": system_prompt.len(),
                "historyMessages": history_len,
                "historyChars": history_chars,
            }),
        );
        conversation.extend(history);
        conversation.push(user_message.clone());

        let mut turn_messages: Vec<Value> = vec![user_message];
        let mut completed_ok = false;

        // One extra round past the tool budget: tools are withheld so the model must answer
        // with what it has (models like qwen3.8-flash otherwise keep calling tools forever).
        'rounds: for round in 0..=MAX_TOOL_ROUNDS {
            let final_round = round == MAX_TOOL_ROUNDS;
            if final_round {
                conversation.push(json!({
                    "role": "user",
                    "content": "Tool budget used up. Answer the original question now using the tool results above. Do not call more tools.",
                }));
            }
            let mut body = json!({
                "model": model_id,
                "messages": conversation,
                "stream": true,
            });
            if is_direct {
                body["stream_options"] = json!({ "include_usage": true });
                // Qwen's hidden "thinking" adds many seconds per round and is never shown; the
                // agent loop is faster and just as accurate without it.
                if endpoint_url.contains("qwencloudapi.com") || endpoint_url.contains("dashscope") {
                    body["enable_thinking"] = json!(false);
                }
            }
            if send_tools {
                body["tools"] = tools.clone();
                // Final round: keep the declarations (the history references them) but forbid
                // calls. Qwen still emits tool calls when `tools` is simply omitted.
                if final_round {
                    body["tool_choice"] = json!("none");
                }
            }

            let mut req = client
                .post(&endpoint_url)
                .header("Content-Type", "application/json")
                .json(&body);
            if let Some(ref key) = api_key_opt {
                req = req.bearer_auth(key);
            }
            let round_started = std::time::Instant::now();
            let request_chars = body.to_string().len();
            let send_fut = req.send();

            let resp = tokio::select! {
                _ = &mut cancel_rx => {
                    eprintln!("[openui] cancelled by client before response");
                    break 'rounds;
                }
                res = send_fut => match res {
                    Ok(r) => r,
                    Err(e) => {
                        let _ = app_handle.emit(&event_name, json!({
                            "kind": "error",
                            "errorType": "network_error",
                            "message": format!("Could not reach {}: {}", redact_url_for_error(&endpoint_url), format_reqwest_error(&e)),
                        }));
                        break 'rounds;
                    }
                }
            };

            if !resp.status().is_success() {
                let status = resp.status().as_u16();
                let raw = resp.text().await.unwrap_or_default();
                // Some local Qwen/llama-server builds reject `tools` with 400; retry cleanly without tools.
                if is_direct && send_tools && status == 400 && raw.to_lowercase().contains("tool") {
                    send_tools = false;
                    continue 'rounds;
                }
                trace::record(
                    &app_handle,
                    &request_id,
                    "error",
                    &format!("HTTP {status}"),
                    Some(round_started.elapsed().as_millis() as u64),
                    json!({ "body": raw.chars().take(500).collect::<String>() }),
                );
                let (err_type, err_msg) = parse_gateway_error(&raw, status);
                let _ = app_handle.emit(
                    &event_name,
                    json!({
                        "kind": "error",
                        "errorType": err_type,
                        "message": err_msg,
                    }),
                );
                break 'rounds;
            }

            let ttfb_ms = round_started.elapsed().as_millis() as u64;
            let mut first_token_ms: Option<u64> = None;
            let mut reasoning_chars = 0usize;
            let mut usage: Option<Value> = None;
            let mut resp = resp;
            let mut raw_buf: Vec<u8> = Vec::new();
            const MAX_SSE_BUFFER_BYTES: usize = 4 * 1024 * 1024;
            let mut assistant_content = String::new();
            let mut tool_calls_map: HashMap<usize, PendingToolCall> = HashMap::new();
            let mut cancelled = false;

            loop {
                let next_chunk = tokio::select! {
                    _ = &mut cancel_rx => {
                        eprintln!("[openui] cancelled by client mid-stream");
                        cancelled = true;
                        break;
                    }
                    c = tokio::time::timeout(std::time::Duration::from_secs(60), resp.chunk()) => match c {
                        Ok(res) => res,
                        Err(_) => {
                            let _ = app_handle.emit(
                                &event_name,
                                json!({
                                    "kind": "error",
                                    "errorType": "timeout",
                                    "message": "Model stream timed out after 60s without data.",
                                }),
                            );
                            cancelled = true;
                            break;
                        }
                    },
                };

                let eof = match next_chunk {
                    Ok(Some(bytes)) => {
                        if raw_buf.len().saturating_add(bytes.len()) > MAX_SSE_BUFFER_BYTES {
                            let _ = app_handle.emit(
                                &event_name,
                                json!({
                                    "kind": "error",
                                    "errorType": "stream_error",
                                    "message": "Upstream SSE line exceeded 4 MiB safety limit.",
                                }),
                            );
                            cancelled = true;
                            break;
                        }
                        raw_buf.extend_from_slice(&bytes);
                        false
                    }
                    Ok(None) => true,
                    Err(e) => {
                        let _ = app_handle.emit(
                            &event_name,
                            json!({
                                "kind": "error",
                                "errorType": "stream_error",
                                "message": format!("Stream interrupted: {}", format_reqwest_error(&e)),
                            }),
                        );
                        cancelled = true;
                        break;
                    }
                };

                loop {
                    let line_bytes = if let Some(pos) = raw_buf.iter().position(|&b| b == b'\n') {
                        let out: Vec<u8> = raw_buf.drain(..=pos).collect();
                        out
                    } else if eof && !raw_buf.is_empty() {
                        std::mem::take(&mut raw_buf)
                    } else {
                        break;
                    };

                    let line = String::from_utf8_lossy(&line_bytes).trim().to_string();
                    if line.is_empty() || line.starts_with(':') {
                        continue;
                    }
                    let Some(data) = line.strip_prefix("data:").map(str::trim) else {
                        continue;
                    };
                    if data == "[DONE]" {
                        continue;
                    }

                    let Ok(parsed) = serde_json::from_str::<Value>(data) else {
                        continue;
                    };

                    // Surface mid-stream Gateway error frames verbatim.
                    if let Some(err) = parsed.get("error") {
                        let err_type = err
                            .get("type")
                            .and_then(|v| v.as_str())
                            .unwrap_or("gateway_error");
                        let err_msg = err
                            .get("message")
                            .and_then(|v| v.as_str())
                            .unwrap_or("Model returned an error.");
                        let _ = app_handle.emit(
                            &event_name,
                            json!({
                                "kind": "error",
                                "errorType": err_type,
                                "message": err_msg,
                            }),
                        );
                        cancelled = true;
                        break;
                    }

                    if let Some(u) = parsed.get("usage").filter(|u| !u.is_null()) {
                        usage = Some(u.clone());
                    }

                    if let Some(choice) = parsed.get("choices").and_then(|c| c.get(0)) {
                        let finish_reason = choice
                            .get("finish_reason")
                            .and_then(|v| v.as_str())
                            .unwrap_or("");
                        if let Some(delta) = choice.get("delta") {
                            if let Some(t) = delta.get("reasoning_content").and_then(|v| v.as_str()) {
                                reasoning_chars += t.len();
                            }
                            let has_payload = delta.get("content").and_then(|v| v.as_str()).map(|t| !t.is_empty()).unwrap_or(false)
                                || delta.get("reasoning_content").and_then(|v| v.as_str()).map(|t| !t.is_empty()).unwrap_or(false)
                                || delta.get("tool_calls").is_some();
                            if has_payload && first_token_ms.is_none() {
                                first_token_ms = Some(round_started.elapsed().as_millis() as u64);
                            }
                            if let Some(text) = delta.get("content").and_then(|v| v.as_str()) {
                                assistant_content.push_str(text);
                                let _ = app_handle.emit(
                                    &event_name,
                                    json!({ "kind": "chunk", "data": parsed }),
                                );
                            } else if finish_reason == "stop" {
                                let _ = app_handle.emit(
                                    &event_name,
                                    json!({ "kind": "chunk", "data": parsed }),
                                );
                            }

                            if let Some(tcs) = delta.get("tool_calls").and_then(|v| v.as_array()) {
                                for tc in tcs {
                                    let idx = tc.get("index").and_then(|v| v.as_u64()).unwrap_or(0)
                                        as usize;
                                    let entry = tool_calls_map.entry(idx).or_default();
                                    if let Some(id) = tc.get("id").and_then(|v| v.as_str()) {
                                        entry.id.push_str(id);
                                    }
                                    if let Some(f) = tc.get("function") {
                                        if let Some(name) = f.get("name").and_then(|v| v.as_str()) {
                                            entry.name.push_str(name);
                                        }
                                        if let Some(args) = f.get("arguments").and_then(|v| v.as_str())
                                        {
                                            entry.arguments.push_str(args);
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                if eof || cancelled {
                    break;
                }
            }

            trace::record(
                &app_handle,
                &request_id,
                "round",
                &format!("round {}", round + 1),
                Some(round_started.elapsed().as_millis() as u64),
                json!({
                    "requestChars": request_chars,
                    "ttfbMs": ttfb_ms,
                    "firstTokenMs": first_token_ms,
                    "contentChars": assistant_content.len(),
                    "reasoningChars": reasoning_chars,
                    "toolCalls": tool_calls_map.len(),
                    "toolsSent": send_tools,
                    "cancelled": cancelled,
                    "usage": usage,
                }),
            );
            if cancelled {
                break 'rounds;
            }

            if final_round && assistant_content.trim().is_empty() {
                let _ = app_handle.emit(
                    &event_name,
                    json!({
                        "kind": "error",
                        "message": "The model used its whole tool budget without writing an answer. Try a narrower question.",
                    }),
                );
                break 'rounds;
            }
            if tool_calls_map.is_empty() || final_round {
                let final_msg = json!({
                    "role": "assistant",
                    "content": assistant_content,
                });
                turn_messages.push(final_msg);
                completed_ok = true;
                break 'rounds;
            }

            // Execute tool calls in index order, append assistant + tool results, and continue loop.
            let mut ordered: Vec<(usize, PendingToolCall)> = tool_calls_map.into_iter().collect();
            ordered.sort_by_key(|(idx, _)| *idx);

            let tool_calls_json: Vec<Value> = ordered
                .iter()
                .map(|(_, tc)| {
                    json!({
                        "id": tc.id,
                        "type": "function",
                        "function": {
                            "name": tc.name,
                            "arguments": tc.arguments,
                        }
                    })
                })
                .collect();

            let assistant_tc_msg = json!({
                "role": "assistant",
                "content": if assistant_content.is_empty() { Value::Null } else { Value::String(assistant_content) },
                "tool_calls": tool_calls_json,
            });
            conversation.push(assistant_tc_msg.clone());
            turn_messages.push(assistant_tc_msg);

            // Emit tool_start for all calls in this round and run them concurrently on Tokio's blocking pool.
            let mut spawned = Vec::with_capacity(ordered.len());
            for (_, tc) in ordered {
                let _ = app_handle.emit(
                    &event_name,
                    json!({
                        "kind": "tool_start",
                        "id": tc.id,
                        "name": tc.name,
                        "arguments": tc.arguments,
                    }),
                );
                let tool_started = std::time::Instant::now();
                let name = tc.name.clone();
                let args = tc.arguments.clone();
                let snap_ref = Arc::clone(&snapshot_arc);
                let root_ref = Arc::clone(&repo_root_arc);
                let handle = tokio::task::spawn_blocking(move || {
                    run_tool(&name, &args, snap_ref.as_ref().as_ref(), root_ref.as_ref().as_deref())
                });
                spawned.push((tc, tool_started, handle));
            }

            for (tc, tool_started, handle) in spawned {
                let output = match handle.await {
                    Ok(out) => out,
                    Err(e) => json!({ "error": format!("Tool execution panicked: {e}") }).to_string(),
                };
                let failed = serde_json::from_str::<Value>(&output)
                    .map(|v| v.get("error").is_some())
                    .unwrap_or(false);
                trace::record(
                    &app_handle,
                    &request_id,
                    "tool",
                    &tc.name,
                    Some(tool_started.elapsed().as_millis() as u64),
                    json!({ "args": tc.arguments, "outputBytes": output.len(), "error": failed }),
                );
                // The timeline only needs a readable preview; the model still gets the full output.
                let preview: String = output.chars().take(4000).collect();
                let _ = app_handle.emit(
                    &event_name,
                    json!({
                        "kind": "tool_result",
                        "id": tc.id,
                        "name": tc.name,
                        "content": preview,
                    }),
                );
                let tool_msg = json!({
                    "role": "tool",
                    "tool_call_id": tc.id,
                    "content": output,
                });
                conversation.push(tool_msg.clone());
                turn_messages.push(tool_msg);
            }
        }

        if completed_ok {
            if let Ok(write_db) = Database::new() {
                let _ = write_db.append_openui_messages(&thread_id, &turn_messages);
            }
        }

        trace::record(
            &app_handle,
            &request_id,
            "turn_end",
            if completed_ok { "ok" } else { "failed" },
            Some(turn_started.elapsed().as_millis() as u64),
            json!({ "completedOk": completed_ok }),
        );
        streams.remove(&request_id);
        let _ = app_handle.emit(&event_name, json!({ "kind": "done" }));
    });

    Ok(())
}

/// Extract Gateway `error.type` and exact `error.message` verbatim (never
/// overriding billing/rate refusal messages with generic HTTP status text).
fn parse_gateway_error(body: &str, status: u16) -> (String, String) {
    if let Ok(val) = serde_json::from_str::<Value>(body) {
        if let Some(err) = val.get("error") {
            let err_type = err
                .get("type")
                .and_then(|v| v.as_str())
                .unwrap_or("gateway_error")
                .to_string();
            if let Some(msg) = err.get("message").and_then(|v| v.as_str()) {
                return (err_type, msg.to_string());
            }
        }
    }
    let fallback = if body.trim().is_empty() {
        format!("OpenUI Gateway returned HTTP {status}.")
    } else {
        body.trim().chars().take(400).collect()
    };
    ("gateway_error".to_string(), fallback)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn make_temp_repo() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("codecity_openui_test_{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(dir.join("src")).unwrap();
        fs::write(dir.join("readme.md"), "# Test Repo\nLine 2\nLine 3\n").unwrap();
        fs::write(
            dir.join("src/engine.py"),
            "class TraceEngine:\n    def evaluate_span(self, span_id: str) -> bool:\n        return bool(span_id)\n",
        )
        .unwrap();
        fs::write(dir.join(".env"), "SECRET_KEY=supersecret\n").unwrap();
        dunce::canonicalize(&dir).unwrap()
    }

    fn make_test_snapshot() -> CitySnapshot {
        let parsed = codecity_core::parser::parse_file_batch(&[(
            "src/engine.py".to_string(),
            "class TraceEngine:\n    def evaluate_span(self, span_id: str) -> bool:\n        return bool(span_id)\n"
                .to_string(),
        )]);
        codecity_core::layout::create_snapshot(parsed, Vec::new())
    }

    #[test]
    fn resolves_case_insensitive_and_blocks_secrets() {
        let root = make_temp_repo();
        let snap = make_test_snapshot();

        // ./README.md resolves to readme.md case-insensitively
        let res = resolve_repo_file(&root, "./README.md", Some(&snap)).unwrap();
        assert_eq!(res.0, "readme.md");

        // .env is strictly blocked
        assert!(resolve_repo_file(&root, ".env", Some(&snap)).is_err());

        // Missing file provides didYouMean hints
        let err = resolve_repo_file(&root, "engine.py", Some(&snap)).unwrap_err();
        let hints = err["didYouMean"].as_array().unwrap();
        assert!(hints.iter().any(|v| v.as_str() == Some("src/engine.py")));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn list_files_read_files_find_symbol_and_district_work() {
        let root = make_temp_repo();
        let snap = make_test_snapshot();

        // list_files at root merges disk files (readme.md) with snapshot folders (src), excluding .env
        let listed: Value = serde_json::from_str(&run_tool("list_files", "{}", Some(&snap), Some(&root))).unwrap();
        let file_names: Vec<&str> = listed["files"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|v| v["name"].as_str())
            .collect();
        assert!(file_names.contains(&"readme.md"));
        assert!(!file_names.contains(&".env"));

        // read_files batches readme.md + src/engine.py
        let batch_args = json!({
            "paths": [
                { "path": "README.md", "end_line": 2 },
                { "path": "src/engine.py", "start_line": 1, "end_line": 3 }
            ]
        })
        .to_string();
        let batch: Value = serde_json::from_str(&run_tool("read_files", &batch_args, Some(&snap), Some(&root))).unwrap();
        let files = batch["files"].as_array().unwrap();
        assert_eq!(files.len(), 2);
        assert!(files[0]["content"].as_str().unwrap().contains("# Test Repo"));
        assert!(files[1]["content"].as_str().unwrap().contains("evaluate_span"));

        // find_symbol locates evaluate_span
        let sym: Value = serde_json::from_str(&run_tool(
            "find_symbol",
            r#"{"query":"evaluate_span"}"#,
            Some(&snap),
            Some(&root),
        ))
        .unwrap();
        assert_eq!(sym["matches"][0]["path"], "src/engine.py");
        assert_eq!(sym["matches"][0]["symbol"], "evaluate_span");

        // get_district inspects src district
        let dist: Value = serde_json::from_str(&run_tool(
            "get_district",
            r#"{"name":"src"}"#,
            Some(&snap),
            Some(&root),
        ))
        .unwrap();
        assert_eq!(dist["totalFiles"], 1);

        let _ = fs::remove_dir_all(&root);
    }
}
