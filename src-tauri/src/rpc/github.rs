//! The user's GitHub account and repositories.

use std::path::PathBuf;

use serde::Deserialize;
use serde_json::{json, Value};

use crate::{analysis, AppState, translate};
use super::{JsonRpcError, parse_params, to_value, invalid_params, internal_error, unknown_method};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RepoListParams {
    #[serde(default = "default_repo_visibility")]
    visibility: String,
    #[serde(default = "default_page")]
    page: usize,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeviceCodeParams {
    device_code: String,
}

#[derive(Deserialize)]
struct GithubFolderParams {
    /// None goes back to the app's own folder.
    path: Option<String>,
}

fn default_repo_visibility() -> String {
    "all".to_string()
}

fn default_page() -> usize {
    1
}

pub(super) async fn dispatch(state: &AppState, method: &str, params: Value) -> Result<Value, JsonRpcError> {
    match method {
        "github.folder" => to_value(analysis::pipeline::repo_place::current().map_err(internal_error)?),
        "github.setFolder" => {
            let params: GithubFolderParams = parse_params(params)?;
            let folder = params.path.map(PathBuf::from);
            to_value(analysis::pipeline::repo_place::choose(&state.db, folder).map_err(invalid_params)?)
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
        _ => Err(unknown_method(method)),
    }
}
