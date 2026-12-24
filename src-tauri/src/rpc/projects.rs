//! Saved projects and whether they are up to date.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Instant;

use serde::Deserialize;
use serde_json::{json, Value};

use crate::{analysis, AppState, check_project_status_impl, expand_local_path, files};
use super::{IdParams, ProjectIdParams, JsonRpcError, parse_params, to_value, invalid_params, internal_error, unknown_method};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateProjectPathParams {
    project_id: String,
    repo_url: String,
}

const DEFAULT_THUMBNAIL_BUILDINGS: usize = 2400;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ThumbnailParams {
    project_id: String,
    #[serde(default)]
    max_buildings: Option<usize>,
}

pub(super) async fn dispatch(state: &AppState, method: &str, params: Value) -> Result<Value, JsonRpcError> {
    match method {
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
        _ => Err(unknown_method(method)),
    }
}

fn clamp_thumbnail_cap(max_buildings: Option<usize>) -> usize {
    max_buildings
        .unwrap_or(DEFAULT_THUMBNAIL_BUILDINGS)
        .min(DEFAULT_THUMBNAIL_BUILDINGS)
}

#[cfg(test)]
mod tests {
    use super::{clamp_thumbnail_cap, DEFAULT_THUMBNAIL_BUILDINGS};
    use crate::analysis::Database;

    #[test]
    fn snapshot_rpc_caps_thumbnail_and_returns_none_for_missing_project() {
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
