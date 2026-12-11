use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, Manager, State};

use codecity_core::{
    create_snapshot, parse_files, recompute_snapshot, AnalysisParser, CitySnapshot, LayoutMode,
};

pub mod analysis;
mod agents;
mod files;
mod inspect_ml;
mod openui;
mod openui_trace;
mod search;

pub struct AppState {
    db: analysis::Database,
    app_handle: AppHandle,
    openui_streams: openui::ActiveStreams,
    agent_tracker: agents::watcher::AgentTracker,
    ingest_server: agents::ingest::IngestServer,
}

#[derive(Debug, Deserialize)]
struct JsonRpcRequest {
    jsonrpc: String,
    method: String,
    #[serde(default)]
    params: Value,
    #[serde(default)]
    id: Value,
}

#[derive(Debug, Serialize)]
struct JsonRpcError {
    code: i64,
    message: String,
}

#[derive(Debug, Serialize)]
struct JsonRpcResponse {
    jsonrpc: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<JsonRpcError>,
    id: Value,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AnalyzeParams {
    input: String,
    #[serde(default)]
    visibility: Option<String>,
    #[serde(default)]
    github_token: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct IdParams {
    id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProjectIdParams {
    project_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateProjectPathParams {
    project_id: String,
    repo_url: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProjectStatusResult {
    exists: bool,
    is_local: bool,
    resolved_path: Option<String>,
    stale: bool,
    reason: Option<String>,
    changed_files: usize,
    dirty_count: usize,
    head_commit: Option<String>,
    branch: Option<String>,
    analyzed_at: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RefreshAnalysisParams {
    project_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecomputeSnapshotParams {
    snapshot: CitySnapshot,
    hidden_paths: Vec<String>,
    hidden_extensions: Vec<String>,
    layout_mode: LayoutMode,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SourceFileParams {
    repo_url: String,
    file_path: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FileWriteParams {
    repo_url: String,
    file_path: String,
    #[serde(default)]
    content: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FileRenameParams {
    repo_url: String,
    from_path: String,
    to_path: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpenedFileParams {
    path: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TrashLocalParams {
    paths: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListDirParams {
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    repo_url: Option<String>,
    dir_path: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StatFileParams {
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    repo_url: Option<String>,
    #[serde(default)]
    file_path: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceSearchParams {
    #[serde(default)]
    repo_url: Option<String>,
    #[serde(default)]
    root_path: Option<String>,
    query: String,
    #[serde(default)]
    mode: search::SearchMode,
    #[serde(default)]
    max_files: Option<usize>,
    #[serde(default)]
    max_content: Option<usize>,
    #[serde(default)]
    case_sensitive: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RepoUrlParams {
    repo_url: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CommitsParams {
    repo_url: String,
    page: usize,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CommitFilesParams {
    repo_url: String,
    sha: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RepoListParams {
    #[serde(default = "default_repo_visibility")]
    visibility: String,
    #[serde(default = "default_page")]
    page: usize,
}

fn default_repo_visibility() -> String {
    "all".to_string()
}

fn default_page() -> usize {
    1
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeviceCodeParams {
    device_code: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AnalyzeCodeParams {
    files: Vec<(String, String)>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SecurityScanParams {
    // The scan root is derived from the stored project; any `projectRoot`
    // the client still sends is ignored.
    project_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ScanIdParams {
    scan_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ParseFileParams {
    path: String,
    content: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpenUiKeyParams {
    api_key: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpenUiConfigParams {
    provider: String,
    #[serde(default)]
    base_url: Option<String>,
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    api_key: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpenUiDiscoverParams {
    base_url: String,
    #[serde(default)]
    api_key: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpenUiCreateThreadParams {
    project_id: String,
    #[serde(default)]
    title: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpenUiUpdateThreadParams {
    thread_id: String,
    title: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpenUiThreadIdParams {
    thread_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpenUiCancelParams {
    request_id: String,
}

#[tauri::command]
async fn rpc(state: State<'_, AppState>, request: Value) -> Result<JsonRpcResponse, String> {
    let id = request.get("id").cloned().unwrap_or(Value::Null);
    let parsed = match serde_json::from_value::<JsonRpcRequest>(request) {
        Ok(request) => request,
        Err(error) => return Ok(rpc_error(id, -32700, format!("Parse error: {error}"))),
    };

    if parsed.jsonrpc != "2.0" {
        return Ok(rpc_error(
            parsed.id,
            -32600,
            "Invalid JSON-RPC version".to_string(),
        ));
    }

    let response = match dispatch_rpc(&state, &state.app_handle.clone(), &parsed.method, parsed.params).await {
        Ok(result) => rpc_result(parsed.id, result),
        Err(error) => rpc_error(parsed.id, error.code, error.message),
    };

    Ok(response)
}

async fn dispatch_rpc(
    state: &State<'_, AppState>,
    app_handle: &AppHandle,
    method: &str,
    params: Value,
) -> Result<Value, JsonRpcError> {
    match method {
        "analysis.analyze" => {
            let params: AnalyzeParams = parse_params(params)?;
            let token = params
                .github_token
                .or_else(|| state.db.github_token());
            to_value(
                analysis::analyze(
                    &state.db,
                    &params.input,
                    params.visibility.as_deref(),
                    token.as_deref(),
                )
                .await,
            )
        }
        "analysis.enqueue" => {
            let params: AnalyzeParams = parse_params(params)?;
            let token = params
                .github_token
                .or_else(|| state.db.github_token());
            to_value(analysis::enqueue_analyze(
                &state.db,
                &params.input,
                params.visibility.as_deref(),
                token,
            ))
        }
        "analysis.refresh" => {
            let params: RefreshAnalysisParams = parse_params(params)?;
            let token = state.db.github_token();
            to_value(analysis::enqueue_refresh(
                &state.db,
                &params.project_id,
                token,
            ))
        }
        "analysis.analyzeCode" => {
            let params: AnalyzeCodeParams = parse_params(params)?;
            let result = tokio::task::spawn_blocking(move || {
                let parsed = parse_files(&params.files, None);
                analysis::AnalyzeResult {
                    success: true,
                    project_id: None,
                    snapshot: Some(create_snapshot(parsed, vec![])),
                    error: None,
                }
            })
            .await
            .map_err(|error| internal_error(error.to_string()))?;
            to_value(result)
        }
        "analysis.parseFile" => {
            let params: ParseFileParams = parse_params(params)?;
            let parsed = tokio::task::spawn_blocking(move || {
                let mut parser = AnalysisParser::new();
                parser.parse_file(&params.path, &params.content)
            })
            .await
            .map_err(|error| internal_error(error.to_string()))?;
            to_value(parsed)
        }
        "analysis.recomputeSnapshot" => {
            let params: RecomputeSnapshotParams = parse_params(params)?;
            let recomputed = tokio::task::spawn_blocking(move || {
                recompute_snapshot(
                    params.snapshot,
                    params.hidden_paths,
                    params.hidden_extensions,
                    params.layout_mode,
                )
            })
            .await
            .map_err(|error| internal_error(error.to_string()))?;
            to_value(recomputed)
        }
        "analysis.getSourceFile" => {
            let params: SourceFileParams = parse_params(params)?;
            let content =
                get_source_file_impl(&state.db, &params.repo_url, &params.file_path).await?;
            Ok(json!(content))
        }
        "files.write" => {
            let params: FileWriteParams = parse_params(params)?;
            let content = params
                .content
                .ok_or_else(|| invalid_params("Missing file content".to_string()))?;
            let root = files::local_project_root(&state.db, &params.repo_url).map_err(invalid_params)?;
            files::write(&root, &params.file_path, &content).map_err(invalid_params)?;
            Ok(Value::Null)
        }
        "files.create" => {
            let params: FileWriteParams = parse_params(params)?;
            let root = files::local_project_root(&state.db, &params.repo_url).map_err(invalid_params)?;
            files::create(&root, &params.file_path, params.content.as_deref().unwrap_or(""))
                .map_err(invalid_params)?;
            Ok(Value::Null)
        }
        "files.delete" => {
            let params: SourceFileParams = parse_params(params)?;
            let root = files::local_project_root(&state.db, &params.repo_url).map_err(invalid_params)?;
            files::delete(&root, &params.file_path).map_err(invalid_params)?;
            Ok(Value::Null)
        }
        "files.trashLocal" => {
            let params: TrashLocalParams = parse_params(params)?;
            let paths = params.paths;
            let trashed = tokio::task::spawn_blocking(move || files::trash_local_paths(&paths))
                .await
                .map_err(|error| internal_error(error.to_string()))?
                .map_err(invalid_params)?;
            to_value(trashed)
        }
        "files.rename" => {
            let params: FileRenameParams = parse_params(params)?;
            let root = files::local_project_root(&state.db, &params.repo_url).map_err(invalid_params)?;
            files::rename(&root, &params.from_path, &params.to_path).map_err(invalid_params)?;
            Ok(Value::Null)
        }
        "files.renameLocal" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct RenameLocalParams {
                path: String,
                new_name: String,
            }
            let params: RenameLocalParams = parse_params(params)?;
            let renamed = tokio::task::spawn_blocking(move || {
                files::rename_local_path(&params.path, &params.new_name)
            })
            .await
            .map_err(|error| internal_error(error.to_string()))?
            .map_err(invalid_params)?;
            to_value(renamed)
        }
        "files.writeLocal" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct WriteLocalParams {
                path: String,
                content: String,
            }
            let params: WriteLocalParams = parse_params(params)?;
            tokio::task::spawn_blocking(move || files::write_local_file(&params.path, &params.content))
                .await
                .map_err(|error| internal_error(error.to_string()))?
                .map_err(invalid_params)?;
            Ok(Value::Null)
        }
        "agents.activity" => {
            let params: RepoUrlParams = parse_params(params)?;
            let root = files::local_project_root(&state.db, &params.repo_url).map_err(invalid_params)?;
            let project_id = state
                .db
                .project_id_for_repo_url(&params.repo_url)
                .ok()
                .flatten();
            let db = state.db.clone();
            // Reads transcripts and runs git: keep it off the async runtime's threads
            let activity = tokio::task::spawn_blocking(move || {
                agents::activity(&db, project_id.as_deref(), &root)
            })
            .await
            .map_err(|error| internal_error(error.to_string()))?;
            to_value(activity)
        }
        "agents.sessions.history" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct AgentHistoryParams {
                repo_url: String,
                #[serde(default)]
                limit: Option<usize>,
            }
            let params: AgentHistoryParams = parse_params(params)?;
            let _root =
                files::local_project_root(&state.db, &params.repo_url).map_err(invalid_params)?;
            let project_id = state
                .db
                .project_id_for_repo_url(&params.repo_url)
                .map_err(internal_error)?;
            let db = state.db.clone();
            let limit = params.limit;
            let sessions = tokio::task::spawn_blocking(move || match project_id {
                Some(pid) => agents::sessions_history(&db, &pid, limit),
                None => Ok(Vec::new()),
            })
            .await
            .map_err(|error| internal_error(error.to_string()))?
            .map_err(internal_error)?;
            to_value(sessions)
        }
        "agents.discover" => {
            #[derive(Deserialize, Default)]
            #[serde(rename_all = "camelCase")]
            struct DiscoverParams {
                #[serde(default)]
                repo_url: Option<String>,
            }
            let params: DiscoverParams = if params.is_null() {
                DiscoverParams::default()
            } else {
                parse_params(params)?
            };
            let root = params
                .repo_url
                .as_deref()
                .and_then(|url| files::local_project_root(&state.db, url).ok());
            let db = state.db.clone();
            let discovered = tokio::task::spawn_blocking(move || {
                agents::discover_pc_agents(&db, root.as_deref())
            })
            .await
            .map_err(|error| internal_error(error.to_string()))?;
            to_value(discovered)
        }
        "agents.profiles.list" => {
            let db = state.db.clone();
            let profiles = tokio::task::spawn_blocking(move || agents::list_profiles(&db))
                .await
                .map_err(|error| internal_error(error.to_string()))?;
            to_value(profiles)
        }
        "agents.profiles.upsert" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct UpsertProfileParams {
                profile: agents::types::AgentProfile,
            }
            let params: UpsertProfileParams = parse_params(params)?;
            let db = state.db.clone();
            let saved = tokio::task::spawn_blocking(move || {
                agents::upsert_profile(&db, params.profile)
            })
            .await
            .map_err(|error| internal_error(error.to_string()))?
            .map_err(invalid_params)?;
            state.agent_tracker.refresh_watches(&state.db);
            to_value(saved)
        }
        "agents.profiles.delete" => {
            let params: IdParams = parse_params(params)?;
            let db = state.db.clone();
            tokio::task::spawn_blocking(move || agents::delete_profile(&db, &params.id))
                .await
                .map_err(|error| internal_error(error.to_string()))?
                .map_err(invalid_params)?;
            state.agent_tracker.refresh_watches(&state.db);
            Ok(Value::Null)
        }
        "agents.profiles.test" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct TestProfileParams {
                profile: agents::types::AgentProfile,
                #[serde(default)]
                sample_path: String,
                repo_url: String,
            }
            let params: TestProfileParams = parse_params(params)?;
            let root =
                files::local_project_root(&state.db, &params.repo_url).map_err(invalid_params)?;
            let sample = PathBuf::from(&params.sample_path);
            let result = tokio::task::spawn_blocking(move || {
                agents::test_profile(&params.profile, &sample, &root)
            })
            .await
            .map_err(|error| internal_error(error.to_string()))?;
            to_value(result)
        }
        "agents.ingest" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct IngestRpcParams {
                #[serde(default)]
                repo_url: Option<String>,
                agent_id: String,
                session_id: String,
                #[serde(default)]
                parent_session_id: Option<String>,
                #[serde(default)]
                cwd: Option<String>,
                event: agents::types::AgentEvent,
            }
            let params: IngestRpcParams = parse_params(params)?;
            let explicit = if let Some(ref url) = params.repo_url {
                let root = files::local_project_root(&state.db, url).map_err(invalid_params)?;
                let pid = state
                    .db
                    .project_id_for_repo_url(url)
                    .map_err(internal_error)?
                    .ok_or_else(|| invalid_params("Project not found for repoUrl".to_string()))?;
                Some((pid, root))
            } else {
                None
            };
            let db = state.db.clone();
            let handle = app_handle.clone();
            tokio::task::spawn_blocking(move || {
                let explicit_ref = explicit
                    .as_ref()
                    .map(|(pid, root)| (pid.as_str(), root.as_path()));
                agents::ingest::ingest_rpc_event(
                    &db,
                    Some(&handle),
                    explicit_ref,
                    &params.agent_id,
                    &params.session_id,
                    params.parent_session_id.as_deref(),
                    params.cwd.as_deref(),
                    &params.event,
                )
            })
            .await
            .map_err(|error| internal_error(error.to_string()))?
            .map_err(invalid_params)?;
            Ok(Value::Null)
        }
        "agents.hooks.snippet" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct HookSnippetParams {
                agent_id: String,
                #[serde(default)]
                port: Option<u16>,
            }
            let params: HookSnippetParams = parse_params(params)?;
            let status = state.ingest_server.status();
            let port = params.port.unwrap_or(status.port);
            to_value(agents::hook_snippet(&params.agent_id, port, &status.token))
        }
        "agents.ingestServer.status" => to_value(state.ingest_server.status()),
        "agents.ingestServer.configure" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct ConfigureIngestParams {
                enabled: bool,
                #[serde(default)]
                port: Option<u16>,
            }
            let params: ConfigureIngestParams = parse_params(params)?;
            let status = state
                .ingest_server
                .configure(params.enabled, params.port)
                .await
                .map_err(internal_error)?;
            to_value(status)
        }
        // Single files opened from the OS (see `files::OpenedFiles`)
        "files.takeOpened" => to_value(app_handle.state::<files::OpenedFiles>().take_pending()),
        "files.readOpened" => {
            let params: OpenedFileParams = parse_params(params)?;
            let opened = app_handle.state::<files::OpenedFiles>();
            to_value(opened.read(&params.path).map_err(invalid_params)?)
        }
        "files.openedTree" => {
            let params: OpenedFileParams = parse_params(params)?;
            let opened = app_handle.state::<files::OpenedFiles>();
            to_value(opened.tree(&params.path).map_err(invalid_params)?)
        }
        "files.listDir" => {
            let params: ListDirParams = parse_params(params)?;
            let root = if let Some(repo_url) = params.repo_url.as_deref() {
                readable_project_root(&state.db, repo_url)?
            } else if let Some(path) = params.path.as_deref() {
                let opened = app_handle.state::<files::OpenedFiles>();
                let canonical = Path::new(path)
                    .canonicalize()
                    .map_err(|e| invalid_params(format!("Failed to resolve {path}: {e}")))?;
                if !opened.is_allowed(&canonical) {
                    return Err(invalid_params(format!("Path not opened with CodeCity: {path}")));
                }
                opened
                    .root_for(&canonical)
                    .ok_or_else(|| invalid_params(format!("Cannot determine root for {path}")))?
            } else {
                return Err(invalid_params("Either repoUrl or path is required".into()));
            };
            let dir_path = params.dir_path;
            let entries = tokio::task::spawn_blocking(move || files::list_dir_entries(&root, &dir_path))
                .await
                .map_err(|error| internal_error(error.to_string()))?
                .map_err(invalid_params)?;
            to_value(entries)
        }
        "files.search" => {
            let params: WorkspaceSearchParams = parse_params(params)?;
            let root = if let Some(repo_url) = params.repo_url.as_deref() {
                readable_project_root(&state.db, repo_url)?
            } else if let Some(root_path) = params.root_path.as_deref() {
                let expanded = PathBuf::from(expand_local_path(root_path));
                let canonical = expanded
                    .canonicalize()
                    .map_err(|e| invalid_params(format!("Failed to resolve {root_path}: {e}")))?;
                if !canonical.is_dir() {
                    return Err(invalid_params(format!("Not a directory: {root_path}")));
                }
                canonical
            } else {
                return Err(invalid_params("Either repoUrl or rootPath is required".into()));
            };
            let query = params.query;
            let mode = params.mode;
            let max_files = params.max_files.unwrap_or(35);
            let max_content = params.max_content.unwrap_or(50);
            let case_sensitive = params.case_sensitive;
            let result = tokio::task::spawn_blocking(move || {
                search::search_workspace(
                    &root,
                    &query,
                    mode,
                    max_files,
                    max_content,
                    case_sensitive,
                )
            })
            .await
            .map_err(|error| internal_error(error.to_string()))?;
            to_value(result)
        }
        "files.stat" => {
            let params: StatFileParams = parse_params(params)?;
            let canonical = if let (Some(repo_url), Some(file_path)) =
                (params.repo_url.as_deref(), params.file_path.as_deref())
            {
                let root = readable_project_root(&state.db, repo_url)?;
                files::resolve_readable_in_root(&root, file_path).map_err(invalid_params)?
            } else if let Some(path) = params.path.as_deref() {
                let opened = app_handle.state::<files::OpenedFiles>();
                let canonical = Path::new(path)
                    .canonicalize()
                    .map_err(|e| invalid_params(format!("Failed to resolve {path}: {e}")))?;
                if !opened.is_allowed(&canonical) {
                    return Err(invalid_params(format!("Path not opened with CodeCity: {path}")));
                }
                canonical
            } else {
                return Err(invalid_params("Provide path or (repoUrl, filePath)".into()));
            };
            to_value(files::stat_file(&canonical).map_err(internal_error)?)
        }
        "files.openDialog" => {
            use tauri_plugin_dialog::DialogExt;
            let handle = app_handle.clone();
            // The dialog blocks until the user picks; keep it off the async workers
            let picked = tokio::task::spawn_blocking(move || handle.dialog().file().blocking_pick_file())
                .await
                .map_err(|error| internal_error(error.to_string()))?;
            match picked.and_then(|file| file.into_path().ok()) {
                Some(path) => {
                    open_files(app_handle, [path]);
                    Ok(json!(true))
                }
                None => Ok(json!(false)),
            }
        }
        "files.pickFolderDialog" => {
            use tauri_plugin_dialog::DialogExt;
            let handle = app_handle.clone();
            let picked = tokio::task::spawn_blocking(move || handle.dialog().file().blocking_pick_folder())
                .await
                .map_err(|error| internal_error(error.to_string()))?;
            let path = picked
                .and_then(|file| file.into_path().ok())
                .map(|p| p.to_string_lossy().to_string());
            to_value(path)
        }
        "files.markdownDefaultStatus" => {
            let bundle_id = app_handle.config().identifier.as_str();
            to_value(files::markdown_default_status(bundle_id))
        }
        "files.setDefaultMarkdownApp" => {
            let bundle_id = app_handle.config().identifier.as_str();
            files::set_default_markdown_app(bundle_id).map_err(internal_error)?;
            Ok(json!(true))
        }
        "files.capabilities" => {
            let params: RepoUrlParams = parse_params(params)?;
            Ok(match files::local_project_root(&state.db, &params.repo_url) {
                Ok(_) => json!({ "editable": true, "reason": null }),
                Err(reason) => json!({ "editable": false, "reason": reason }),
            })
        }
        "files.findProjectIcon" => {
            let params: RepoUrlParams = parse_params(params)?;
            let icon = readable_project_root(&state.db, &params.repo_url)
                .ok()
                .and_then(|root| files::find_project_icon(&root));
            to_value(icon)
        }
        "files.browseDir" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct BrowseParams {
                path: Option<String>,
            }
            let params: BrowseParams = parse_params(params)?;
            let listing = tokio::task::spawn_blocking(move || files::browse_local_dir(params.path.as_deref()))
                .await
                .map_err(|error| internal_error(error.to_string()))?
                .map_err(invalid_params)?;
            to_value(listing)
        }
        "files.estimateFolder" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct EstimateParams {
                path: String,
            }
            let params: EstimateParams = parse_params(params)?;
            let estimate = tokio::task::spawn_blocking(move || files::estimate_folder_size(&params.path))
                .await
                .map_err(|error| internal_error(error.to_string()))?
                .map_err(invalid_params)?;
            to_value(estimate)
        }
        "files.openLocalFile" => {
            let params: OpenedFileParams = parse_params(params)?;
            let home = dirs::home_dir()
                .and_then(|h| h.canonicalize().ok())
                .ok_or_else(|| internal_error("Could not resolve home directory".into()))?;
            let canonical = Path::new(&params.path)
                .canonicalize()
                .map_err(|e| invalid_params(format!("Could not open {}: {e}", params.path)))?;
            if !canonical.starts_with(&home) || !canonical.is_file() {
                return Err(invalid_params("File must be a regular file inside your home folder".into()));
            }
            let opened = app_handle.state::<files::OpenedFiles>();
            opened.add(&canonical);
            to_value(canonical.to_string_lossy().to_string())
        }
        "files.inspectSqlite" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct InspectSqliteParams {
                repo_url: Option<String>,
                file_path: Option<String>,
                path: Option<String>,
                table: Option<String>,
                limit: Option<usize>,
                offset: Option<usize>,
            }
            let params: InspectSqliteParams = parse_params(params)?;
            let canonical = if let (Some(repo_url), Some(file_path)) =
                (params.repo_url.as_deref(), params.file_path.as_deref())
            {
                let root = readable_project_root(&state.db, repo_url)?;
                files::resolve_readable_in_root(&root, file_path).map_err(invalid_params)?
            } else if let Some(path) = params.path.as_deref() {
                let opened = app_handle.state::<files::OpenedFiles>();
                let canonical = Path::new(path)
                    .canonicalize()
                    .map_err(|e| invalid_params(format!("Failed to resolve {path}: {e}")))?;
                if !opened.is_allowed(&canonical) {
                    return Err(invalid_params(format!("Path not opened with CodeCity: {path}")));
                }
                canonical
            } else {
                return Err(invalid_params("Provide path or (repoUrl, filePath)".into()));
            };
            let table = params.table;
            let limit = params.limit.unwrap_or(100);
            let offset = params.offset.unwrap_or(0);
            let res = tokio::task::spawn_blocking(move || {
                files::inspect_sqlite(&canonical, table.as_deref(), limit, offset)
            })
            .await
            .map_err(|e| internal_error(e.to_string()))?
            .map_err(invalid_params)?;
            to_value(res)
        }
        "files.inspectArchive" => {
            let params: StatFileParams = parse_params(params)?;
            let canonical = resolve_inspect_target(&state.db, &app_handle, &params)?;
            let res = tokio::task::spawn_blocking(move || files::inspect_archive(&canonical))
                .await
                .map_err(|e| internal_error(e.to_string()))?
                .map_err(invalid_params)?;
            to_value(res)
        }
        "files.readArchiveEntry" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct ReadArchiveEntryParams {
                repo_url: Option<String>,
                file_path: Option<String>,
                path: Option<String>,
                entry_name: String,
            }
            let params: ReadArchiveEntryParams = parse_params(params)?;
            let target = StatFileParams {
                repo_url: params.repo_url,
                file_path: params.file_path,
                path: params.path,
            };
            let canonical = resolve_inspect_target(&state.db, &app_handle, &target)?;
            let entry_name = params.entry_name;
            let res = tokio::task::spawn_blocking(move || {
                files::read_archive_entry(&canonical, &entry_name)
            })
            .await
            .map_err(|e| internal_error(e.to_string()))?
            .map_err(invalid_params)?;
            to_value(res)
        }
        "files.inspectDocument" => {
            let params: StatFileParams = parse_params(params)?;
            let canonical = resolve_inspect_target(&state.db, &app_handle, &params)?;
            let res = tokio::task::spawn_blocking(move || files::inspect_document(&canonical))
                .await
                .map_err(|e| internal_error(e.to_string()))?
                .map_err(invalid_params)?;
            to_value(res)
        }
        "files.inspectEpub" => {
            let params: StatFileParams = parse_params(params)?;
            let canonical = resolve_inspect_target(&state.db, &app_handle, &params)?;
            let res = tokio::task::spawn_blocking(move || files::inspect_epub(&canonical))
                .await
                .map_err(|e| internal_error(e.to_string()))?
                .map_err(invalid_params)?;
            to_value(res)
        }
        "files.readEpubChapter" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct ReadEpubChapterParams {
                repo_url: Option<String>,
                file_path: Option<String>,
                path: Option<String>,
                chapter_href: String,
            }
            let params: ReadEpubChapterParams = parse_params(params)?;
            let target = StatFileParams {
                repo_url: params.repo_url,
                file_path: params.file_path,
                path: params.path,
            };
            let canonical = resolve_inspect_target(&state.db, &app_handle, &target)?;
            let chapter_href = params.chapter_href;
            let res = tokio::task::spawn_blocking(move || {
                files::read_epub_chapter(&canonical, &chapter_href)
            })
            .await
            .map_err(|e| internal_error(e.to_string()))?
            .map_err(invalid_params)?;
            to_value(res)
        }
        "files.inspectTensor" => {
            let params: StatFileParams = parse_params(params)?;
            let canonical = resolve_inspect_target(&state.db, &app_handle, &params)?;
            let res = tokio::task::spawn_blocking(move || inspect_ml::inspect_tensor_file(&canonical))
                .await
                .map_err(|e| internal_error(e.to_string()))?
                .map_err(invalid_params)?;
            to_value(res)
        }
        "files.inspectHex" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct InspectHexParams {
                repo_url: Option<String>,
                file_path: Option<String>,
                path: Option<String>,
                offset: Option<u64>,
                length: Option<usize>,
            }
            let params: InspectHexParams = parse_params(params)?;
            let target = StatFileParams {
                repo_url: params.repo_url,
                file_path: params.file_path,
                path: params.path,
            };
            let canonical = resolve_inspect_target(&state.db, &app_handle, &target)?;
            let offset = params.offset.unwrap_or(0);
            let length = params.length.unwrap_or(4096);
            let res = tokio::task::spawn_blocking(move || {
                inspect_ml::inspect_hex_file(&canonical, offset, length)
            })
            .await
            .map_err(|e| internal_error(e.to_string()))?
            .map_err(invalid_params)?;
            to_value(res)
        }
        "files.readBinaryBase64" => {
            let params: StatFileParams = parse_params(params)?;
            let canonical = resolve_inspect_target(&state.db, &app_handle, &params)?;
            let b64 = tokio::task::spawn_blocking(move || files::read_binary_base64(&canonical))
                .await
                .map_err(|e| internal_error(e.to_string()))?
                .map_err(invalid_params)?;
            to_value(b64)
        }
        "projects.get" => {
            let params: IdParams = parse_params(params)?;
            to_value(state.db.get_project(&params.id).ok().flatten())
        }
        "projects.list" => to_value(state.db.get_projects_by_user("local").unwrap_or_default()),
        "projects.listPublic" => to_value(state.db.get_all_public_projects().unwrap_or_default()),
        "projects.delete" => {
            let params: IdParams = parse_params(params)?;
            state
                .db
                .delete_project(&params.id)
                .map_err(internal_error)?;
            Ok(Value::Null)
        }
        "projects.cancel" => {
            let params: IdParams = parse_params(params)?;
            analysis::cancel_analysis(&state.db, &params.id).map_err(internal_error)?;
            Ok(Value::Null)
        }
        "projects.getSnapshot" => {
            let params: ProjectIdParams = parse_params(params)?;
            // Don't swallow errors — schema mismatches and serde failures here
            // surface as silent "Snapshot not found" on the frontend, which is
            // brutal to debug. Log + propagate so the failure is visible.
            let db = state.db.clone();
            let project_id = params.project_id;
            let res = tokio::task::spawn_blocking(move || db.get_snapshot(&project_id))
                .await
                .map_err(|error| internal_error(error.to_string()))?;
            match res {
                Ok(snap) => to_value(snap),
                Err(e) => {
                    log::error!("get_snapshot failed: {}", e);
                    Err(internal_error(format!("snapshot load failed: {}", e)))
                }
            }
        }
        "projects.getParsedFiles" => {
            let params: ProjectIdParams = parse_params(params)?;
            let db = state.db.clone();
            let project_id = params.project_id;
            let parsed = tokio::task::spawn_blocking(move || db.get_parsed_files(&project_id).ok().flatten())
                .await
                .map_err(|error| internal_error(error.to_string()))?;
            to_value(parsed)
        }
        "projects.checkStatus" => {
            let params: ProjectIdParams = parse_params(params)?;
            let project = state
                .db
                .get_project(&params.project_id)
                .map_err(internal_error)?
                .ok_or_else(|| invalid_params(format!("Project not found: {}", params.project_id)))?;
            let status = tokio::task::spawn_blocking(move || check_project_status_impl(&project))
                .await
                .map_err(|error| internal_error(error.to_string()))?;
            to_value(status)
        }
        "projects.updatePath" => {
            let params: UpdateProjectPathParams = parse_params(params)?;
            let trimmed = params.repo_url.trim();
            if trimmed.is_empty() {
                return Err(invalid_params("Repository path cannot be empty".into()));
            }
            let is_remote = trimmed.starts_with("http://")
                || trimmed.starts_with("https://")
                || trimmed.starts_with("git@");
            let normalized = if is_remote {
                trimmed.to_string()
            } else {
                let expanded = PathBuf::from(expand_local_path(trimmed));
                if !expanded.is_dir() {
                    return Err(invalid_params(format!(
                        "Folder does not exist: {}",
                        expanded.display()
                    )));
                }
                expanded
                    .canonicalize()
                    .unwrap_or(expanded)
                    .to_string_lossy()
                    .to_string()
            };
            let updated = state
                .db
                .update_project_repo_url(&params.project_id, &normalized)
                .map_err(internal_error)?;
            to_value(updated)
        }
        "git.getCommits" => {
            let params: CommitsParams = parse_params(params)?;
            let commits = get_commits_impl(&state.db, &params.repo_url, params.page).await?;
            to_value(commits)
        }
        "git.getCommitFiles" => {
            let params: CommitFilesParams = parse_params(params)?;
            let files = get_commit_files_impl(&state.db, &params.repo_url, &params.sha).await?;
            to_value(files)
        }
        "github.loginStart" => to_value(
            analysis::request_device_code()
                .await
                .map_err(internal_error)?,
        ),
        "github.loginPoll" => {
            // On success the token is stored here and never returned to the frontend.
            let params: DeviceCodeParams = parse_params(params)?;
            let response = analysis::poll_for_token(&params.device_code)
                .await
                .map_err(internal_error)?;
            match response.access_token {
                Some(token) => {
                    let user = analysis::get_github_user(&token)
                        .await
                        .map_err(internal_error)?;
                    state.db.set_github_token(&token).map_err(internal_error)?;
                    state
                        .db
                        .set_setting("github_user_login", &user.login)
                        .map_err(internal_error)?;
                    Ok(json!({ "connected": true, "login": user.login }))
                }
                None => Ok(json!({
                    "connected": false,
                    "error": response.error,
                    "error_description": response.error_description,
                })),
            }
        }
        "github.getUser" => match state.db.github_token() {
            Some(token) => to_value(
                analysis::get_github_user(&token)
                    .await
                    .map_err(internal_error)?,
            ),
            None => Ok(Value::Null),
        },
        "github.status" => Ok(json!({
            "connected": state.db.github_token().is_some(),
            "login": state.db.get_setting("github_user_login").ok().flatten(),
        })),
        "github.importCliSession" => {
            let token = analysis::get_github_cli_token()
                .await
                .map_err(internal_error)?;
            let user = analysis::get_github_user(&token)
                .await
                .map_err(internal_error)?;
            state.db.set_github_token(&token).map_err(internal_error)?;
            state
                .db
                .set_setting("github_user_login", &user.login)
                .map_err(internal_error)?;
            to_value(user)
        }
        "github.listRepos" => {
            let params: RepoListParams = parse_params(params)?;
            let token = state
                .db
                .github_token()
                .ok_or_else(|| invalid_params("GitHub is not connected".to_string()))?;
            let repos = analysis::fetch_repositories(&params.visibility, params.page, &token)
                .await
                .map_err(|error| internal_error(error.to_string()))?;
            to_value(repos)
        }
        "github.trendingRepos" => {
            let repos = analysis::fetch_trending_repositories()
                .await
                .unwrap_or_default();
            to_value(repos)
        }
        "github.logout" => {
            state.db.clear_github_token().map_err(internal_error)?;
            state
                .db
                .delete_setting("github_user_login")
                .map_err(internal_error)?;
            Ok(Value::Null)
        }
        "user.current" => to_value(state.db.get_setting("github_user_login").ok().flatten()),

        // Security scanning
        "security.scan" => {
            let params: SecurityScanParams = parse_params(params)?;
            let scan_id = analysis::enqueue_security_scan(
                &state.db,
                &params.project_id,
                app_handle.clone(),
            )
            .map_err(internal_error)?;
            Ok(json!({ "scanId": scan_id }))
        }
        "security.get" => {
            let params: ProjectIdParams = parse_params(params)?;
            let scan = state
                .db
                .get_latest_security_scan(&params.project_id)
                .map_err(internal_error)?;
            match scan {
                None => Ok(Value::Null),
                Some(s) => {
                    let findings = state
                        .db
                        .get_security_findings_for_scan(&s.id)
                        .map_err(internal_error)?;
                    to_value(json!({ "scan": s, "findings": findings }))
                }
            }
        }
        "security.cancel" => {
            let params: ScanIdParams = parse_params(params)?;
            analysis::cancel_security_scan(&params.scan_id);
            Ok(Value::Null)
        }

        // OpenUI Assistant (Built-in Demo / Direct Qwen / Gemini / OpenUI Gateway + SQLite threads)
        "openui.status" => {
            let provider = state
                .db
                .get_setting(openui::SETTING_PROVIDER)
                .ok()
                .flatten()
                .unwrap_or_else(|| "demo".to_string());
            let base_url = state
                .db
                .get_setting(openui::SETTING_BASE_URL)
                .ok()
                .flatten()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| openui::DEFAULT_DIRECT_BASE_URL.to_string());
            let direct_model = state
                .db
                .get_setting(openui::SETTING_MODEL)
                .ok()
                .flatten()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| openui::DEFAULT_DIRECT_MODEL.to_string());
            let has_gateway_key = state.db.thesys_api_key().is_some();
            let has_direct_key = state.db.direct_api_key(&base_url).is_some();
            let direct_saved = state
                .db
                .get_setting(openui::SETTING_BASE_URL)
                .ok()
                .flatten()
                .is_some();
            let configured = if provider == "demo" {
                true
            } else if provider == "gateway" {
                has_gateway_key
            } else {
                direct_saved && (openui::is_localhost_url(&base_url) || has_direct_key)
            };
            Ok(json!({
                "configured": configured,
                "provider": provider,
                "baseUrl": base_url,
                "model": if provider == "demo" {
                    "built-in-demo".to_string()
                } else if provider == "gateway" {
                    openui::DEFAULT_MODEL.to_string()
                } else {
                    direct_model
                },
                "hasGatewayKey": has_gateway_key,
                "hasDirectKey": has_direct_key,
                "keySource": state.db.thesys_key_source(),
                "defaultModel": openui::DEFAULT_MODEL,
                "models": openui::ALLOWED_MODELS,
            }))
        }
        "openui.setConfig" => {
            let params: OpenUiConfigParams = parse_params(params)?;
            let provider = match params.provider.as_str() {
                "gateway" => "gateway",
                "demo" => "demo",
                _ => "direct",
            };
            state
                .db
                .set_setting(openui::SETTING_PROVIDER, provider)
                .map_err(internal_error)?;
            if let Some(url) = params.base_url.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                state
                    .db
                    .set_setting(openui::SETTING_BASE_URL, url)
                    .map_err(internal_error)?;
            }
            if let Some(model) = params.model.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                state
                    .db
                    .set_setting(openui::SETTING_MODEL, model)
                    .map_err(internal_error)?;
            }
            if let Some(key) = params.api_key.as_deref() {
                if provider == "gateway" {
                    if !key.trim().is_empty() {
                        state.db.set_thesys_api_key(key).map_err(internal_error)?;
                    }
                } else if !key.trim().is_empty() {
                    state.db.set_direct_api_key(key).map_err(internal_error)?;
                }
            }
            Ok(json!({ "ok": true }))
        }
        "openui.discoverModels" => {
            let params: OpenUiDiscoverParams = parse_params(params)?;
            let key = params
                .api_key
                .filter(|s| !s.trim().is_empty())
                .or_else(|| openui::hermes_env_key(&params.base_url))
                .or_else(|| state.db.direct_api_key(&params.base_url));
            let models = openui::discover_models(&params.base_url, key.as_deref())
                .await
                .map_err(internal_error)?;
            Ok(json!({ "models": models }))
        }
        "openui.setKey" => {
            let params: OpenUiKeyParams = parse_params(params)?;
            state
                .db
                .set_setting(openui::SETTING_PROVIDER, "gateway")
                .map_err(internal_error)?;
            state
                .db
                .set_thesys_api_key(&params.api_key)
                .map_err(internal_error)?;
            Ok(json!({ "configured": true, "keySource": "keychain" }))
        }
        "openui.clearKey" => {
            state.db.clear_thesys_api_key().map_err(internal_error)?;
            state.db.clear_direct_api_key().map_err(internal_error)?;
            Ok(json!({
                "configured": false,
                "keySource": state.db.thesys_key_source(),
            }))
        }
        "openui.threads.list" => {
            let params: ProjectIdParams = parse_params(params)?;
            let threads = state
                .db
                .list_openui_threads(&params.project_id)
                .map_err(internal_error)?;
            to_value(threads)
        }
        "openui.threads.create" => {
            let params: OpenUiCreateThreadParams = parse_params(params)?;
            let thread = state
                .db
                .create_openui_thread(&params.project_id, &params.title)
                .map_err(internal_error)?;
            to_value(thread)
        }
        "openui.threads.update" => {
            let params: OpenUiUpdateThreadParams = parse_params(params)?;
            let thread = state
                .db
                .update_openui_thread(&params.thread_id, &params.title)
                .map_err(internal_error)?;
            to_value(thread)
        }
        "openui.threads.delete" => {
            let params: OpenUiThreadIdParams = parse_params(params)?;
            state
                .db
                .delete_openui_thread(&params.thread_id)
                .map_err(internal_error)?;
            Ok(Value::Null)
        }
        "openui.threads.messages" => {
            let params: OpenUiThreadIdParams = parse_params(params)?;
            let messages = state
                .db
                .get_openui_messages(&params.thread_id)
                .map_err(internal_error)?;
            to_value(messages)
        }
        "openui.chat" => {
            let params: openui::ChatRequestParams = parse_params(params)?;
            openui::spawn_chat_stream(
                app_handle.clone(),
                &state.db,
                state.openui_streams.clone(),
                params,
            )
            .map_err(internal_error)?;
            Ok(json!({ "started": true }))
        }
        "openui.trace" => to_value(openui_trace::list()),
        "openui.trace.clear" => {
            openui_trace::clear();
            Ok(json!({ "cleared": true }))
        }
        "openui.cancel" => {
            let params: OpenUiCancelParams = parse_params(params)?;
            let cancelled = state.openui_streams.cancel(&params.request_id);
            Ok(json!({ "cancelled": cancelled }))
        }

        _ => Err(JsonRpcError {
            code: -32601,
            message: format!("Method not found: {method}"),
        }),
    }
}

fn expand_local_path(input: &str) -> String {
    if input.starts_with('~') {
        dirs::home_dir()
            .map(|home| input.replacen('~', &home.to_string_lossy(), 1))
            .unwrap_or_else(|| input.to_string())
    } else {
        input.to_string()
    }
}

fn cached_repo_dir(repo_url: &str) -> Option<PathBuf> {
    let (owner, repo) = analysis::parse_github_url(repo_url).ok()?;
    analysis::pipeline::repo_cache_dir(&owner, &repo).ok()
}

/// The git checkout to read history from: an analysed local project or our own
/// download of a GitHub repository. Never an arbitrary folder, because a
/// repository's config can make git run programs.
fn local_git_dir(db: &analysis::Database, repo_url: &str) -> Option<PathBuf> {
    if let Ok(root) = files::local_project_root(db, repo_url) {
        return root.join(".git").exists().then_some(root);
    }
    cached_repo_dir(repo_url).filter(|path| path.join(".git").exists())
}

/// `git` with repository settings that could run programs switched off.
fn git_command(repo_dir: &Path) -> tokio::process::Command {
    let mut command = analysis::pipeline::process::command("git");
    command.current_dir(repo_dir).args([
        "-c",
        "core.quotepath=off",
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.hooksPath=/dev/null",
    ]);
    command
}

async fn get_local_commits(
    repo_dir: PathBuf,
    page: usize,
) -> Result<Vec<analysis::CommitSummary>, JsonRpcError> {
    let skip = page.saturating_sub(1).saturating_mul(30);
    let output = git_command(&repo_dir)
        .args([
            "log",
            "--date=iso-strict",
            "--pretty=format:%H%x1f%an%x1f%aI%x1f%s",
            "--name-only",
            "-n",
            "30",
            "--skip",
            &skip.to_string(),
        ])
        .output()
        .await
        .map_err(|error| internal_error(format!("Failed to run git log: {error}")))?;

    if !output.status.success() {
        return Err(internal_error(format!(
            "git log failed: {}",
            String::from_utf8_lossy(&output.stderr)
        )));
    }

    let text = String::from_utf8_lossy(&output.stdout);
    let mut commits = Vec::new();
    let mut current: Option<analysis::CommitSummary> = None;

    for line in text.lines() {
        if line.contains('\x1f') {
            if let Some(commit) = current.take() {
                commits.push(commit);
            }
            let parts: Vec<&str> = line.split('\x1f').collect();
            current = Some(analysis::CommitSummary {
                sha: parts.first().copied().unwrap_or("").to_string(),
                author: parts.get(1).copied().unwrap_or("").to_string(),
                date: parts.get(2).copied().unwrap_or("").to_string(),
                message: parts.get(3).copied().unwrap_or("").to_string(),
                files: Vec::new(),
            });
        } else if let Some(commit) = current.as_mut() {
            let path = line.trim();
            if !path.is_empty() {
                commit.files.push(path.to_string());
            }
        }
    }

    if let Some(commit) = current {
        commits.push(commit);
    }

    Ok(commits)
}

async fn get_local_commit_files(repo_dir: PathBuf, sha: &str) -> Result<Vec<String>, JsonRpcError> {
    if !is_commit_sha(sha) {
        return Err(invalid_params(format!("Invalid commit id: {sha}")));
    }
    let output = git_command(&repo_dir)
        .args(["show", "--no-ext-diff", "--no-textconv", "--pretty=format:", "--name-only", "--end-of-options", sha])
        .output()
        .await
        .map_err(|error| internal_error(format!("Failed to run git show: {error}")))?;

    if !output.status.success() {
        return Err(internal_error(format!(
            "git show failed: {}",
            String::from_utf8_lossy(&output.stderr)
        )));
    }

    Ok(String::from_utf8_lossy(&output.stdout)
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(ToString::to_string)
        .collect())
}

async fn get_commits_impl(
    db: &analysis::Database,
    repo_url: &str,
    page: usize,
) -> Result<Vec<analysis::CommitSummary>, JsonRpcError> {
    if let Some(repo_dir) = local_git_dir(db, repo_url) {
        return get_local_commits(repo_dir, page).await;
    }

    let (owner, repo) =
        analysis::parse_github_url(repo_url).map_err(|error| invalid_params(error.to_string()))?;
    let token = db.github_token();
    analysis::fetch_commits(&owner, &repo, page, token.as_deref())
        .await
        .map_err(|error| internal_error(error.to_string()))
}

async fn get_commit_files_impl(
    db: &analysis::Database,
    repo_url: &str,
    sha: &str,
) -> Result<Vec<String>, JsonRpcError> {
    if !is_commit_sha(sha) {
        return Err(invalid_params(format!("Invalid commit id: {sha}")));
    }
    if let Some(repo_dir) = local_git_dir(db, repo_url) {
        return get_local_commit_files(repo_dir, sha).await;
    }

    let (owner, repo) =
        analysis::parse_github_url(repo_url).map_err(|error| invalid_params(error.to_string()))?;
    let token = db.github_token();
    analysis::fetch_commit_files(&owner, &repo, sha, token.as_deref())
        .await
        .map_err(|error| internal_error(error.to_string()))
}

/// A git object id: hex only, so it can never be read as a `git` option.
fn is_commit_sha(sha: &str) -> bool {
    (4..=64).contains(&sha.len()) && sha.chars().all(|c| c.is_ascii_hexdigit())
}

/// Fast check on whether a project's repo path still exists on disk and whether
/// files or git state have changed since the city was last analyzed.
fn check_project_status_impl(project: &analysis::db::ProjectRecord) -> ProjectStatusResult {
    let repo_url = project.repo_url.trim();
    let is_remote = repo_url.starts_with("http://")
        || repo_url.starts_with("https://")
        || repo_url.starts_with("git@")
        || analysis::parse_github_url(repo_url).is_ok();

    let analyzed_at = project.updated_at.clone();
    let analyzed_sys = chrono::DateTime::parse_from_rfc3339(&project.updated_at)
        .ok()
        .map(|dt| std::time::SystemTime::from(dt) + std::time::Duration::from_secs(2));

    let dir_opt: Option<PathBuf> = if !is_remote {
        let p = PathBuf::from(expand_local_path(repo_url));
        if p.is_dir() {
            Some(p.canonicalize().unwrap_or(p))
        } else {
            None
        }
    } else {
        cached_repo_dir(repo_url).filter(|d| d.is_dir())
    };

    if !is_remote && dir_opt.is_none() {
        return ProjectStatusResult {
            exists: false,
            is_local: true,
            resolved_path: None,
            stale: true,
            reason: Some("Repository folder not found on disk".to_string()),
            changed_files: 0,
            dirty_count: 0,
            head_commit: None,
            branch: None,
            analyzed_at,
        };
    }

    let Some(dir) = dir_opt else {
        // Remote GitHub repo without a local cache folder (can still be refreshed from GitHub)
        return ProjectStatusResult {
            exists: true,
            is_local: false,
            resolved_path: None,
            stale: false,
            reason: None,
            changed_files: 0,
            dirty_count: 0,
            head_commit: None,
            branch: None,
            analyzed_at,
        };
    };

    let resolved_path = Some(dir.to_string_lossy().to_string());

    // Fast git status / HEAD check if this is a git checkout
    let mut head_commit: Option<String> = None;
    let mut branch: Option<String> = None;
    let mut dirty_count: usize = 0;
    if dir.join(".git").exists() {
        if let Ok(out) = analysis::pipeline::process::std_command("git")
            .args(["rev-parse", "--short", "HEAD"])
            .current_dir(&dir)
            .output()
        {
            if out.status.success() {
                let sha = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !sha.is_empty() {
                    head_commit = Some(sha);
                }
            }
        }
        if let Ok(out) = analysis::pipeline::process::std_command("git")
            .args(["rev-parse", "--abbrev-ref", "HEAD"])
            .current_dir(&dir)
            .output()
        {
            if out.status.success() {
                let name = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !name.is_empty() && name != "HEAD" {
                    branch = Some(name);
                }
            } else if let Ok(sym) = analysis::pipeline::process::std_command("git")
                .args(["symbolic-ref", "--short", "HEAD"])
                .current_dir(&dir)
                .output()
            {
                if sym.status.success() {
                    let name = String::from_utf8_lossy(&sym.stdout).trim().to_string();
                    if !name.is_empty() {
                        branch = Some(name);
                    }
                }
            }
        }
        if let Ok(out) = analysis::pipeline::process::std_command("git")
            .args(["status", "--porcelain"])
            .current_dir(&dir)
            .output()
        {
            if out.status.success() {
                dirty_count = String::from_utf8_lossy(&out.stdout)
                    .lines()
                    .filter(|l| !l.trim().is_empty())
                    .count();
            }
        }
    }

    // Fast mtime scan against `project.updated_at`
    let mut changed_files: usize = 0;
    if let Some(since) = analyzed_sys {
        const SKIP: &[&str] = &[
            ".git", "node_modules", "target", ".next", "dist", "build", "__pycache__", ".venv",
        ];
        let mut builder = ignore::WalkBuilder::new(&dir);
        builder
            .hidden(false)
            .git_ignore(true)
            .git_global(true)
            .git_exclude(true)
            .filter_entry(|entry| {
                if entry.depth() == 0 {
                    return true;
                }
                if entry.file_type().is_some_and(|ft| ft.is_dir()) {
                    if let Some(name) = entry.file_name().to_str() {
                        if SKIP.contains(&name) {
                            return false;
                        }
                    }
                }
                true
            });
        for entry in builder.build().flatten() {
            if !entry.file_type().is_some_and(|ft| ft.is_file()) {
                continue;
            }
            if let Ok(meta) = entry.metadata() {
                if let Ok(mtime) = meta.modified() {
                    if mtime > since {
                        changed_files += 1;
                        if changed_files >= 200 {
                            break;
                        }
                    }
                }
            }
        }
    }

    let stale = changed_files > 0 || dirty_count > 0;
    let reason = if changed_files > 0 {
        let count_str = if changed_files >= 200 {
            "200+".to_string()
        } else {
            changed_files.to_string()
        };
        let noun = if changed_files == 1 { "file" } else { "files" };
        Some(format!("{count_str} {noun} modified since last analysis"))
    } else if dirty_count > 0 {
        let noun = if dirty_count == 1 { "uncommitted change" } else { "uncommitted changes" };
        Some(format!("{dirty_count} {noun} in working tree"))
    } else {
        None
    };

    ProjectStatusResult {
        exists: true,
        is_local: !is_remote,
        resolved_path,
        stale,
        reason,
        changed_files,
        dirty_count,
        head_commit,
        branch,
        analyzed_at,
    }
}

/// Canonical folder for reading files in either an analysed local project or
/// a cached GitHub checkout.
pub(crate) fn readable_project_root_path(
    db: &analysis::Database,
    repo_url: &str,
) -> Result<PathBuf, String> {
    if PathBuf::from(expand_local_path(repo_url)).is_dir() {
        return files::local_project_root(db, repo_url);
    }
    if let Some(cached) = cached_repo_dir(repo_url).and_then(|dir| dir.canonicalize().ok()) {
        return Ok(cached);
    }
    Err(format!("Project files are not available locally: {repo_url}"))
}

fn readable_project_root(db: &analysis::Database, repo_url: &str) -> Result<PathBuf, JsonRpcError> {
    readable_project_root_path(db, repo_url).map_err(invalid_params)
}

fn resolve_inspect_target(
    db: &analysis::Database,
    app_handle: &AppHandle,
    params: &StatFileParams,
) -> Result<PathBuf, JsonRpcError> {
    if let (Some(repo_url), Some(file_path)) =
        (params.repo_url.as_deref(), params.file_path.as_deref())
    {
        let root = readable_project_root(db, repo_url)?;
        files::resolve_readable_in_root(&root, file_path).map_err(invalid_params)
    } else if let Some(path) = params.path.as_deref() {
        let canonical = Path::new(path)
            .canonicalize()
            .map_err(|e| invalid_params(format!("Failed to resolve {path}: {e}")))?;
        let opened_ok = app_handle
            .state::<files::OpenedFiles>()
            .is_allowed(&canonical);
        let cache_ok = canonical.starts_with(files::archive_cache_dir());
        let project_ok = !opened_ok && !cache_ok && is_path_in_known_project(db, &canonical);
        if !opened_ok && !cache_ok && !project_ok {
            return Err(invalid_params(format!("Path not opened with CodeCity: {path}")));
        }
        Ok(canonical)
    } else {
        Err(invalid_params("Provide path or (repoUrl, filePath)".into()))
    }
}

fn is_path_in_known_project(db: &analysis::Database, canonical: &Path) -> bool {
    for project in db.get_projects_by_user("local").unwrap_or_default() {
        let local = PathBuf::from(expand_local_path(&project.repo_url));
        if let Ok(root) = local.canonicalize() {
            if canonical.starts_with(&root) {
                return true;
            }
        }
        if let Some(cached) = cached_repo_dir(&project.repo_url).and_then(|d| d.canonicalize().ok()) {
            if canonical.starts_with(&cached) {
                return true;
            }
        }
    }
    false
}

fn percent_decode_path(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hi = (bytes[i + 1] as char).to_digit(16);
            let lo = (bytes[i + 2] as char).to_digit(16);
            if let (Some(h), Some(l)) = (hi, lo) {
                out.push(((h << 4) | l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn parse_byte_range(header: &str, total: u64) -> Option<(u64, u64)> {
    let spec = header.trim().strip_prefix("bytes=")?;
    let first = spec.split(',').next()?.trim();
    let (start_s, end_s) = first.split_once('-')?;
    if total == 0 {
        return None;
    }
    if start_s.is_empty() {
        let suffix: u64 = end_s.parse().ok()?;
        if suffix == 0 {
            return None;
        }
        let start = total.saturating_sub(suffix);
        return Some((start, total - 1));
    }
    let start: u64 = start_s.parse().ok()?;
    if start >= total {
        return None;
    }
    let end = if end_s.is_empty() {
        total - 1
    } else {
        end_s.parse::<u64>().ok()?.min(total - 1)
    };
    (start <= end).then_some((start, end))
}

fn handle_media_request(
    app: &AppHandle,
    request: tauri::http::Request<Vec<u8>>,
) -> tauri::http::Response<Vec<u8>> {
    use std::io::{Read, Seek, SeekFrom};

    let bad = |status: u16, msg: &str| {
        tauri::http::Response::builder()
            .status(status)
            .header("Content-Type", "text/plain; charset=utf-8")
            .body(msg.as_bytes().to_vec())
            .unwrap()
    };

    let raw_path = percent_decode_path(request.uri().path());
    // On Windows, URI paths arrive as "/C:/path/..."; strip the leading slash.
    #[cfg(windows)]
    let raw_path = raw_path.strip_prefix('/').unwrap_or(&raw_path).to_string();

    let Ok(canonical) = Path::new(&raw_path).canonicalize() else {
        return bad(404, "File not found");
    };
    if !canonical.is_file() {
        return bad(404, "Not a file");
    }
    if canonical
        .components()
        .any(|c| c.as_os_str() == ".git")
        || !files::is_safe_media_extension(&canonical)
    {
        return bad(403, "Unsupported media type");
    }

    let opened_ok = app
        .try_state::<files::OpenedFiles>()
        .is_some_and(|opened| opened.is_allowed(&canonical));
    let cache_ok = !opened_ok && canonical.starts_with(files::archive_cache_dir());
    let project_ok = !opened_ok
        && !cache_ok
        && app
            .try_state::<AppState>()
            .is_some_and(|state| is_path_in_known_project(&state.db, &canonical));

    if !opened_ok && !cache_ok && !project_ok {
        return bad(403, "Forbidden");
    }

    let Ok(mut file) = std::fs::File::open(&canonical) else {
        return bad(404, "Could not open file");
    };
    let Ok(meta) = file.metadata() else {
        return bad(500, "Could not read metadata");
    };
    let total = meta.len();
    let mime = files::mime_for_path(&canonical);
    let csp = if mime == "application/pdf" {
        "default-src 'none'; object-src 'self'; style-src 'unsafe-inline'"
    } else {
        "default-src 'none'; sandbox"
    };

    if let Some(range_hdr) = request
        .headers()
        .get("range")
        .and_then(|v| v.to_str().ok())
    {
        let Some((start, end)) = parse_byte_range(range_hdr, total) else {
            return tauri::http::Response::builder()
                .status(416)
                .header("Content-Range", format!("bytes */{total}"))
                .body(Vec::new())
                .unwrap();
        };
        // Cap a single chunk at 4 MiB so large videos stream smoothly without huge allocations.
        const MAX_CHUNK: u64 = 4 * 1024 * 1024;
        let end = end.min(start.saturating_add(MAX_CHUNK - 1)).min(total - 1);
        let len = (end - start + 1) as usize;
        let mut buf = vec![0u8; len];
        if file.seek(SeekFrom::Start(start)).is_err() || file.read_exact(&mut buf).is_err() {
            return bad(500, "Failed to read media range");
        }
        return tauri::http::Response::builder()
            .status(206)
            .header("Content-Type", mime)
            .header("X-Content-Type-Options", "nosniff")
            .header("Content-Security-Policy", csp)
            .header("Accept-Ranges", "bytes")
            .header("Content-Range", format!("bytes {start}-{end}/{total}"))
            .header("Content-Length", len.to_string())
            .body(buf)
            .unwrap();
    }

    // Full response (for images, small audio, or non-Range clients).
    const MAX_FULL: u64 = 64 * 1024 * 1024;
    if total > MAX_FULL {
        return bad(413, "File requires byte-range streaming");
    }
    let mut buf = Vec::with_capacity(total.min(MAX_FULL) as usize);
    if file.take(MAX_FULL + 1).read_to_end(&mut buf).is_err() {
        return bad(500, "Failed to read file");
    }
    if buf.len() as u64 > MAX_FULL {
        return bad(413, "File requires byte-range streaming");
    }
    tauri::http::Response::builder()
        .status(200)
        .header("Content-Type", mime)
        .header("X-Content-Type-Options", "nosniff")
        .header("Content-Security-Policy", csp)
        .header("Accept-Ranges", "bytes")
        .header("Content-Length", buf.len().to_string())
        .body(buf)
        .unwrap()
}

async fn get_source_file_impl(
    db: &analysis::Database,
    repo_url: &str,
    file_path: &str,
) -> Result<String, JsonRpcError> {
    if PathBuf::from(expand_local_path(repo_url)).is_dir() {
        // Only folders the user has analysed may be read, so the viewer can't be
        // pointed at arbitrary directories (~/.ssh and the like).
        let root = files::local_project_root(db, repo_url).map_err(invalid_params)?;
        let full_path = files::resolve_in_root(&root, file_path).map_err(invalid_params)?;
        return files::read_text(&full_path).map_err(internal_error);
    }

    let (owner, repo) =
        analysis::parse_github_url(repo_url).map_err(|error| invalid_params(error.to_string()))?;

    if let Some(cached_repo) = cached_repo_dir(repo_url).and_then(|dir| dir.canonicalize().ok()) {
        let cached_file = files::resolve_in_root(&cached_repo, file_path).map_err(invalid_params)?;
        if cached_file.is_file() {
            return files::read_text(&cached_file).map_err(internal_error);
        }
        return Err(internal_error(format!(
            "Source file is missing from the downloaded checkout: {}. The folder or file may have been moved or deleted; refresh the city to reparse the latest files.",
            file_path
        )));
    }

    let token = db.github_token();
    analysis::fetch_file_content(&owner, &repo, file_path, token.as_deref())
        .await
        .map_err(|error| internal_error(error.to_string()))
}

fn parse_params<T: for<'de> Deserialize<'de>>(params: Value) -> Result<T, JsonRpcError> {
    serde_json::from_value(params).map_err(|error| invalid_params(error.to_string()))
}

fn to_value<T: Serialize>(value: T) -> Result<Value, JsonRpcError> {
    serde_json::to_value(value).map_err(|error| internal_error(error.to_string()))
}

fn invalid_params(message: String) -> JsonRpcError {
    JsonRpcError {
        code: -32602,
        message,
    }
}

fn internal_error(message: String) -> JsonRpcError {
    JsonRpcError {
        code: -32603,
        message,
    }
}

fn rpc_result(id: Value, result: Value) -> JsonRpcResponse {
    JsonRpcResponse {
        jsonrpc: "2.0",
        result: Some(result),
        error: None,
        id,
    }
}

fn rpc_error(id: Value, code: i64, message: String) -> JsonRpcResponse {
    JsonRpcResponse {
        jsonrpc: "2.0",
        result: None,
        error: Some(JsonRpcError { code, message }),
        id,
    }
}

/// Files passed on a command line (a file association on Windows and Linux, or
/// `codecity file.md`), relative to `cwd`. The first argument is the program.
fn paths_from_args(args: impl IntoIterator<Item = String>, cwd: &Path) -> Vec<PathBuf> {
    args.into_iter()
        .skip(1)
        .filter(|arg| !arg.starts_with('-'))
        .map(|arg| cwd.join(arg))
        .collect()
}

/// Allow the files to be read, tell the frontend, and bring the window forward.
fn open_files(app: &AppHandle, paths: impl IntoIterator<Item = PathBuf>) {
    let opened = app.state::<files::OpenedFiles>();
    let mut any = false;
    for path in paths {
        any |= opened.add(&path);
    }
    if any {
        let _ = app.emit("opened-files", ());
        show_main_window(app);
    }
}

fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        // First, so a second launch hands its files to this one and exits before
        // anything else starts (it would otherwise mark our running jobs failed).
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            let paths = paths_from_args(args, Path::new(&cwd));
            if paths.is_empty() {
                show_main_window(app);
            } else {
                open_files(app, paths);
            }
        }))
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .register_uri_scheme_protocol("codecity-media", |ctx, request| {
            handle_media_request(ctx.app_handle(), request)
        })
        .manage(files::OpenedFiles::default())
        .setup(|app| {
            let db = analysis::Database::new()?;
            match db.reap_interrupted_jobs() {
                Ok(0) => {}
                Ok(n) => log::warn!("Marked {n} interrupted analyses as failed"),
                Err(error) => log::warn!("Could not reap interrupted jobs: {error}"),
            }
            match db.prune_agent_history() {
                Ok((0, 0)) => {}
                Ok((sessions, cursors)) => {
                    log::info!("Pruned {sessions} expired agent sessions and {cursors} stale cursors");
                }
                Err(error) => log::warn!("Could not prune agent history: {error}"),
            }
            let handle = app.handle().clone();
            let agent_tracker = agents::watcher::AgentTracker::start(&db, handle.clone());
            let ingest_server = agents::ingest::IngestServer::new(db.clone(), Some(handle.clone()));
            let ingest_boot = ingest_server.clone();
            tauri::async_runtime::spawn(async move {
                ingest_boot.start_if_enabled().await;
            });
            app.manage(AppState {
                db,
                app_handle: handle.clone(),
                openui_streams: openui::ActiveStreams::default(),
                agent_tracker,
                ingest_server,
            });
            if let Ok(cwd) = std::env::current_dir() {
                open_files(&handle, paths_from_args(std::env::args(), &cwd));
            }
            #[cfg(debug_assertions)]
            if let Some(window) = app.get_webview_window("main") {
                window.open_devtools();
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![rpc])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|_app, _event| {
        #[cfg(target_os = "macos")]
        match _event {
            // Finder "Open With", a file association or a drop on the Dock icon
            tauri::RunEvent::Opened { urls } => {
                open_files(_app, urls.into_iter().filter_map(|url| url.to_file_path().ok()));
            }
            tauri::RunEvent::Reopen { has_visible_windows: false, .. } => show_main_window(_app),
            _ => {}
        }
    });
}
