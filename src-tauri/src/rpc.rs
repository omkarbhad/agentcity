//! Every request from the window: `namespace.action`, answered by the file of its namespace.

use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::State;

use crate::AppState;

mod agents;
mod analysis;
mod errors;
mod files;
mod git;
mod github;
mod openui;
mod projects;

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
pub(crate) struct JsonRpcResponse {
    jsonrpc: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<JsonRpcError>,
    id: Value,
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
struct SourceFileParams {
    repo_url: String,
    file_path: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RepoUrlParams {
    repo_url: String,
}

/// A request that takes longer than this is worth a line in the log.
const SLOW_REQUEST: Duration = Duration::from_secs(1);

#[tauri::command]
pub(crate) async fn rpc(state: State<'_, AppState>, request: Value) -> Result<JsonRpcResponse, String> {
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
    let answer = dispatch(&state, &parsed.method, parsed.params).await;
    let took = started.elapsed();
    // Only the name: the parameters can hold keys and file contents.
    let level = if took > SLOW_REQUEST { log::Level::Info } else { log::Level::Debug };
    log::log!(level, "{} took {took:.1?}", parsed.method);

    let response = match answer {
        Ok(result) => rpc_result(parsed.id, result),
        Err(error) => {
            if error.message != crate::turns::SUPERSEDED {
                crate::errors::record(crate::errors::Source::Request, &error.message, &parsed.method);
            }
            rpc_error(parsed.id, error.code, error.message)
        }
    };

    Ok(response)
}

async fn dispatch(state: &AppState, method: &str, params: Value) -> Result<Value, JsonRpcError> {
    match method.split('.').next().unwrap_or_default() {
        "agents" => agents::dispatch(state, method, params).await,
        "analysis" => analysis::dispatch(state, method, params).await,
        "errors" => errors::dispatch(method, params).await,
        "files" => files::dispatch(state, method, params).await,
        "git" => git::dispatch(state, method, params).await,
        "github" | "user" => github::dispatch(state, method, params).await,
        "openui" | "markdown" | "speech" => openui::dispatch(state, method, params).await,
        "project" | "projects" => projects::dispatch(state, method, params).await,
        _ => Err(unknown_method(method)),
    }
}

fn unknown_method(method: &str) -> JsonRpcError {
    JsonRpcError {
        code: -32601,
        message: format!("Method not found: {method}"),
    }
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
