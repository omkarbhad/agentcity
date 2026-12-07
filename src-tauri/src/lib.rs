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

pub struct AppState {
    db: analysis::Database,
    app_handle: AppHandle,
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
            let parsed = parse_files(&params.files, None);
            to_value(analysis::AnalyzeResult {
                success: true,
                project_id: None,
                snapshot: Some(create_snapshot(parsed, vec![])),
                error: None,
            })
        }
        "analysis.parseFile" => {
            let params: ParseFileParams = parse_params(params)?;
            let mut parser = AnalysisParser::new();
            to_value(parser.parse_file(&params.path, &params.content))
        }
        "analysis.recomputeSnapshot" => {
            let params: RecomputeSnapshotParams = parse_params(params)?;
            to_value(recompute_snapshot(
                params.snapshot,
                params.hidden_paths,
                params.hidden_extensions,
                params.layout_mode,
            ))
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
        "files.rename" => {
            let params: FileRenameParams = parse_params(params)?;
            let root = files::local_project_root(&state.db, &params.repo_url).map_err(invalid_params)?;
            files::rename(&root, &params.from_path, &params.to_path).map_err(invalid_params)?;
            Ok(Value::Null)
        }
        "agents.activity" => {
            let params: RepoUrlParams = parse_params(params)?;
            let root = files::local_project_root(&state.db, &params.repo_url).map_err(invalid_params)?;
            // Reads transcripts and runs git: keep it off the async runtime's threads
            let activity = tokio::task::spawn_blocking(move || agents::activity(&root))
                .await
                .map_err(|error| internal_error(error.to_string()))?;
            to_value(activity)
        }
        // Single files opened from the OS (see `files::OpenedFiles`)
        "files.takeOpened" => to_value(app_handle.state::<files::OpenedFiles>().take_pending()),
        "files.readOpened" => {
            let params: OpenedFileParams = parse_params(params)?;
            let opened = app_handle.state::<files::OpenedFiles>();
            to_value(opened.read(&params.path).map_err(invalid_params)?)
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
        "files.capabilities" => {
            let params: RepoUrlParams = parse_params(params)?;
            Ok(match files::local_project_root(&state.db, &params.repo_url) {
                Ok(_) => json!({ "editable": true, "reason": null }),
                Err(reason) => json!({ "editable": false, "reason": reason }),
            })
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
            match state.db.get_snapshot(&params.project_id) {
                Ok(snap) => to_value(snap),
                Err(e) => {
                    log::error!(
                        "get_snapshot failed for project {}: {}",
                        params.project_id, e
                    );
                    Err(internal_error(format!("snapshot load failed: {}", e)))
                }
            }
        }
        "projects.getParsedFiles" => {
            let params: ProjectIdParams = parse_params(params)?;
            to_value(state.db.get_parsed_files(&params.project_id).ok().flatten())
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
        .manage(files::OpenedFiles::default())
        .setup(|app| {
            let db = analysis::Database::new()?;
            match db.reap_interrupted_jobs() {
                Ok(0) => {}
                Ok(n) => log::warn!("Marked {n} interrupted analyses as failed"),
                Err(error) => log::warn!("Could not reap interrupted jobs: {error}"),
            }
            let handle = app.handle().clone();
            app.manage(AppState { db, app_handle: handle.clone() });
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
