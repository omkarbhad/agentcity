use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};

use agentcity_core::{create_snapshot, parse_files, regroup, regroup_folder, AnalysisParser, LayoutMode};

pub mod analysis;
mod agents;
mod code_search;
mod errors;
mod files;
mod git_view;
mod inspect_ml;
mod log_file;
mod openui;
mod openui_trace;
mod project_watcher;
mod records;
mod router;
mod search;
mod sqlite_view;
mod speech;
mod translate;
mod turns;

pub struct AppState {
    db: analysis::Database,
    app_handle: AppHandle,
    openui_streams: openui::ActiveStreams,
    agent_tracker: agents::watcher::AgentTracker,
    ingest_server: agents::ingest::IngestServer,
    project_watcher: project_watcher::ProjectWatcher,
    status_cache: Arc<StatusCache>,
}

/// Which tier of `check_project_status_impl` produced the verdict. Stale
/// verdicts are served from cache, so repeated checks do no disk work.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum StaleCheck {
    /// No saved fingerprint (or git unavailable): the pre-fingerprint rule.
    Fallback,
    /// Served from the in-memory cache; no git call or file scan was made.
    Cached,
    /// `HEAD` differs from the saved fingerprint.
    HeadChanged,
    /// `git status` hash differs from the saved fingerprint.
    StatusChanged,
    /// A file is newer than the analysis start.
    FilesChanged,
    /// Everything matches; not stale.
    Clean,
}

#[derive(Debug)]
pub(crate) struct CachedVerdict {
    /// The saved fingerprint's `started_at`; a new refresh changes it and
    /// invalidates the entry by key mismatch.
    key: String,
    result: ProjectStatusResult,
    checked_at: Instant,
}

