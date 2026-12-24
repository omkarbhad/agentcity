//! Reading code into a city.

use std::path::PathBuf;

use agentcity_core::{create_snapshot, parse_files, AnalysisParser};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{analysis, AppState, cached_repo_dir, expand_local_path, files};
use super::{SourceFileParams, JsonRpcError, parse_params, to_value, invalid_params, internal_error, unknown_method};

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
struct RefreshAnalysisParams {
    project_id: String,
    #[serde(default)]
    respect_gitignore: Option<bool>,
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

pub(super) async fn dispatch(state: &AppState, method: &str, params: Value) -> Result<Value, JsonRpcError> {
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
        _ => Err(unknown_method(method)),
    }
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
