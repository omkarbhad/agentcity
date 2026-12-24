//! Cody, and the other requests that go to a model.

use serde::Deserialize;
use serde_json::{json, Value};

use crate::{AppState, openui, openui_trace, router, speech, translate};
use super::{ProjectIdParams, JsonRpcError, parse_params, to_value, invalid_params, internal_error, unknown_method};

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

pub(super) async fn dispatch(state: &AppState, method: &str, params: Value) -> Result<Value, JsonRpcError> {
    let app_handle = &state.app_handle;
    match method {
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
        _ => Err(unknown_method(method)),
    }
}
