//! Cody's "Another provider": every model provider the `genai` library can reach with one key.
//!
//! The rest of the app speaks the OpenAI chat format. This module translates one request into
//! the provider's own format and its answer back.

use std::time::{Duration, Instant};

use futures_util::StreamExt;
use genai::adapter::AdapterKind;
use genai::chat::{
    ChatMessage, ChatOptions, ChatRequest, ChatStreamEvent, MessageContent, ReasoningEffort, Tool,
    ToolCall, ToolChoice, ToolResponse,
};
use genai::resolver::{AuthData, Endpoint, ServiceTargetResolver};
use genai::{Client, ModelIden, ServiceTarget};
use serde::Serialize;
use serde_json::Value;

use crate::analysis::Database;
use crate::openui::{self, PendingToolCall, Round, RoundError};

pub const SETTING_ROUTER: &str = "openui_router";
/// Models that think first can be silent for minutes.
pub(crate) const SILENCE_LIMIT: Duration = Duration::from_secs(180);
/// An assistant message as the provider sent it, with the signatures some require back during
/// the same turn. Kept beside the OpenAI form while the turn runs, and never saved.
pub const NATIVE: &str = "native";

const MAKERS: &str = "Makers of models";
const HOSTS: &str = "Hosts of open models";
const GATEWAYS: &str = "Many providers with one key";

/// Not listed: Vertex, which needs more than a key; Ollama and oMLX, which "Your own server"
/// covers; and the second formats of OpenAI and Gemini, chosen by model in `model_iden`.
const PROVIDERS: &[(AdapterKind, &str, &str)] = &[
    (AdapterKind::OpenAI, "OpenAI", MAKERS),
    (AdapterKind::Anthropic, "Anthropic", MAKERS),
    (AdapterKind::Gemini, "Google Gemini", MAKERS),
    (AdapterKind::Xai, "xAI", MAKERS),
    (AdapterKind::Mistral, "Mistral", MAKERS),
    (AdapterKind::DeepSeek, "DeepSeek", MAKERS),
    (AdapterKind::Cohere, "Cohere", MAKERS),
    (AdapterKind::Kimi, "Kimi", MAKERS),
    (AdapterKind::Moonshot, "Moonshot (China)", MAKERS),
    (AdapterKind::Zai, "Z.ai", MAKERS),
    (AdapterKind::BigModel, "BigModel (China)", MAKERS),
    (AdapterKind::MiniMax, "MiniMax", MAKERS),
    (AdapterKind::Mimo, "Xiaomi MiMo", MAKERS),
    (AdapterKind::QwenCloud, "Alibaba Model Studio", MAKERS),
    (AdapterKind::Aliyun, "Alibaba Model Studio (China)", MAKERS),
    (AdapterKind::Baidu, "Baidu Qianfan", MAKERS),
    (AdapterKind::Groq, "Groq", HOSTS),
    (AdapterKind::Together, "Together AI", HOSTS),
    (AdapterKind::Fireworks, "Fireworks AI", HOSTS),
    (AdapterKind::Nebius, "Nebius", HOSTS),
    (AdapterKind::OllamaCloud, "Ollama Cloud", HOSTS),
    (AdapterKind::Heabsy, "Heabsy", HOSTS),
    (AdapterKind::Runcrate, "Runcrate", HOSTS),
    (AdapterKind::CloudGpu, "CloudGPU", HOSTS),
    (AdapterKind::Morse, "Morse", HOSTS),
    (AdapterKind::OpenRouter, "OpenRouter", GATEWAYS),
    (AdapterKind::BedrockApi, "Amazon Bedrock", GATEWAYS),
    (AdapterKind::GithubCopilot, "GitHub Models", GATEWAYS),
    (AdapterKind::OpenCodeGo, "OpenCode Go", GATEWAYS),
    (AdapterKind::Requesty, "Requesty", GATEWAYS),
    (AdapterKind::Aihubmix, "AIHubMix", GATEWAYS),
    (AdapterKind::AtlasCloud, "Atlas Cloud", GATEWAYS),
    (AdapterKind::ApiRoute, "API Route", GATEWAYS),
    (AdapterKind::Cheapaimodel, "cheapaimodel", GATEWAYS),
    (AdapterKind::StandardCompute, "Standard Compute", GATEWAYS),
    (AdapterKind::UberLlm, "UberLLM", GATEWAYS),
    (AdapterKind::Llmtr, "LLMTR", GATEWAYS),
];

