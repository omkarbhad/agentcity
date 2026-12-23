//! Reads text aloud with a speech model: the provider chosen in the settings, or a speech server
//! with an address of its own. The voice of the computer itself needs none of this.

use genai::adapter::AdapterKind;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::analysis::Database;
use crate::{files, openui, router, translate};

const NO_VOICE: &str =
    "This provider does not read text aloud. Choose the voice of this computer or a speech server in Settings, Cody.";
const GEMINI_HOST: &str = "generativelanguage.googleapis.com";
const GEMINI_URL: &str = "https://generativelanguage.googleapis.com/v1beta/interactions";
const GEMINI_MODEL: &str = "gemini-3.8-flash-tts";
/// More than the interface asks for at once.
const MAX_CHARS: usize = 4_000;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechParams {
    text: String,
    /// The address of a speech server; without it, the provider in the settings.
    pub server: Option<String>,
    #[serde(default)]
    model: String,
    #[serde(default)]
    voice: String,
}

#[derive(Debug, Serialize)]
pub struct Speech {
    /// Base64.
    audio: String,
    mime: String,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Format {
    /// `/audio/speech` of OpenAI and everyone who follows it, with the kind of audio to ask for.
    OpenAi(&'static str),
    Gemini,
}

/// Where to send the text. The key belongs to exactly this address.
pub struct Place {
    url: String,
    format: Format,
    key: Option<String>,
}

/// The addresses of the providers behind the router that read text aloud.
fn router_url(id: &str) -> Result<&'static str, String> {
    match router::kind(id)? {
        AdapterKind::OpenAI => Ok("https://api.openai.com/v1"),
        AdapterKind::Groq => Ok("https://api.groq.com/openai/v1"),
        AdapterKind::OpenRouter => Ok("https://openrouter.ai/api/v1"),
        AdapterKind::Gemini => Ok("https://generativelanguage.googleapis.com/v1beta"),
        _ => Err(NO_VOICE.to_string()),
    }
}

fn place(base_url: &str, key: Option<String>) -> Result<Place, String> {
    let parsed = openui::validate_base_url(base_url)?;
    let host = parsed.host_str().unwrap_or_default().to_ascii_lowercase();
    let key = key.map(|key| openui::sanitize_api_key(&key)).filter(|key| !key.is_empty());
    if host == GEMINI_HOST {
        return Ok(Place { url: GEMINI_URL.to_string(), format: Format::Gemini, key });
    }
    // Groq only makes WAV; MP3 is what the others have in common.
    let audio = if host == "api.groq.com" { "wav" } else { "mp3" };
    let base = base_url.trim().trim_end_matches('/').trim_end_matches("/chat/completions").trim_end_matches("/audio/speech");
    Ok(Place { url: format!("{base}/audio/speech"), format: Format::OpenAi(audio), key })
}

pub fn choose_place(db: &Database, server: Option<&str>) -> Result<Place, String> {
    // `direct_api_key` hands out the saved key only for the address it was saved with.
    let own_key = |url: &str| openui::hermes_env_key(url).or_else(|| db.direct_api_key(url));
    if let Some(server) = server {
        if server.trim().is_empty() {
            return Err("Enter the address of the speech server in Settings, Cody.".to_string());
        }
        return place(server, own_key(server));
    }
    let saved = |key| db.get_setting(key).ok().flatten().filter(|value| !value.trim().is_empty());
    match saved(openui::SETTING_PROVIDER).as_deref() {
        Some("router") => {
            let id = saved(router::SETTING_ROUTER).unwrap_or_default();
            place(router_url(&id)?, db.router_api_key(&id))
        }
        Some("direct") => {
            let url = saved(openui::SETTING_BASE_URL).unwrap_or_else(|| openui::DEFAULT_DIRECT_BASE_URL.to_string());
            place(&url, own_key(&url))
        }
        _ => Err(NO_VOICE.to_string()),
    }
}

pub async fn create(client: &reqwest::Client, place: &Place, params: &SpeechParams) -> Result<Speech, String> {
    let text = params.text.trim();
    if text.is_empty() || text.chars().count() > MAX_CHARS {
        return Err("Nothing to read, or too much at once.".to_string());
    }
    let model = match (params.model.trim(), place.format) {
        ("", Format::Gemini) => GEMINI_MODEL,
        ("", _) => return Err("Choose a speech model in Settings, Cody.".to_string()),
        (model, _) => model,
    };
    translate::patiently(|| ask(client, place, text, model, params.voice.trim())).await
}

fn body(format: Format, text: &str, model: &str, voice: &str) -> Value {
    match format {
        Format::Gemini => json!({
            "model": model,
            "input": [{ "type": "user_input", "content": [{ "type": "text", "text": text }] }],
            "response_format": { "type": "audio" },
            "generation_config": { "speech_config": [{ "voice": if voice.is_empty() { "Kore" } else { voice } }] },
        }),
        Format::OpenAi(audio) => json!({
            "model": model,
            "input": text,
            "voice": if voice.is_empty() { "alloy" } else { voice },
            "response_format": audio,
        }),
    }
}

async fn ask(
    client: &reqwest::Client,
    place: &Place,
    text: &str,
    model: &str,
    voice: &str,
) -> Result<Speech, (String, Option<u16>)> {
    let mut request = client.post(&place.url).json(&body(place.format, text, model, voice));
    if let Some(key) = &place.key {
        request = match place.format {
            Format::Gemini => request.header("x-goog-api-key", key),
            Format::OpenAi(_) => request.bearer_auth(key),
        };
    }
    let unreachable = |e: reqwest::Error| (openui::format_reqwest_error(&e), None);
    let response = request.send().await.map_err(unreachable)?;
    let status = response.status();
    if !status.is_success() {
        let status = status.as_u16();
        let body = response.text().await.map_err(unreachable)?;
        return Err((openui::parse_gateway_error(&body, status).1, Some(status)));
    }
    let silent = || ("The model sent no audio. It may not be a speech model.".to_string(), None);
    match place.format {
        Format::Gemini => gemini_audio(&response.json().await.map_err(unreachable)?).ok_or_else(silent),
        Format::OpenAi(audio) => {
            let named = response
                .headers()
                .get(reqwest::header::CONTENT_TYPE)
                .and_then(|value| value.to_str().ok())
                .map(|value| value.split(';').next().unwrap_or_default().trim().to_ascii_lowercase())
                .unwrap_or_default();
            let bytes = response.bytes().await.map_err(unreachable)?;
            if bytes.is_empty() || named.starts_with("text/") || named == "application/json" {
                return Err(silent());
            }
            let mime = if named.starts_with("audio/") { named } else { format!("audio/{}", if audio == "mp3" { "mpeg" } else { audio }) };
            Ok(Speech { audio: files::encode_base64(&bytes), mime })
        }
    }
}

/// The last piece of audio in the answer.
fn gemini_audio(answer: &Value) -> Option<Speech> {
    let audio = answer
        .get("steps")?
        .as_array()?
        .iter()
        .filter(|step| step["type"] == "model_output")
        .filter_map(|step| step["content"].as_array())
        .flatten()
        .rfind(|part| part["type"] == "audio")?;
    let data = audio["data"].as_str().filter(|data| !data.is_empty())?;
    let mime = audio["mime_type"].as_str().filter(|mime| mime.starts_with("audio/")).unwrap_or("audio/wav");
    Some(Speech { audio: data.to_string(), mime: mime.to_string() })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn params(model: &str) -> SpeechParams {
        SpeechParams { text: "Hello.".into(), server: None, model: model.into(), voice: String::new() }
    }

    #[test]
    fn every_provider_gets_its_own_address_and_format() {
        let gemini = place("https://generativelanguage.googleapis.com/v1beta/openai", Some("k".into())).unwrap();
        assert_eq!((gemini.url.as_str(), gemini.format), (GEMINI_URL, Format::Gemini));
        let groq = place(router_url("groq").unwrap(), None).unwrap();
        assert_eq!((groq.url.as_str(), groq.format), ("https://api.groq.com/openai/v1/audio/speech", Format::OpenAi("wav")));
        let local = place("http://127.0.0.1:8880/v1/", None).unwrap();
        assert_eq!((local.url.as_str(), local.format), ("http://127.0.0.1:8880/v1/audio/speech", Format::OpenAi("mp3")));
        assert!(place("http://example.com/v1", None).is_err());
        assert_eq!(router_url("anthropic").unwrap_err(), NO_VOICE);
        // The names the interface knows them by.
        assert!([AdapterKind::OpenAI, AdapterKind::OpenRouter, AdapterKind::Gemini].iter().all(|kind| router_url(kind.as_lower_str()).is_ok()));
        assert_eq!(AdapterKind::Gemini.as_lower_str(), "gemini");
    }

    #[test]
    fn the_key_of_cody_is_not_for_another_server() {
        let db = Database::new_in_memory().unwrap();
        db.set_setting(openui::SETTING_PROVIDER, "direct").unwrap();
        db.set_setting(openui::SETTING_BASE_URL, "https://models.example.com/v1").unwrap();
        assert_eq!(choose_place(&db, Some("https://voice.example.org/v1")).ok().unwrap().key, None);
        assert_eq!(choose_place(&db, None).ok().unwrap().url, "https://models.example.com/v1/audio/speech");
        assert!(choose_place(&db, Some(" ")).is_err());
        db.set_setting(openui::SETTING_PROVIDER, "demo").unwrap();
        assert!(choose_place(&db, None).is_err());
    }

    #[test]
    fn gemini_answers_with_audio_among_its_steps() {
        let answer = json!({ "steps": [
            { "type": "thought" },
            { "type": "model_output", "content": [{ "type": "text", "text": "x" }, { "type": "audio", "data": "UklGRg==", "mime_type": "audio/wav" }] },
        ]});
        let speech = gemini_audio(&answer).unwrap();
        assert_eq!((speech.audio.as_str(), speech.mime.as_str()), ("UklGRg==", "audio/wav"));
        assert!(gemini_audio(&json!({ "steps": [] })).is_none());
    }

    #[tokio::test]
    async fn a_busy_server_is_asked_again_and_text_is_not_taken_for_audio() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = match tokio::net::TcpListener::bind("127.0.0.1:0").await {
            Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => return,
            listener => listener.unwrap(),
        };
        let base = format!("http://{}/v1", listener.local_addr().unwrap());
        let answers = [
            ("503 Service Unavailable", "application/json", r#"{"error":{"message":"Loading."}}"#),
            ("200 OK", "audio/mpeg", "ID3"),
            ("200 OK", "application/json", "{}"),
            ("400 Bad Request", "application/json", r#"{"error":{"message":"Unknown voice."}}"#),
        ];
        let server = tokio::spawn(async move {
            for (status, mime, body) in answers {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut asked = [0; 8192];
                let read = socket.read(&mut asked).await.unwrap();
                assert!(String::from_utf8_lossy(&asked[..read]).starts_with("POST /v1/audio/speech"));
                let answer = format!("HTTP/1.1 {status}\r\nconnection: close\r\ncontent-type: {mime}\r\ncontent-length: {}\r\n\r\n{body}", body.len());
                socket.write_all(answer.as_bytes()).await.unwrap();
            }
        });
        let place = place(&base, None).unwrap();
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let speech = create(&client, &place, &params("kokoro")).await.unwrap();
        assert_eq!((speech.audio.as_str(), speech.mime.as_str()), ("SUQz", "audio/mpeg"));
        assert!(create(&client, &place, &params("kokoro")).await.unwrap_err().contains("no audio"));
        assert_eq!(create(&client, &place, &params("kokoro")).await.unwrap_err(), "Unknown voice.");
        assert!(create(&client, &place, &params("")).await.unwrap_err().contains("speech model"));
        server.await.unwrap();
    }
}