/// Clean verdicts are reused for this long so window-focus storms do not
/// rescan; stale verdicts are kept until the next completed refresh.
pub(crate) type StatusCache = Mutex<HashMap<String, CachedVerdict>>;
const CLEAN_CACHE_TTL: Duration = Duration::from_secs(5);
const AUTO_REFRESH_EVENT: &str = "project:auto-refresh";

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
    #[serde(default)]
    respect_gitignore: Option<bool>,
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
    stale_check: StaleCheck,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RefreshAnalysisParams {
    project_id: String,
    #[serde(default)]
    respect_gitignore: Option<bool>,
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
struct LocalPathParams {
    path: String,
}

#[derive(Deserialize)]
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

/// `dir` is the repository's folder inside the project, `""` for the project itself.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GitParams {
    repo_url: String,
    dir: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GitLogParams {
    #[serde(rename = "ref")]
    reference: Option<String>,
    skip: usize,
    limit: usize,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GitCommitParams {
    sha: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GitPatchParams {
    source: git_view::PatchSource,
    #[serde(default)]
    paths: Vec<String>,
}

/// `paths` left out means every changed file.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GitPathsParams {
    paths: Option<Vec<String>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GitMessageParams {
    message: String,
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
    router: Option<String>,
    #[serde(default)]
    base_url: Option<String>,
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    api_key: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
struct OpenUiClearKeyParams {
    #[serde(default)]
    router: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpenUiDiscoverParams {
    #[serde(default)]
    base_url: String,
    #[serde(default)]
    router: Option<String>,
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

const DEFAULT_THUMBNAIL_BUILDINGS: usize = 2400;

fn clamp_thumbnail_cap(max_buildings: Option<usize>) -> usize {
    max_buildings
        .unwrap_or(DEFAULT_THUMBNAIL_BUILDINGS)
        .min(DEFAULT_THUMBNAIL_BUILDINGS)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ThumbnailParams {
    project_id: String,
    #[serde(default)]
    max_buildings: Option<usize>,
}

/// Hands stored JSON to the window as it is: no second parse here, and the web
/// view reads the response body straight into objects.
async fn stored_json(
    load: impl FnOnce() -> Result<Option<String>, String> + Send + 'static,
) -> Result<tauri::ipc::Response, String> {
    let json = tokio::task::spawn_blocking(load)
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| {
            log::error!("Reading a stored snapshot failed: {error}");
            format!("snapshot load failed: {error}")
        })?;
    Ok(tauri::ipc::Response::new(json.unwrap_or_else(|| "null".to_string())))
}

/// The city of a project, without its network.
#[tauri::command]
async fn get_project_snapshot(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<tauri::ipc::Response, String> {
    let db = state.db.clone();
    stored_json(move || db.get_snapshot_slim_json(&project_id)).await
}

/// The network view's data, fetched when that view opens.
#[tauri::command]
async fn get_project_network(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<tauri::ipc::Response, String> {
    let db = state.db.clone();
    stored_json(move || db.get_snapshot_network_json(&project_id)).await
}

/// Where every file of a project goes when the city is grouped by `mode`, or those of one `folder`.
#[tauri::command]
async fn regroup_project(
    state: State<'_, AppState>,
    project_id: String,
    mode: LayoutMode,
    folder: Option<String>,
) -> Result<tauri::ipc::Response, String> {
    let db = state.db.clone();
    stored_json(move || {
        let Some(files) = db.get_snapshot_files(&project_id)? else { return Ok(None) };
        let regrouped = match folder {
            Some(folder) => regroup_folder(&files, &folder, mode),
            None => regroup(&files, mode),
        };
        serde_json::to_string(&regrouped).map(Some).map_err(|error| error.to_string())
    })
    .await
}

/// A request that takes longer than this is worth a line in the log.
const SLOW_REQUEST: Duration = Duration::from_secs(1);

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

    let started = Instant::now();
    let answer = dispatch_rpc(&state, &state.app_handle.clone(), &parsed.method, parsed.params).await;
    let took = started.elapsed();
    // Only the name: the parameters can hold keys and file contents.
    let level = if took > SLOW_REQUEST { log::Level::Info } else { log::Level::Debug };
    log::log!(level, "{} took {took:.1?}", parsed.method);

    let response = match answer {
        Ok(result) => rpc_result(parsed.id, result),
        Err(error) => {
            if error.message != turns::SUPERSEDED {
                errors::record(errors::Source::Request, &error.message, &parsed.method);
            }
            rpc_error(parsed.id, error.code, error.message)
        }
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
            let respect_gitignore = params.respect_gitignore.unwrap_or(true);
            to_value(analysis::pipeline::enqueue_analyze_with_options(
                &state.db,
                &params.input,
                params.visibility.as_deref(),
                token,
                respect_gitignore,
            ))
        }
        "analysis.refresh" => {
            let params: RefreshAnalysisParams = parse_params(params)?;
            let token = state.db.github_token();
            to_value(analysis::pipeline::enqueue_refresh_with_options(
                &state.db,
                &params.project_id,
                token,
                params.respect_gitignore,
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
        "files.createDir" => {
            let params: SourceFileParams = parse_params(params)?;
            let root = files::local_project_root(&state.db, &params.repo_url).map_err(invalid_params)?;
            files::create_dir(&root, &params.file_path).map_err(invalid_params)?;
            Ok(Value::Null)
        }
        "files.duplicate" => {
            let params: SourceFileParams = parse_params(params)?;
            let root = files::local_project_root(&state.db, &params.repo_url).map_err(invalid_params)?;
            let created = files::duplicate(&root, &params.file_path).map_err(invalid_params)?;
            to_value(created)
        }
        "files.copy" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct FileCopyParams {
                repo_url: String,
                paths: Vec<String>,
                dest_dir: String,
            }
            let params: FileCopyParams = parse_params(params)?;
            let root = files::local_project_root(&state.db, &params.repo_url).map_err(invalid_params)?;
            let created = files::copy_into(&root, &params.paths, &params.dest_dir).map_err(invalid_params)?;
            to_value(created)
        }
        "files.revealInOS" => {
            let params: SourceFileParams = parse_params(params)?;
            let root = files::local_project_root(&state.db, &params.repo_url).map_err(invalid_params)?;
            files::reveal_in_os(&root, &params.file_path).map_err(invalid_params)?;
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
        "files.moveLocal" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct MoveLocalParams {
                paths: Vec<String>,
                dest_dir: String,
            }
            let params: MoveLocalParams = parse_params(params)?;
            let moved = tokio::task::spawn_blocking(move || files::move_local_paths(&params.paths, &params.dest_dir))
                .await
                .map_err(|error| internal_error(error.to_string()))?
                .map_err(invalid_params)?;
            to_value(moved)
        }
        "files.copyLocal" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct CopyLocalParams {
                paths: Vec<String>,
                dest_dir: String,
            }
            let params: CopyLocalParams = parse_params(params)?;
            let copied = tokio::task::spawn_blocking(move || files::copy_local_paths(&params.paths, &params.dest_dir))
                .await
                .map_err(|error| internal_error(error.to_string()))?
                .map_err(invalid_params)?;
            to_value(copied)
        }
        "files.createLocalDir" => {
            let params: LocalPathParams = parse_params(params)?;
            to_value(files::create_local_folder(&params.path).map_err(invalid_params)?)
        }
        "files.revealLocal" => {
            let params: LocalPathParams = parse_params(params)?;
            files::reveal_in_os(std::path::Path::new(&params.path), "").map_err(invalid_params)?;
            Ok(Value::Null)
        }
        "files.createLocal" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct CreateLocalParams {
                path: String,
                content: String,
            }
            let params: CreateLocalParams = parse_params(params)?;
            tokio::task::spawn_blocking(move || files::create_local_file(&params.path, &params.content))
                .await
                .map_err(|error| internal_error(error.to_string()))?
                .map_err(invalid_params)?;
            Ok(Value::Null)
        }
        "markdown.translate" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct TranslateParams {
                text: String,
                language: String,
                model: Option<String>,
            }
            let params: TranslateParams = parse_params(params)?;
            let config = translate::model_config(&state.db, params.model.as_deref()).map_err(invalid_params)?;
            let translated = translate::translate_markdown(config, &params.text, &params.language)
                .await
                .map_err(internal_error)?;
            Ok(json!({ "text": translated }))
        }
        "speech.create" => {
            let params: speech::SpeechParams = parse_params(params)?;
            let place = speech::choose_place(&state.db, params.server.as_deref()).map_err(invalid_params)?;
            let client = openui::build_http_client(Some(60)).map_err(internal_error)?;
            let spoken = speech::create(&client, &place, &params).await.map_err(internal_error)?;
            serde_json::to_value(spoken).map_err(|e| internal_error(e.to_string()))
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
            state.agent_tracker.keep_watching();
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
                let canonical = dunce::canonicalize(path)
                    .map_err(|e| invalid_params(format!("Failed to resolve {path}: {e}")))?;
                if !opened.is_allowed(&canonical) {
                    return Err(invalid_params(format!("Path not opened with Agentcity: {path}")));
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
                let canonical = dunce::canonicalize(&expanded)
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
                let canonical = dunce::canonicalize(path)
                    .map_err(|e| invalid_params(format!("Failed to resolve {path}: {e}")))?;
                if !opened.is_allowed(&canonical) {
                    return Err(invalid_params(format!("Path not opened with Agentcity: {path}")));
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
                .map(|p| files::to_posix(&p));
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
                .and_then(|h| dunce::canonicalize(&h).ok())
                .ok_or_else(|| internal_error("Could not resolve home directory".into()))?;
            let canonical = dunce::canonicalize(&params.path)
                .map_err(|e| invalid_params(format!("Could not open {}: {e}", params.path)))?;
            if !canonical.starts_with(&home) || !canonical.is_file() {
                return Err(invalid_params("File must be a regular file inside your home folder".into()));
            }
            let opened = app_handle.state::<files::OpenedFiles>();
            opened.add(&canonical);
            to_value(files::to_posix(&canonical))
        }
        "files.sqliteTables" => {
            let params: StatFileParams = parse_params(params)?;
            let file = resolve_inspect_target(&state.db, app_handle, &params)?;
            read_off_thread(move || sqlite_view::tables(&file)).await
        }
        "files.sqliteCount" => {
            #[derive(Deserialize)]
            struct CountParams {
                #[serde(flatten)]
                file: StatFileParams,
                table: String,
            }
            let params: CountParams = parse_params(params)?;
            let file = resolve_inspect_target(&state.db, app_handle, &params.file)?;
            read_off_thread(move || sqlite_view::count(&file, &params.table)).await
        }
        "files.sqliteOpen" => {
            let params: SqliteParams = parse_params(params)?;
            let file = resolve_inspect_target(&state.db, app_handle, &params.file)?;
            read_off_thread(move || sqlite_view::open(&file, &params.selection)).await
        }
        "files.sqlitePage" => {
            let params: SqliteParams = parse_params(params)?;
            let file = resolve_inspect_target(&state.db, app_handle, &params.file)?;
            read_off_thread(move || sqlite_view::page(&file, &params.selection, params.offset, params.limit)).await
        }
        "files.readDocument" => {
            let params: StatFileParams = parse_params(params)?;
            let file = resolve_inspect_target(&state.db, app_handle, &params)?;
            read_off_thread(move || files::read_document(&file)).await
        }
        "files.recordsOpen" => {
            let params: RecordsParams = parse_params(params)?;
            let file = resolve_inspect_target(&state.db, app_handle, &params.file)?;
            read_off_thread(move || records::open(&file, params.quoted)).await
        }
        "files.recordsRead" => {
            let params: RecordsParams = parse_params(params)?;
            let file = resolve_inspect_target(&state.db, app_handle, &params.file)?;
            read_off_thread(move || records::read(&file, params.quoted, &params.rows)).await
        }
        "files.recordsFind" => {
            let params: RecordsParams = parse_params(params)?;
            let file = resolve_inspect_target(&state.db, app_handle, &params.file)?;
            read_off_thread(move || {
                records::find(&file, params.quoted, &params.query, params.level.as_deref(), params.skip)
            })
            .await
        }
        "files.inspectArchive" => {
            let params: StatFileParams = parse_params(params)?;
            let canonical = resolve_inspect_target(&state.db, app_handle, &params)?;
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
            let canonical = resolve_inspect_target(&state.db, app_handle, &target)?;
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
            let canonical = resolve_inspect_target(&state.db, app_handle, &params)?;
            let res = tokio::task::spawn_blocking(move || files::inspect_document(&canonical))
                .await
                .map_err(|e| internal_error(e.to_string()))?
                .map_err(invalid_params)?;
            to_value(res)
        }
        "files.inspectEpub" => {
            let params: StatFileParams = parse_params(params)?;
            let canonical = resolve_inspect_target(&state.db, app_handle, &params)?;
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
            let canonical = resolve_inspect_target(&state.db, app_handle, &target)?;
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
            let canonical = resolve_inspect_target(&state.db, app_handle, &params)?;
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
            let canonical = resolve_inspect_target(&state.db, app_handle, &target)?;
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
        "errors.list" => to_value(errors::report()),
        "errors.report" => {
            #[derive(Deserialize)]
            struct ReportParams {
                message: String,
                detail: String,
            }
            let params: ReportParams = parse_params(params)?;
            errors::record(errors::Source::Interface, &params.message, &params.detail);
            Ok(Value::Null)
        }
        "errors.clear" => to_value(errors::clear().map_err(internal_error)?),
        "files.readBinaryBase64" => {
            let params: StatFileParams = parse_params(params)?;
            let canonical = resolve_inspect_target(&state.db, app_handle, &params)?;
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
        "projects.getThumbnailData" => {
            let params: ThumbnailParams = parse_params(params)?;
            let db = state.db.clone();
            let project_id = params.project_id;
            let cap = clamp_thumbnail_cap(params.max_buildings);
            let res = tokio::task::spawn_blocking(move || db.get_snapshot_thumbnail(&project_id, cap))
                .await
                .map_err(|error| internal_error(error.to_string()))?;
            match res {
                Ok(thumb) => to_value(thumb),
                Err(e) => {
                    log::error!("get_snapshot_thumbnail failed: {}", e);
                    Err(internal_error(format!("thumbnail load failed: {}", e)))
                }
            }
        }
        "projects.checkStatus" => {
            let params: ProjectIdParams = parse_params(params)?;
            let project = state
                .db
                .get_project(&params.project_id)
                .map_err(internal_error)?
                .ok_or_else(|| invalid_params(format!("Project not found: {}", params.project_id)))?;
            let saved_fp = state
                .db
                .get_project_git_fingerprint(&project.id)
                .ok()
                .flatten();
            let cache = Arc::clone(&state.status_cache);
            let status = tokio::task::spawn_blocking(move || {
                check_project_status_impl(&project, saved_fp, &cache, Instant::now())
            })
            .await
            .map_err(|error| internal_error(error.to_string()))?;
            to_value(status)
        }
        "github.folder" => to_value(analysis::pipeline::repo_place::current().map_err(internal_error)?),
        "github.setFolder" => {
            let params: GithubFolderParams = parse_params(params)?;
            let folder = params.path.map(PathBuf::from);
            to_value(analysis::pipeline::repo_place::choose(&state.db, folder).map_err(invalid_params)?)
        }
        // For Auto on a GitHub project, asked every few minutes: GitHub not answering means nothing to do.
        "projects.newerCommit" => {
            let params: ProjectIdParams = parse_params(params)?;
            let project = state
                .db
                .get_project(&params.project_id)
                .map_err(internal_error)?
                .ok_or_else(|| invalid_params(format!("Project not found: {}", params.project_id)))?;
            let shown = state
                .db
                .get_project_git_fingerprint(&project.id)
                .map_err(internal_error)?
                .and_then(|fingerprint| fingerprint.head);
            let token = state.db.github_token();
            let newest = analysis::pipeline::newest_commit(&project.repo_url, token.as_deref()).await;
            to_value(newest.ok().filter(|commit| Some(commit) != shown.as_ref()))
        }
        "project.setAutoRefresh" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct SetAutoRefreshParams {
                project_id: String,
                enabled: bool,
            }
            let params: SetAutoRefreshParams = parse_params(params)?;
            if !params.enabled {
                state.project_watcher.set_target(None);
                return to_value(json!({ "enabled": false }));
            }
            let project = state
                .db
                .get_project(&params.project_id)
                .map_err(internal_error)?
                .ok_or_else(|| invalid_params(format!("Project not found: {}", params.project_id)))?;
            // Resolve `~` and relative paths the same way the status check and
            // analysis pipeline do, so a project entered as `~/code/x` arms.
            let dir = PathBuf::from(expand_local_path(project.repo_url.trim()));
            if !dir.is_dir() {
                return Err(invalid_params(
                    "Auto-refresh is only supported for local projects".into(),
                ));
            }
            let respect_gitignore = project.respect_gitignore;
            state
                .project_watcher
                .set_target_with_options(Some((project.id, dir)), respect_gitignore);
            to_value(json!({ "enabled": true }))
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
                files::to_posix(&dunce::canonicalize(&expanded).unwrap_or(expanded))
            };
            let updated = state
                .db
                .update_project_repo_url(&params.project_id, &normalized)
                .map_err(internal_error)?;
            to_value(updated)
        }
        "git.repos" => {
            let params: RepoUrlParams = parse_params(params)?;
            // A GitHub project has no folder of its own to work in.
            let Ok(root) = files::local_project_root(&state.db, &params.repo_url) else {
                return to_value(Vec::<String>::new());
            };
            let repos = tokio::task::spawn_blocking(move || git_view::repos(&root));
            to_value(repos.await.map_err(|error| internal_error(error.to_string()))?)
        }
        "git.overview" | "git.log" | "git.commitDetail" | "git.patch" | "git.stage" | "git.unstage" | "git.commit" => {
            let target: GitParams = parse_params(params.clone())?;
            let repo = files::local_project_root(&state.db, &target.repo_url)
                .and_then(|root| git_view::repo_dir(&root, &target.dir))
                .map_err(invalid_params)?;
            dispatch_git(method, &repo, params).await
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
        "github.profile" => {
            #[derive(Deserialize, Default)]
            struct ProfileParams {
                #[serde(default)]
                login: Option<String>,
            }
            let params: ProfileParams = parse_params(params).unwrap_or_default();
            let token = state.db.github_token();
            if token.is_none() && params.login.is_none() {
                return Ok(Value::Null);
            }
            let profile = analysis::github_search::fetch_profile(token.as_deref(), params.login.as_deref())
                .await
                .map_err(internal_error)?;
            to_value(profile)
        }
        // Quick look at a repo without cloning it
        "github.peek" => {
            #[derive(Deserialize)]
            struct PeekParams {
                repo: String,
            }
            let params: PeekParams = parse_params(params)?;
            let token = state.db.github_token();
            let peek = analysis::github_search::peek_repo(token.as_deref(), &params.repo)
                .await
                .map_err(invalid_params)?;
            to_value(peek)
        }
        "github.peekContents" => {
            #[derive(Deserialize)]
            struct PeekContentsParams {
                repo: String,
                #[serde(default)]
                path: String,
            }
            let params: PeekContentsParams = parse_params(params)?;
            let token = state.db.github_token();
            let contents = analysis::github_search::peek_contents(token.as_deref(), &params.repo, &params.path)
                .await
                .map_err(invalid_params)?;
            to_value(contents)
        }
        // Natural-language repository search, re-ranked by the user's words
        "github.search" => {
            #[derive(Deserialize)]
            struct SearchParams {
                query: String,
            }
            let params: SearchParams = parse_params(params)?;
            let token = state.db.github_token();
            // The configured AI model (if any) rewrites queries that find little: typos, descriptions.
            let model = translate::model_config(&state.db, None).ok();
            let result = analysis::github_search::search_repositories(token.as_deref(), &params.query, model)
                .await
                .map_err(invalid_params)?;
            to_value(result)
        }
        "github.trendingRepos" => {
            let repos = analysis::fetch_trending_repositories()
                .await
                .unwrap_or_default();
            to_value(repos)
        }
        // The full Trending section: repositories or developers for a period and language
        "github.trending" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct TrendingParams {
                kind: String,
                #[serde(default)]
                since: Option<String>,
                #[serde(default)]
                language: Option<String>,
            }
            let params: TrendingParams = parse_params(params)?;
            let since = params.since.as_deref().unwrap_or("daily");
            let language = params.language.as_deref();
            if params.kind == "developers" {
                let developers = analysis::fetch_trending_developers(since, language)
                    .await
                    .map_err(|error| internal_error(error.to_string()))?;
                to_value(developers)
            } else {
                let repos = analysis::fetch_trending(since, language)
                    .await
                    .map_err(|error| internal_error(error.to_string()))?;
                to_value(repos)
            }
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
            let router = state.db.get_setting(router::SETTING_ROUTER).ok().flatten();
            let has_router_key = provider == "router"
                && router.as_deref().is_some_and(|id| state.db.router_api_key(id).is_some());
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
            } else if provider == "router" {
                has_router_key
            } else if provider == "gateway" {
                has_gateway_key
            } else {
                direct_saved
                    && (openui::is_localhost_url(&base_url)
                        || has_direct_key
                        || openui::hermes_env_key(&base_url).is_some())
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
                "router": router,
                "hasRouterKey": has_router_key,
                "routers": router::providers(),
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
                "router" => "router",
                _ => "direct",
            };
            if provider == "router" {
                let router = params.router.as_deref().unwrap_or_default();
                router::kind(router).map_err(invalid_params)?;
                state.db.set_setting(router::SETTING_ROUTER, router).map_err(internal_error)?;
                if let Some(key) = params.api_key.as_deref().filter(|key| !key.trim().is_empty()) {
                    state.db.set_router_api_key(router, key).map_err(internal_error)?;
                }
            }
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
                } else if provider == "direct" && !key.trim().is_empty() {
                    state.db.set_direct_api_key(key).map_err(internal_error)?;
                }
            }
            Ok(json!({ "ok": true }))
        }
        "openui.discoverModels" => {
            let params: OpenUiDiscoverParams = parse_params(params)?;
            if let Some(id) = params.router.as_deref() {
                let key = params
                    .api_key
                    .filter(|s| !s.trim().is_empty())
                    .or_else(|| state.db.router_api_key(id));
                let models = router::models(id, key.as_deref()).await.map_err(internal_error)?;
                return Ok(json!({ "models": models }));
            }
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
            let params: OpenUiClearKeyParams = parse_params(params)?;
            if let Some(router) = params.router.as_deref() {
                router::kind(router).map_err(invalid_params)?;
                state.db.clear_router_api_key(router).map_err(internal_error)?;
                return Ok(json!({ "configured": false, "keySource": state.db.thesys_key_source() }));
            }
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
    analysis::pipeline::repo_cache_dir(&owner, &repo, false).ok()
}

fn git_command(repo_dir: &Path) -> tokio::process::Command {
    analysis::pipeline::process::git(repo_dir).into()
}

async fn dispatch_git(method: &str, repo: &Path, params: Value) -> Result<Value, JsonRpcError> {
    match method {
        "git.overview" => to_value(git_view::overview(repo).await.map_err(internal_error)?),
        "git.log" => {
            let params: GitLogParams = parse_params(params)?;
            let page = git_view::log(repo, params.reference.as_deref(), params.skip, params.limit).await;
            to_value(page.map_err(internal_error)?)
        }
        "git.commitDetail" => {
            let params: GitCommitParams = parse_params(params)?;
            to_value(git_view::commit_detail(repo, &params.sha).await.map_err(internal_error)?)
        }
        "git.patch" => {
            let params: GitPatchParams = parse_params(params)?;
            to_value(git_view::patch(repo, &params.source, &params.paths).await.map_err(internal_error)?)
        }
        "git.stage" => {
            let params: GitPathsParams = parse_params(params)?;
            to_value(git_view::stage(repo, params.paths.as_deref()).await.map_err(internal_error)?)
        }
        "git.unstage" => {
            let params: GitPathsParams = parse_params(params)?;
            to_value(git_view::unstage(repo, params.paths.as_deref()).await.map_err(internal_error)?)
        }
        _ => {
            let params: GitMessageParams = parse_params(params)?;
            to_value(git_view::commit(repo, &params.message).await.map_err(internal_error)?)
        }
    }
}

fn git_stdout(dir: &Path, args: &[&str]) -> Option<String> {
    let output = analysis::pipeline::process::git(dir).args(args).output().ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
    (!text.is_empty()).then_some(text)
}

/// Count status records in `git status --porcelain=v1 -z` output: rename and
/// copy records are followed by an extra NUL-separated source-path record.
fn count_status_records(bytes: &[u8]) -> usize {
    let mut count = 0;
    let mut skip_next = false;
    for record in bytes.split(|b| *b == 0) {
        if record.is_empty() {
            continue;
        }
        if skip_next {
            skip_next = false;
            continue;
        }
        if record.starts_with(b"R") || record.starts_with(b"C") {
            skip_next = true;
        }
        count += 1;
    }
    count
}

const STATUS_SCAN_SKIP: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    ".next",
    "dist",
    "build",
    "__pycache__",
    ".venv",
];

/// Walk `dir`, counting files modified after `since`, stopping at `limit`.
/// The walk mirrors what the analyzer actually indexes
/// (`collect_dir_inventory`): `.gitignore` is honored, build/vendor
/// directories are skipped, and hidden directories are skipped.
fn count_files_newer_than_with_options(
    dir: &Path,
    since: std::time::SystemTime,
    limit: usize,
    respect_gitignore: bool,
) -> usize {
    let mut builder = ignore::WalkBuilder::new(dir);
    builder
        .hidden(false)
        .git_ignore(respect_gitignore)
        .git_global(false)
        .git_exclude(respect_gitignore)
        .require_git(false)
        .parents(false)
        .follow_links(false)
        .filter_entry(|entry| {
            if entry.depth() == 0 {
                return true;
            }
            if entry.file_type().is_some_and(|ft| ft.is_dir()) {
                if let Some(name) = entry.file_name().to_str() {
                    if STATUS_SCAN_SKIP.contains(&name) || name.starts_with('.') {
                        return false;
                    }
                }
            }
            true
        });
    let mut found = 0;
    for entry in builder.build().flatten() {
        if !entry.file_type().is_some_and(|ft| ft.is_file()) {
            continue;
        }
        if entry
            .metadata()
            .ok()
            .and_then(|meta| meta.modified().ok())
            .is_some_and(|mtime| mtime > since)
        {
            found += 1;
            if found >= limit {
                break;
            }
        }
    }
    found
}

/// Lazy, change-driven staleness check. The cheapest test runs first
/// and the check stops at the first sign of change; the verdict is cached per
/// project under the saved fingerprint's `started_at`, so a stale verdict is
/// served without any git call or walk until the next completed refresh, and
/// a clean verdict is reused for `CLEAN_CACHE_TTL` so repeated window focus
/// does not rescan. The watcher's change handler flips cached verdicts
/// directly.
fn check_project_status_impl(
    project: &analysis::db::ProjectRecord,
    saved_fp: Option<analysis::pipeline::git_fingerprint::GitFingerprint>,
    cache: &StatusCache,
    now: Instant,
) -> ProjectStatusResult {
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
            Some(dunce::canonicalize(&p).unwrap_or(p))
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
            stale_check: StaleCheck::Fallback,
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
            stale_check: StaleCheck::Fallback,
        };
    };

    let resolved_path = Some(files::to_posix(&dir));

    // Tier 1: cached verdict. Keyed by the saved fingerprint's start time; a
    // completed refresh changes the key, so the entry invalidates itself.
    let key = saved_fp
        .as_ref()
        .map(|fp| fp.started_at.clone())
        .filter(|started| !started.is_empty());
    if let Some(key) = key.as_deref() {
        if let Ok(guard) = cache.lock() {
            if let Some(verdict) = guard.get(&project.id) {
                if verdict.key == key
                    && (verdict.result.stale
                        || now.duration_since(verdict.checked_at) < CLEAN_CACHE_TTL)
                {
                    let mut result = verdict.result.clone();
                    result.stale_check = StaleCheck::Cached;
                    return result;
                }
            }
        }
    }

    // One `status` call feeds both the fingerprint digest and the displayed
    // dirty count; one `rev-parse HEAD` feeds the tier comparison and display.
    let status_bytes = analysis::pipeline::process::git(&dir)
        .args(["status", "--porcelain=v1", "-z"])
        .output()
        .ok()
        .filter(|out| out.status.success())
        .map(|out| out.stdout);
    let head_now = git_stdout(&dir, &["rev-parse", "HEAD"]);
    let dirty_count = status_bytes
        .as_deref()
        .map(count_status_records)
        .unwrap_or(0);
    let branch = git_stdout(&dir, &["rev-parse", "--abbrev-ref", "HEAD"])
        .filter(|name| name != "HEAD")
        .or_else(|| git_stdout(&dir, &["symbolic-ref", "--short", "HEAD"]));
    let head_commit = head_now
        .as_ref()
        .map(|sha| sha.chars().take(7).collect::<String>());

    // Tiers 2–4 run only with a saved fingerprint and a readable git repo.
    if let (Some(saved), Some(status_bytes), Some(key)) =
        (saved_fp.as_ref(), status_bytes.as_deref(), key.as_ref())
    {
        let current = (
            head_now.clone(),
            analysis::pipeline::git_fingerprint::status_hash(status_bytes),
        );

        let (stale, reason, changed_files, tier) = if current.0 != saved.head {
            // Tier 2: one comparison decides it, no file scan.
            (
                true,
                Some("New commits since last analysis".to_string()),
                0,
                StaleCheck::HeadChanged,
            )
        } else if current.1 != saved.status_hash {
            // Tier 3: status digest differs, no file scan.
            (
                true,
                Some("Git status changed since last analysis".to_string()),
                0,
                StaleCheck::StatusChanged,
            )
        } else {
            // Tier 4: git looks unchanged; walk against the analysis *start*,
            // not completion, so an edit made while the analysis ran counts.
            let since = chrono::DateTime::parse_from_rfc3339(&saved.started_at)
                .ok()
                .map(std::time::SystemTime::from)
                .or(analyzed_sys)
                .unwrap_or(std::time::SystemTime::UNIX_EPOCH);
            let respect_gitignore = project.respect_gitignore;
            if count_files_newer_than_with_options(&dir, since, 1, respect_gitignore) > 0 {
                (
                    true,
                    Some("Files modified since last analysis".to_string()),
                    1,
                    StaleCheck::FilesChanged,
                )
            } else {
                (false, None, 0, StaleCheck::Clean)
            }
        };

        let result = ProjectStatusResult {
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
            stale_check: tier,
        };
        if let Ok(mut guard) = cache.lock() {
            guard.insert(
                project.id.clone(),
                CachedVerdict {
                    key: key.clone(),
                    result: result.clone(),
                    checked_at: now,
                },
            );
        }
        return result;
    }

    // Fallback tier: no saved fingerprint (pre-upgrade projects) or git could
    // not be read. The pre-fingerprint rule, uncached.
    let respect_gitignore = project.respect_gitignore;
    let changed_files = analyzed_sys
        .map(|since| count_files_newer_than_with_options(&dir, since, 200, respect_gitignore))
        .unwrap_or(0);
    let stale = analysis::pipeline::git_fingerprint::compute_project_staleness(
        changed_files,
        dirty_count,
        None,
        None,
    );
    let reason = if changed_files > 0 {
        let count_str = if changed_files >= 200 {
            "200+".to_string()
        } else {
            changed_files.to_string()
        };
        let noun = if changed_files == 1 { "file" } else { "files" };
        Some(format!("{count_str} {noun} modified since last analysis"))
    } else if stale && dirty_count > 0 {
        let noun = if dirty_count == 1 {
            "uncommitted change"
        } else {
            "uncommitted changes"
        };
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
        stale_check: StaleCheck::Fallback,
    }
}

#[derive(Deserialize)]
struct GithubFolderParams {
    /// None goes back to the app's own folder.
    path: Option<String>,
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
    if let Some(cached) = cached_repo_dir(repo_url).and_then(|dir| dunce::canonicalize(&dir).ok()) {
        return Ok(cached);
    }
    Err(format!("Project files are not available locally: {repo_url}"))
}

fn readable_project_root(db: &analysis::Database, repo_url: &str) -> Result<PathBuf, JsonRpcError> {
    readable_project_root_path(db, repo_url).map_err(invalid_params)
}

#[derive(Deserialize)]
struct SqliteParams {
    #[serde(flatten)]
    file: StatFileParams,
    #[serde(flatten)]
    selection: sqlite_view::Selection,
    #[serde(default)]
    offset: u64,
    #[serde(default)]
    limit: usize,
}

#[derive(Deserialize)]
struct RecordsParams {
    #[serde(flatten)]
    file: StatFileParams,
    quoted: bool,
    #[serde(default)]
    rows: Vec<u64>,
    #[serde(default)]
    query: String,
    level: Option<String>,
    #[serde(default)]
    skip: u64,
}

/// Runs a file read off the async runtime's threads; its error text is shown to the user as-is.
async fn read_off_thread<T: serde::Serialize + Send + 'static>(
    read: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<Value, JsonRpcError> {
    let read = tokio::task::spawn_blocking(read).await.map_err(|e| internal_error(e.to_string()))?;
    to_value(read.map_err(invalid_params)?)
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
        let canonical = dunce::canonicalize(path)
            .map_err(|e| invalid_params(format!("Failed to resolve {path}: {e}")))?;
        let opened_ok = app_handle
            .state::<files::OpenedFiles>()
            .is_allowed(&canonical);
        let cache_ok = canonical.starts_with(files::archive_cache_dir());
        let project_ok = !opened_ok && !cache_ok && is_path_in_known_project(db, &canonical);
        if !opened_ok && !cache_ok && !project_ok {
            return Err(invalid_params(format!("Path not opened with Agentcity: {path}")));
        }
        Ok(canonical)
    } else {
        Err(invalid_params("Provide path or (repoUrl, filePath)".into()))
    }
}

fn is_path_in_known_project(db: &analysis::Database, canonical: &Path) -> bool {
    for project in db.get_projects_by_user("local").unwrap_or_default() {
        let local = PathBuf::from(expand_local_path(&project.repo_url));
        if let Ok(root) = dunce::canonicalize(&local) {
            if canonical.starts_with(&root) {
                return true;
            }
        }
        if let Some(cached) = cached_repo_dir(&project.repo_url).and_then(|d| dunce::canonicalize(&d).ok()) {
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

    let Ok(canonical) = dunce::canonicalize(&raw_path) else {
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

    if let Some(cached_repo) = cached_repo_dir(repo_url).and_then(|dir| dunce::canonicalize(&dir).ok()) {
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
/// `agentcity file.md`), relative to `cwd`. The first argument is the program.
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
/// Hide Apple's Writing Tools button that pops up beside selected text.
/// Neither Tauri nor wry exposes `WKWebViewConfiguration.writingToolsBehavior`,
/// so its getter is replaced to answer `NSWritingToolsBehaviorNone` (-1)
/// before any webview is made. A no-op on macOS without Writing Tools.
#[cfg(target_os = "macos")]
fn disable_writing_tools() {
    use objc2::runtime::{AnyClass, Imp, Sel};
    use objc2::sel;

    extern "C-unwind" fn behavior_none(_this: *mut std::ffi::c_void, _cmd: Sel) -> isize {
        -1
    }
    let Some(class) = AnyClass::get(c"WKWebViewConfiguration") else { return };
    let selector = sel!(writingToolsBehavior);
    if class.instance_method(selector).is_none() {
        return;
    }
    // SAFETY: same signature as the method it replaces (NSInteger, self, _cmd).
    unsafe {
        let imp: Imp = std::mem::transmute(behavior_none as extern "C-unwind" fn(*mut std::ffi::c_void, Sel) -> isize);
        objc2::ffi::class_replaceMethod(class as *const AnyClass as *mut AnyClass, selector, imp, c"q@:".as_ptr());
    }
}

/// Keep the "Ask Siri" row out of the menu that opens on selected text. macOS 27 puts it on top
/// of every context menu, and AppKit has no public switch for it: `NSMenu` asks itself whether to
/// make the row, so that answer becomes no. A no-op where the question does not exist.
#[cfg(target_os = "macos")]
fn hide_ask_siri() {
    use objc2::runtime::{AnyClass, Bool, Imp, Sel};
    use objc2::sel;

    extern "C-unwind" fn no(_this: *mut std::ffi::c_void, _cmd: Sel) -> Bool {
        Bool::NO
    }
    let Some(class) = AnyClass::get(c"NSMenu") else { return };
    let Some(method) = class.instance_method(sel!(_assistantFieldShouldBeCreated)) else { return };
    // SAFETY: same signature as the method it replaces (BOOL, self, _cmd).
    unsafe {
        let imp: Imp = std::mem::transmute(no as extern "C-unwind" fn(*mut std::ffi::c_void, Sel) -> Bool);
        method.set_implementation(imp);
    }
}

/// macOS stops a window's web process when memory runs out, which leaves the window blank.
/// Loads the page again, or the first page if this one keeps stopping.
#[cfg(target_os = "macos")]
fn recover_window(webview: &tauri::Webview) {
    static LAST: Mutex<Option<Instant>> = Mutex::new(None);
    let page = webview.url().ok();
    let place = page.as_ref().map(|url| url.path().to_string()).unwrap_or_default();
    errors::record(
        errors::Source::Crash,
        "The window stopped, most likely because memory ran out, and was loaded again.",
        &place,
    );

    let again = LAST
        .lock()
        .ok()
        .and_then(|mut last| last.replace(Instant::now()))
        .is_some_and(|at| at.elapsed() < Duration::from_secs(60));
    let _ = match page {
        Some(mut url) if again => {
            url.set_path("/");
            url.set_query(None);
            webview.navigate(url)
        }
        _ => webview.reload(),
    };
}

pub fn run() {
    errors::start();
    #[cfg(target_os = "macos")]
    {
        disable_writing_tools();
        hide_ask_siri();
    }

    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.on_web_content_process_terminate(recover_window);
    let app = builder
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
            analysis::pipeline::repo_place::load(&db);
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
            let status_cache: Arc<StatusCache> = Arc::new(Mutex::new(HashMap::new()));
            let watcher_cache = Arc::clone(&status_cache);
            let watcher_handle = handle.clone();
            let on_change = Arc::new(move |project_id: String| {
                // Push, don't poll: flip the cached verdict so status checks
                // never walk the tree while the watcher runs, then notify UI.
                if let Ok(mut guard) = watcher_cache.lock() {
                    if let Some(verdict) = guard.get_mut(&project_id) {
                        verdict.result.stale = true;
                        verdict.result.stale_check = StaleCheck::FilesChanged;
                        verdict.result.reason =
                            Some("Files modified since last analysis".to_string());
                    }
                }
                let _ = watcher_handle.emit(AUTO_REFRESH_EVENT, json!({ "projectId": project_id }));
            });
            let project_watcher = project_watcher::ProjectWatcher::new(
                analysis::pipeline::git_fingerprint::status_fingerprint_in_dir,
                on_change,
            );
            app.manage(AppState {
                db,
                app_handle: handle.clone(),
                openui_streams: openui::ActiveStreams::default(),
                agent_tracker,
                ingest_server,
                project_watcher,
                status_cache,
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
        .invoke_handler(tauri::generate_handler![rpc, get_project_snapshot, get_project_network, regroup_project])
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

#[cfg(test)]
mod check_project_status_tests {
    use super::{check_project_status_impl, StaleCheck, StatusCache};
    use crate::analysis::pipeline::git_fingerprint;
    use std::collections::HashMap;
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::sync::Mutex;
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
    fn git(dir: &Path, args: &[&str]) {
        let ok = std::process::Command::new("git")
            .args(args)
            .current_dir(dir)
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
        assert!(ok, "git {args:?} failed in {}", dir.display());
    }

    fn temp_repo(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "agentcity_status_{}_{}_{}",
            tag,
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.subsec_nanos())
                .unwrap_or(0)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        git(&dir, &["init", "-q"]);
        git(&dir, &["config", "user.email", "t@t.local"]);
        git(&dir, &["config", "user.name", "Test"]);
        fs::write(dir.join("a.txt"), "hello\n").unwrap();
        git(&dir, &["add", "a.txt"]);
        git(&dir, &["commit", "-q", "--no-verify", "-m", "init"]);
        dir
    }

    fn record(dir: &Path, tag: &str) -> crate::analysis::db::ProjectRecord {
        let now = chrono::Utc::now().to_rfc3339();
        crate::analysis::db::ProjectRecord {
            id: format!("proj_{tag}_{}", std::process::id()),
            name: tag.to_string(),
            repo_url: dir.to_string_lossy().to_string(),
            visibility: "PRIVATE".to_string(),
            status: "COMPLETED".to_string(),
            file_count: 1,
            line_count: 1,
            progress: 100.0,
            progress_stage: String::new(),
            progress_message: String::new(),
            files_discovered: 1,
            files_parsed: 1,
            user_id: "local".to_string(),
            error: None,
            created_at: now.clone(),
            respect_gitignore: true,
            updated_at: now,
        }
    }

    /// Writes a file that is clearly newer than everything before it. Linux
    /// stamps files in steps of a few milliseconds, so two quick writes can
    /// carry the same time.
    fn write_later(path: PathBuf, text: &str) {
        fs::write(&path, text).unwrap();
        let later = std::time::SystemTime::now() + Duration::from_secs(1);
        fs::File::options().write(true).open(path).unwrap().set_modified(later).unwrap();
    }

    fn fresh_cache() -> StatusCache {
        Mutex::new(HashMap::new())
    }

    #[test]
    fn check_project_status_dirty_tree_is_not_stale_after_refresh() {
        // The shipped regression: uncommitted edits must not read as stale
        // right after `analysis.refresh`, because the fingerprint captured at
        // analysis start already includes them.
        let dir = temp_repo("dirty_ok");
        fs::write(dir.join("a.txt"), "edited\n").unwrap();
        let saved = git_fingerprint::capture(&dir).expect("capture");
        let project = record(&dir, "dirty_ok");

        let result = check_project_status_impl(&project, Some(saved), &fresh_cache(), Instant::now());
        assert!(!result.stale, "dirty tree after refresh must not be stale: {:?}", result.reason);
        assert_eq!(result.stale_check, StaleCheck::Clean);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn check_project_status_edit_after_fingerprint_reports_files_changed() {
        // A rewrite with identical content leaves HEAD and the status digest
        // unchanged (git compares contents), but the mtime is newer than the
        // analysis start: only tier 4's walk can see it.
        let dir = temp_repo("files");
        let saved = git_fingerprint::capture(&dir).expect("capture");

        write_later(dir.join("a.txt"), "hello\n");
        let project = record(&dir, "files");

        let result = check_project_status_impl(&project, Some(saved), &fresh_cache(), Instant::now());
        assert!(result.stale);
        assert_eq!(result.stale_check, StaleCheck::FilesChanged);
        assert_eq!(result.changed_files, 1, "walk stops at the first newer file");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn check_project_status_edit_to_gitignored_file_is_not_files_changed() {
        // Mirror of `collect_dir_inventory`, which now honors `.gitignore`:
        // gitignored files are excluded from the snapshot, so edits to them
        // must not mark the project stale.
        let dir = temp_repo("ignored_edit");
        fs::write(dir.join(".gitignore"), "ignored.txt\n").unwrap();
        git(&dir, &["add", ".gitignore"]);
        git(&dir, &["commit", "-q", "--no-verify", "-m", "ignore"]);
        let saved = git_fingerprint::capture(&dir).expect("capture");
        write_later(dir.join("ignored.txt"), "x\n");
        let project = record(&dir, "ignored_edit");

        let result = check_project_status_impl(&project, Some(saved), &fresh_cache(), Instant::now());
        assert!(!result.stale, "edit to gitignored file must not be stale: {:?}", result.reason);
        assert_eq!(result.stale_check, StaleCheck::Clean);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn check_project_status_edit_inside_hidden_dir_is_not_files_changed() {
        // Mirror image: files inside hidden directories are never parsed
        // by the analyzer (`in_hidden_dir`), so an mtime-only rewrite
        // there (same content, HEAD/status unchanged) is not a change.
        let dir = temp_repo("hidden_edit");
        fs::create_dir_all(dir.join(".hidden")).unwrap();
        fs::write(dir.join(".hidden/keep.txt"), "x\n").unwrap();
        git(&dir, &["add", ".hidden/keep.txt"]);
        git(&dir, &["commit", "-q", "--no-verify", "-m", "hidden"]);
        let saved = git_fingerprint::capture(&dir).expect("capture");
        write_later(dir.join(".hidden/keep.rs"), "fn main() {}\n");
        // Remove again so git status stays clean; only mtimes could differ.
        fs::remove_file(dir.join(".hidden/keep.rs")).unwrap();
        write_later(dir.join(".hidden/keep.txt"), "x\n");
        let project = record(&dir, "hidden_edit");

        let result = check_project_status_impl(&project, Some(saved), &fresh_cache(), Instant::now());
        assert!(!result.stale, "hidden-dir rewrite must not read stale: {:?}", result.reason);
        assert_eq!(result.stale_check, StaleCheck::Clean);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn check_project_status_new_commit_decides_before_walk() {
        let dir = temp_repo("head");
        let saved = git_fingerprint::capture(&dir).expect("capture");
        fs::write(dir.join("b.txt"), "new\n").unwrap();
        git(&dir, &["add", "b.txt"]);
        git(&dir, &["commit", "-q", "--no-verify", "-m", "second"]);
        let project = record(&dir, "head");

        let result = check_project_status_impl(&project, Some(saved), &fresh_cache(), Instant::now());
        assert!(result.stale);
        assert_eq!(result.stale_check, StaleCheck::HeadChanged);
        assert_eq!(result.reason.as_deref(), Some("New commits since last analysis"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn check_project_status_new_untracked_file_decides_status_changed() {
        let dir = temp_repo("status");
        let saved = git_fingerprint::capture(&dir).expect("capture");
        fs::write(dir.join("loose.txt"), "untracked\n").unwrap();
        let project = record(&dir, "status");

        let result = check_project_status_impl(&project, Some(saved), &fresh_cache(), Instant::now());
        assert!(result.stale);
        assert_eq!(result.stale_check, StaleCheck::StatusChanged);
        assert_eq!(
            result.reason.as_deref(),
            Some("Git status changed since last analysis")
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn check_project_status_stale_verdict_is_cached_until_new_fingerprint() {
        let dir = temp_repo("cached");
        let saved = git_fingerprint::capture(&dir).expect("capture");
        fs::write(dir.join("loose.txt"), "untracked\n").unwrap();
        let project = record(&dir, "cached");
        let cache = fresh_cache();

        let first = check_project_status_impl(&project, Some(saved.clone()), &cache, Instant::now());
        assert_eq!(first.stale_check, StaleCheck::StatusChanged);

        // Revert the change; the stale verdict is still served, no scanning.
        fs::remove_file(dir.join("loose.txt")).unwrap();
        let second = check_project_status_impl(&project, Some(saved.clone()), &cache, Instant::now());
        assert!(second.stale);
        assert_eq!(second.stale_check, StaleCheck::Cached);

        // A new refresh (new fingerprint key) resets the cache by itself.
        let saved2 = git_fingerprint::capture(&dir).expect("capture2");
        assert_ne!(saved.started_at, saved2.started_at);
        let third = check_project_status_impl(&project, Some(saved2), &cache, Instant::now());
        assert!(!third.stale);
        assert_eq!(third.stale_check, StaleCheck::Clean);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn check_project_status_clean_verdict_reuses_ttl_then_recomputes() {
        let dir = temp_repo("ttl");
        let saved = git_fingerprint::capture(&dir).expect("capture");
        let project = record(&dir, "ttl");
        let cache = fresh_cache();
        let t0 = Instant::now();

        let first = check_project_status_impl(&project, Some(saved.clone()), &cache, t0);
        assert_eq!(first.stale_check, StaleCheck::Clean);
        let within = check_project_status_impl(
            &project,
            Some(saved.clone()),
            &cache,
            t0 + Duration::from_secs(1),
        );
        assert_eq!(within.stale_check, StaleCheck::Cached, "clean verdict reused < 5s");
        let after = check_project_status_impl(
            &project,
            Some(saved),
            &cache,
            t0 + Duration::from_secs(6),
        );
        assert_eq!(after.stale_check, StaleCheck::Clean, "recomputed past the TTL");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn check_project_status_without_saved_fingerprint_uses_fallback_rule() {
        let dir = temp_repo("fallback");
        fs::write(dir.join("a.txt"), "edited\n").unwrap();
        let project = record(&dir, "fallback");

        let result = check_project_status_impl(&project, None, &fresh_cache(), Instant::now());
        assert!(result.stale, "dirty tree + no fingerprint → old rule says stale");
        assert_eq!(result.stale_check, StaleCheck::Fallback);
        assert!(result
            .reason
            .as_deref()
            .is_some_and(|r| r.contains("working tree")));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn snapshot_rpc_caps_thumbnail_and_returns_none_for_missing_project() {
        use crate::analysis::Database;
        use crate::{clamp_thumbnail_cap, DEFAULT_THUMBNAIL_BUILDINGS};

        assert_eq!(clamp_thumbnail_cap(None), DEFAULT_THUMBNAIL_BUILDINGS);
        assert_eq!(clamp_thumbnail_cap(Some(100)), 100);
        assert_eq!(clamp_thumbnail_cap(Some(50_000)), DEFAULT_THUMBNAIL_BUILDINGS);
        assert_eq!(clamp_thumbnail_cap(Some(0)), 0);

        let db = Database::new_in_memory().expect("in-memory db");
        assert!(db.get_snapshot_network_json("missing").unwrap().is_none());
        assert!(db
            .get_snapshot_thumbnail("missing", clamp_thumbnail_cap(None))
            .unwrap()
            .is_none());
    }
}

#[cfg(all(test, target_os = "macos"))]
mod menu_tests {
    use objc2::runtime::{AnyClass, Bool, Sel};
    use objc2::sel;

    #[test]
    fn menus_have_no_ask_siri_row() {
        super::hide_ask_siri();
        let class = AnyClass::get(c"NSMenu").expect("AppKit is loaded");
        let selector = sel!(_assistantFieldShouldBeCreated);
        // macOS before 27 does not have the row
        let Some(method) = class.instance_method(selector) else { return };
        // SAFETY: the replacement reads neither of its arguments.
        let answer = unsafe {
            std::mem::transmute::<objc2::runtime::Imp, extern "C-unwind" fn(*mut std::ffi::c_void, Sel) -> Bool>(method.implementation())
        };
        assert!(!answer(std::ptr::null_mut(), selector).as_bool());
    }
}