#[derive(Debug, Serialize)]
pub struct Provider {
    id: &'static str,
    label: &'static str,
    group: &'static str,
}

pub fn providers() -> Vec<Provider> {
    PROVIDERS
        .iter()
        .map(|&(kind, label, group)| Provider { id: kind.as_lower_str(), label, group })
        .collect()
}

pub fn kind(id: &str) -> Result<AdapterKind, String> {
    PROVIDERS
        .iter()
        .find(|(kind, ..)| kind.as_lower_str() == id)
        .map(|(kind, ..)| *kind)
        .ok_or_else(|| "Choose a provider in Settings, Cody.".to_string())
}

/// OpenAI and Gemini answer their newest models in a second format.
fn model_iden(kind: AdapterKind, model: &str) -> ModelIden {
    let kind = match (kind, AdapterKind::from_model(model)) {
        (AdapterKind::OpenAI, Ok(AdapterKind::OpenAIResp)) => AdapterKind::OpenAIResp,
        (AdapterKind::Gemini, Ok(AdapterKind::GeminiIx)) => AdapterKind::GeminiIx,
        _ => kind,
    };
    ModelIden::new(kind, model.to_string())
}

/// A client that only knows this key: without it `genai` would look for one in the environment.
fn client(key: &str, endpoint: Option<String>) -> Result<Client, String> {
    let auth = AuthData::from_single(key.to_string());
    Client::builder()
        .with_service_target_resolver(ServiceTargetResolver::from_resolver_fn(
            move |mut target: ServiceTarget| -> Result<ServiceTarget, genai::resolver::Error> {
                target.auth = auth.clone();
                if let Some(endpoint) = &endpoint {
                    target.endpoint = Endpoint::from_owned(endpoint.clone());
                }
                Ok(target)
            },
        ))
        .build()
        .map_err(|e| e.to_string())
}

pub async fn models(id: &str, key: Option<&str>) -> Result<Vec<String>, String> {
    let kind = kind(id)?;
    let key = key.map(openui::sanitize_api_key).filter(|key| !key.is_empty()).ok_or("Paste a key first.")?;
    let asked = client(&key, None)?;
    let names = asked.all_model_names(kind, AuthData::from_single(key));
    let mut names = tokio::time::timeout(Duration::from_secs(20), names)
        .await
        .map_err(|_| "The provider did not answer.".to_string())?
        .map_err(|e| describe(e).1)?;
    names.sort();
    Ok(names)
}

/// A provider, a model and the key for it.
pub struct Route {
    client: Client,
    model: ModelIden,
}

impl Route {
    /// The provider chosen in the settings, with `model` instead of the saved one if given.
    pub fn from_settings(db: &Database, model: Option<&str>) -> Result<Self, String> {
        let saved = |key| db.get_setting(key).ok().flatten().filter(|s| !s.trim().is_empty());
        let id = saved(SETTING_ROUTER).unwrap_or_default();
        let kind = kind(&id)?;
        let model = model
            .map(str::to_string)
            .or_else(|| saved(openui::SETTING_MODEL))
            .ok_or("Choose a model in Settings, Cody.")?;
        let key = db
            .router_api_key(&id)
            .map(|key| openui::sanitize_api_key(&key))
            .filter(|key| !key.is_empty())
            .ok_or("This provider needs a key. Add one in Settings, Cody.")?;
        Ok(Self { client: client(&key, None)?, model: model_iden(kind, model.trim()) })
    }

    pub fn name(&self) -> &str {
        &self.model.model_name
    }

