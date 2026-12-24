//! The Git view of a project.

use std::path::Path;

use serde::Deserialize;
use serde_json::Value;

use crate::{AppState, files, git_view};
use super::{RepoUrlParams, JsonRpcError, parse_params, to_value, invalid_params, internal_error, unknown_method};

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

pub(super) async fn dispatch(state: &AppState, method: &str, params: Value) -> Result<Value, JsonRpcError> {
    match method {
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
        _ => Err(unknown_method(method)),
    }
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
