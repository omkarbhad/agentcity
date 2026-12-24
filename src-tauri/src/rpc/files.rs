//! Files, folders and the viewers that open them.

use std::path::PathBuf;

use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use crate::{analysis, AppState, expand_local_path, files, inspect_ml, is_path_in_known_project, open_files, readable_project_root_path, records, search, sqlite_view};
use super::{SourceFileParams, RepoUrlParams, JsonRpcError, parse_params, to_value, invalid_params, internal_error, unknown_method};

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

pub(super) async fn dispatch(state: &AppState, method: &str, params: Value) -> Result<Value, JsonRpcError> {
    let app_handle = &state.app_handle;
    match method {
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
        "files.readBinaryBase64" => {
            let params: StatFileParams = parse_params(params)?;
            let canonical = resolve_inspect_target(&state.db, app_handle, &params)?;
            let b64 = tokio::task::spawn_blocking(move || files::read_binary_base64(&canonical))
                .await
                .map_err(|e| internal_error(e.to_string()))?
                .map_err(invalid_params)?;
            to_value(b64)
        }
        _ => Err(unknown_method(method)),
    }
}

fn readable_project_root(db: &analysis::Database, repo_url: &str) -> Result<PathBuf, JsonRpcError> {
    readable_project_root_path(db, repo_url).map_err(invalid_params)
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