    pub fn provider(&self) -> &'static str {
        self.model.adapter_kind.as_lower_str()
    }

    fn options(&self) -> ChatOptions {
        use AdapterKind::*;
        let options = ChatOptions::default();
        // `genai` reads an ending like "-max" as how hard to think and cuts it off, although it is
        // part of names like "qwen3-max". A thinking budget keeps the name whole, and providers
        // with the OpenAI format are not sent it.
        let own_format = matches!(
            self.model.adapter_kind,
            Anthropic | MiniMax | Gemini | GeminiIx | Cohere | OllamaCloud | BedrockApi
        );
        if !own_format && ReasoningEffort::from_model_name(self.name()).0.is_some() {
            return options.with_reasoning_effort(ReasoningEffort::Budget(0));
        }
        options
    }

    /// One answer in one piece, for translation and search.
    pub async fn complete(&self, system: &str, user: &str) -> Result<String, (String, Option<u16>)> {
        let request = ChatRequest::from_system(system).append_message(ChatMessage::user(user));
        let answer = self
            .client
            .exec_chat(self.model.clone(), request, Some(&self.options()))
            .await
            .map_err(|e| {
                let (_, message, status) = describe(e);
                (message, status)
            })?;
        answer.into_first_text().ok_or_else(|| ("The model returned no text.".to_string(), None))
    }

    /// One round of Cody's conversation: the text as it arrives, and the tools the model asks for.
    pub(crate) async fn round(
        &self,
        conversation: &[Value],
        tools: Option<&Value>,
        may_call: bool,
        mut on_text: impl FnMut(&str),
    ) -> Result<Round, RoundError> {
        let mut options = self
            .options()
            .with_capture_usage(true)
            .with_capture_content(true)
            .with_capture_tool_calls(true)
            // For OpenAI this would ask for summaries, which only verified organisations may read.
            .with_capture_reasoning_content(self.model.adapter_kind != AdapterKind::OpenAIResp);
        let mut request = ChatRequest::new(to_messages(conversation));
        if let Some(tools) = tools {
            request = request.with_tools(to_tools(tools));
            if !may_call {
                options = options.with_tool_choice(ToolChoice::None);
            }
        }

        let started = Instant::now();
        let failed = |e: genai::Error| {
            let (kind, message, status) = describe(e);
            RoundError::Failed { kind, message, status }
        };
        let silent = |_| RoundError::Failed {
            kind: "timeout".to_string(),
            message: format!("The model was silent for {} minutes.", SILENCE_LIMIT.as_secs() / 60),
            status: None,
        };
        let opening = self.client.exec_chat_stream(self.model.clone(), request, Some(&options));
        let mut stream =
            tokio::time::timeout(SILENCE_LIMIT, opening).await.map_err(silent)?.map_err(failed)?.stream;

        let mut round = Round::default();
        while let Some(event) = tokio::time::timeout(SILENCE_LIMIT, stream.next()).await.map_err(silent)? {
            match event.map_err(failed)? {
                ChatStreamEvent::Chunk(chunk) => {
                    round.saw_token(started);
                    round.content.push_str(&chunk.content);
                    on_text(&chunk.content);
                }
                ChatStreamEvent::ReasoningChunk(chunk) => {
                    round.saw_token(started);
                    round.reasoning_chars += chunk.content.len();
                }
                ChatStreamEvent::End(end) => {
                    round.usage = end.captured_usage.as_ref().and_then(|u| serde_json::to_value(u).ok());
                    round.tool_calls =
                        end.captured_tool_calls().unwrap_or_default().into_iter().map(pending).collect();
                    round.native =
                        end.into_assistant_message_for_tool_use().and_then(|m| serde_json::to_value(m).ok());
                }
                _ => {}
            }
        }
        Ok(round)
    }
}

fn pending(call: &ToolCall) -> PendingToolCall {
    PendingToolCall {
        id: call.call_id.clone(),
        name: call.fn_name.clone(),
        arguments: match &call.fn_arguments {
            Value::String(text) => text.clone(),
            other => other.to_string(),
        },
        extra_content: None,
    }
}

