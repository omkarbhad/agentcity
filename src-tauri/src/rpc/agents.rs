//! Coding agents: what they did, their profiles and hooks.

use std::path::PathBuf;

use serde::Deserialize;
use serde_json::Value;

use crate::{agents, AppState, files};
use super::{IdParams, RepoUrlParams, JsonRpcError, parse_params, to_value, invalid_params, internal_error, unknown_method};

pub(super) async fn dispatch(state: &AppState, method: &str, params: Value) -> Result<Value, JsonRpcError> {
    let app_handle = &state.app_handle;
    match method {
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
        _ => Err(unknown_method(method)),
    }
}