fn to_tools(declarations: &Value) -> Vec<Tool> {
    let functions = declarations.as_array().into_iter().flatten().filter_map(|tool| tool.get("function"));
    functions
        .map(|f| {
            Tool::new(f["name"].as_str().unwrap_or_default())
                .with_description(f["description"].as_str().unwrap_or_default())
                .with_schema(f["parameters"].clone())
        })
        .collect()
}

/// The OpenAI messages of a conversation as `genai` has them. Results that follow each other
/// become one message: Anthropic wants all answers to a round of calls together.
fn to_messages(conversation: &[Value]) -> Vec<ChatMessage> {
    let mut messages = Vec::with_capacity(conversation.len());
    let mut results: Vec<ToolResponse> = Vec::new();
    // Some providers want the tool's name with its result; OpenAI's format only has the id.
    let mut names = std::collections::HashMap::new();
    for message in conversation {
        let text = message["content"].as_str().unwrap_or_default();
        if message["role"] == "tool" {
            let id = message["tool_call_id"].as_str().unwrap_or_default();
            let mut result = ToolResponse::new(id, text);
            if let Some(name) = names.get(id) {
                result = result.with_fn_name(*name);
            }
            results.push(result);
            continue;
        }
        if !results.is_empty() {
            messages.push(ChatMessage::tool(MessageContent::from_tool_responses(std::mem::take(&mut results))));
        }
        let calls = message["tool_calls"].as_array().map(Vec::as_slice).unwrap_or_default();
        for call in calls {
            let name = call["function"]["name"].as_str().unwrap_or_default();
            names.insert(call["id"].as_str().unwrap_or_default(), name);
        }
        let native = message.get(NATIVE).and_then(|m| serde_json::from_value::<ChatMessage>(m.clone()).ok());
        messages.push(match (message["role"].as_str(), native) {
            (_, Some(native)) => native,
            (Some("system"), _) => ChatMessage::system(text),
            (Some("assistant"), _) => {
                let calls = calls.iter().map(|call| {
                    let arguments = call["function"]["arguments"].as_str().unwrap_or_default();
                    ToolCall {
                        call_id: call["id"].as_str().unwrap_or_default().to_string(),
                        fn_name: call["function"]["name"].as_str().unwrap_or_default().to_string(),
                        fn_arguments: serde_json::from_str(arguments).unwrap_or_else(|_| serde_json::json!({})),
                        thought_signatures: None,
                    }
                });
                let mut content = if text.is_empty() { MessageContent::default() } else { MessageContent::from_text(text) };
                for call in calls {
                    content.push(call);
                }
                ChatMessage::assistant(content)
            }
            _ => ChatMessage::user(text),
        });
    }
    if !results.is_empty() {
        messages.push(ChatMessage::tool(MessageContent::from_tool_responses(results)));
    }
    messages
}

/// The kind of a failure, the provider's own words about it without the request that `genai`
/// prints around them, and the HTTP status.
fn describe(error: genai::Error) -> (String, String, Option<u16>) {
    use genai::webc::Error as Web;
    let refused = |body: &str, status: u16| {
        let (kind, message) = openui::parse_gateway_error(body, status);
        (kind, message, Some(status).filter(|&status| status > 0))
    };
    let failed = |kind: &str, message: String| (kind.to_string(), message, None);
    match error {
        genai::Error::WebModelCall { webc_error, .. } | genai::Error::WebAdapterCall { webc_error, .. } => {
            match webc_error {
                Web::ResponseFailedStatus { status, body, .. } => refused(&body, status.as_u16()),
                Web::Reqwest(e) => failed("network_error", format!("Could not reach the provider: {}", chain(&e))),
                _ => failed("provider_error", "The provider's answer could not be read.".into()),
            }
        }
        genai::Error::HttpError { status, body, .. } => refused(&body, status.as_u16()),
        genai::Error::ChatResponse { body, .. } => refused(&body.to_string(), 0),
        genai::Error::WebStream { error, cause, .. } => match error.downcast::<genai::Error>() {
            Ok(inner) => describe(*inner),
            Err(_) => failed("stream_error", format!("The answer was interrupted: {cause}")),
        },
        genai::Error::ChatResponseGeneration { cause, .. } => {
            failed("provider_error", format!("The provider's answer could not be read: {cause}"))
        }
        other => failed("provider_error", other.to_string()),
    }
}

fn chain(error: &dyn std::error::Error) -> String {
    std::iter::successors(Some(error), |e| e.source()).map(ToString::to_string).collect::<Vec<_>>().join(": ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[test]
    fn every_provider_of_the_library_is_listed_or_left_out_on_purpose() {
        use AdapterKind::*;
        let left_out = [OpenAIResp, GeminiIx, Vertex, Ollama, Omlx];
        for known in AdapterKind::all() {
            let listed = PROVIDERS.iter().filter(|(kind, ..)| kind == known).count();
            assert_eq!(listed, usize::from(!left_out.contains(known)), "{known}");
        }
        assert!(kind("vertex").is_err());
    }

    /// Answers one request with `body` and returns what was asked.
    async fn serve(status: &'static str, content_type: &'static str, body: String) -> (String, tokio::task::JoinHandle<String>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}/v1/", listener.local_addr().unwrap());
        let asked = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = Vec::new();
            let mut buffer = [0u8; 65536];
            loop {
                let n = socket.read(&mut buffer).await.unwrap();
                request.extend_from_slice(&buffer[..n]);
                let text = String::from_utf8_lossy(&request);
                let Some((head, sent)) = text.split_once("\r\n\r\n") else { continue };
                let length = head
                    .lines()
                    .find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse::<usize>().unwrap()))
                    .unwrap_or(0);
                if sent.len() >= length {
                    break;
                }
            }
            let answer = format!(
                "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            socket.write_all(answer.as_bytes()).await.unwrap();
            socket.shutdown().await.unwrap();
            String::from_utf8_lossy(&request).into_owned()
        });
        (address, asked)
    }

    fn route(kind: AdapterKind, model: &str, address: String) -> Route {
        Route { client: client("test-key", Some(address)).unwrap(), model: model_iden(kind, model) }
    }

    fn sent_json(request: &str) -> Value {
        serde_json::from_str(request.split_once("\r\n\r\n").unwrap().1).unwrap()
    }

    fn conversation() -> Vec<Value> {
        vec![
            json!({ "role": "system", "content": "Be short." }),
            json!({ "role": "user", "content": "Where does it start?" }),
            json!({ "role": "assistant", "content": null, "tool_calls": [
                { "id": "a", "type": "function", "function": { "name": "search", "arguments": "{\"query\":\"main\"}" } },
                { "id": "b", "type": "function", "function": { "name": "hubs", "arguments": "{}" } },
            ] }),
            json!({ "role": "tool", "tool_call_id": "a", "content": "main.rs" }),
            json!({ "role": "tool", "tool_call_id": "b", "content": "lib.rs" }),
        ]
    }

    fn tools() -> Value {
        json!([{ "type": "function", "function": { "name": "search", "description": "Find", "parameters": { "type": "object", "properties": {} } } }])
    }

    #[tokio::test]
    async fn an_openai_format_provider_streams_text_and_tool_calls() {
        let body = [
            json!({ "choices": [{ "index": 0, "delta": { "content": "Let me " } }] }),
            json!({ "choices": [{ "index": 0, "delta": { "content": "look." } }] }),
            json!({ "choices": [{ "index": 0, "delta": { "tool_calls": [{ "index": 0, "id": "c1", "type": "function", "function": { "name": "search", "arguments": "{\"query\":" } }] } }] }),
            json!({ "choices": [{ "index": 0, "delta": { "tool_calls": [{ "index": 0, "function": { "arguments": "\"app\"}" } }] } }] }),
            json!({ "choices": [{ "index": 0, "delta": {}, "finish_reason": "tool_calls" }] }),
        ]
        .iter()
        .map(|event| format!("data: {event}\n\n"))
        .collect::<String>()
            + "data: [DONE]\n\n";
        let (address, asked) = serve("200 OK", "text/event-stream", body).await;

        let mut shown = String::new();
        let round = route(AdapterKind::OpenRouter, "qwen/qwen3-max", address)
            .round(&conversation(), Some(&tools()), true, |text| shown.push_str(text))
            .await
            .unwrap();
        assert_eq!(shown, "Let me look.");
        assert_eq!(round.content, "Let me look.");
        assert_eq!(round.tool_calls.len(), 1);
        assert_eq!(round.tool_calls[0].name, "search");
        assert_eq!(serde_json::from_str::<Value>(&round.tool_calls[0].arguments).unwrap(), json!({ "query": "app" }));
        assert!(serde_json::from_value::<ChatMessage>(round.native.unwrap()).is_ok());

        let request = asked.await.unwrap();
        assert!(request.to_ascii_lowercase().contains("authorization: bearer test-key"));
        let sent = sent_json(&request);
        assert_eq!(sent["model"], "qwen/qwen3-max", "the whole name is sent");
        assert!(sent.get("reasoning_effort").is_none());
        let roles: Vec<_> = sent["messages"].as_array().unwrap().iter().map(|m| m["role"].as_str().unwrap()).collect();
        assert_eq!(roles, ["system", "user", "assistant", "tool", "tool"]);
    }

    #[tokio::test]
    async fn anthropic_gets_all_results_of_a_round_in_one_message() {
        let body = [
            ("message_start", json!({ "type": "message_start", "message": { "usage": { "input_tokens": 1, "output_tokens": 1 } } })),
            ("content_block_start", json!({ "type": "content_block_start", "index": 0, "content_block": { "type": "text", "text": "" } })),
            ("content_block_delta", json!({ "type": "content_block_delta", "index": 0, "delta": { "type": "text_delta", "text": "In main.rs." } })),
            ("content_block_stop", json!({ "type": "content_block_stop", "index": 0 })),
            ("message_delta", json!({ "type": "message_delta", "delta": { "stop_reason": "end_turn" }, "usage": { "output_tokens": 4 } })),
            ("message_stop", json!({ "type": "message_stop" })),
        ]
        .iter()
        .map(|(name, event)| format!("event: {name}\ndata: {event}\n\n"))
        .collect::<String>();
        let (address, asked) = serve("200 OK", "text/event-stream", body).await;

        let round = route(AdapterKind::Anthropic, "claude-sonnet-5-6", address)
            .round(&conversation(), Some(&tools()), true, |_| {})
            .await
            .unwrap();
        assert_eq!(round.content, "In main.rs.");
        assert!(round.tool_calls.is_empty());

        let request = asked.await.unwrap();
        assert!(request.to_ascii_lowercase().contains("x-api-key: test-key"));
        let sent = sent_json(&request);
        assert_eq!(sent["model"], "claude-sonnet-5-6");
        let messages = sent["messages"].as_array().unwrap();
        assert_eq!(messages.len(), 3);
        assert_eq!(messages[2]["role"], "user");
        assert_eq!(messages[2]["content"].as_array().unwrap().len(), 2);
    }

    #[tokio::test]
    async fn a_refusal_is_told_in_the_providers_words() {
        let body = json!({ "error": { "type": "invalid_request_error", "message": "This key is not valid." } });
        let (address, _asked) = serve("401 Unauthorized", "application/json", body.to_string()).await;
        let refused = route(AdapterKind::Groq, "some-model", address).round(&conversation(), None, true, |_| {}).await;
        let Err(RoundError::Failed { message, status, .. }) = refused else { panic!("not refused") };
        assert_eq!(message, "This key is not valid.");
        assert_eq!(status, Some(401));
    }

    #[test]
    fn newer_models_use_the_second_format() {
        assert_eq!(model_iden(AdapterKind::OpenAI, "gpt-6-astra").adapter_kind, AdapterKind::OpenAIResp);
        assert_eq!(model_iden(AdapterKind::OpenAI, "gpt-4o").adapter_kind, AdapterKind::OpenAI);
        assert_eq!(model_iden(AdapterKind::Gemini, "gemini-4-hydrogen").adapter_kind, AdapterKind::GeminiIx);
        assert_eq!(model_iden(AdapterKind::OpenRouter, "gpt-6-astra").adapter_kind, AdapterKind::OpenRouter);
    }
}
