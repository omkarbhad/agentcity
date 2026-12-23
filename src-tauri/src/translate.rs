//! Translate a Markdown document with the model the user picked in Assistant
//! settings. Fenced code blocks and front matter are passed through untouched;
//! only prose is sent to the model, in chunks small enough for local models.
//! `complete` is the one-shot model call, also used by GitHub search to read queries.

use serde_json::{json, Value};

use crate::analysis::Database;
use crate::openui;
use crate::router::Route;

/// Largest prose chunk sent in one request (characters).
const CHUNK_CHARS: usize = 6_000;
/// Refuse documents past this size rather than run dozens of requests.
const MAX_DOC_CHARS: usize = 200_000;

/// The model chosen in the settings.
pub enum ModelConfig {
    /// A server that speaks the OpenAI API.
    Endpoint { url: String, model: String, api_key: Option<String> },
    Router(Route),
}

pub fn model_config(db: &Database) -> Result<ModelConfig, String> {
    let provider = db
        .get_setting(openui::SETTING_PROVIDER)
        .ok()
        .flatten()
        .unwrap_or_else(|| "demo".to_string());
    if provider == "router" {
        return Route::from_settings(db, None).map(ModelConfig::Router);
    }
    if provider != "direct" {
        return Err(
            "Translation needs an AI model. Open Assistant settings and choose a provider or a local model."
                .to_string(),
        );
    }
    let base_url = db
        .get_setting(openui::SETTING_BASE_URL)
        .ok()
        .flatten()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| openui::DEFAULT_DIRECT_BASE_URL.to_string());
    openui::validate_base_url(&base_url)?;
    let model = db
        .get_setting(openui::SETTING_MODEL)
        .ok()
        .flatten()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| openui::DEFAULT_DIRECT_MODEL.to_string());
    let api_key = openui::hermes_env_key(&base_url)
        .or_else(|| db.direct_api_key(&base_url))
        .map(|k| openui::sanitize_api_key(&k))
        .filter(|k| !k.is_empty());
    if api_key.is_none() && !openui::is_localhost_url(&base_url) {
        return Err("Add an API key for your AI model in Assistant settings to translate.".to_string());
    }
    Ok(ModelConfig::Endpoint { url: openui::chat_completions_url(&base_url), model, api_key })
}

/// A run of the document: prose to translate, or text to keep as written.
#[derive(Debug, PartialEq)]
enum Segment {
    Prose(String),
    Keep(String),
}

/// Split into prose and kept segments (front matter, fenced code). Every byte
/// of the input lands in exactly one segment, so joining them restores it.
fn segments(text: &str) -> Vec<Segment> {
    let mut out = Vec::new();
    let mut prose = String::new();
    let mut lines = text.split_inclusive('\n').peekable();

    // YAML / TOML front matter at the very top.
    if let Some(first) = lines.peek().copied() {
        let marker = first.trim_end();
        if marker == "---" || marker == "+++" {
            let mut block = String::from(first);
            lines.next();
            for line in lines.by_ref() {
                block.push_str(line);
                if line.trim_end() == marker {
                    break;
                }
            }
            out.push(Segment::Keep(block));
        }
    }

    let mut fence: Option<String> = None;
    let mut code = String::new();
    for line in lines {
        let trimmed = line.trim_start();
        match &fence {
            None => {
                let ticks: String = trimmed.chars().take_while(|c| *c == '`' || *c == '~').collect();
                if ticks.len() >= 3 && ticks.chars().all(|c| c == ticks.chars().next().unwrap()) {
                    if !prose.is_empty() {
                        out.push(Segment::Prose(std::mem::take(&mut prose)));
                    }
                    fence = Some(ticks);
                    code.push_str(line);
                } else {
                    prose.push_str(line);
                }
            }
            Some(open) => {
                code.push_str(line);
                let close: String = trimmed.trim_end().to_string();
                if close.len() >= open.len() && close.chars().all(|c| c == open.chars().next().unwrap()) {
                    out.push(Segment::Keep(std::mem::take(&mut code)));
                    fence = None;
                }
            }
        }
    }
    if !code.is_empty() {
        out.push(Segment::Keep(code));
    }
    if !prose.is_empty() {
        out.push(Segment::Prose(prose));
    }
    out
}

/// Break prose into pieces of at most `max` characters, at blank lines when possible.
fn chunk_prose(prose: &str, max: usize) -> Vec<String> {
    let mut chunks = Vec::new();
    let mut current = String::new();
    for para in prose.split_inclusive("\n\n") {
        if !current.is_empty() && current.len() + para.len() > max {
            chunks.push(std::mem::take(&mut current));
        }
        current.push_str(para);
    }
    if !current.is_empty() {
        chunks.push(current);
    }
    chunks
}

fn system_prompt(language: &str) -> String {
    format!(
        "You translate Markdown into {language}. Return only the translated Markdown, nothing else. \
Keep every Markdown construct exactly as it is: headings, lists, tables, links, images, HTML tags, \
inline `code`, URLs, file paths and reference definitions. Translate link text and image alt text, \
never link targets. Do not translate code, command names, product names or identifiers. \
Do not add notes, quotes or a preamble."
    )
}

async fn translate_chunk(
    client: &reqwest::Client,
    config: &ModelConfig,
    language: &str,
    text: &str,
) -> Result<String, String> {
    let out = complete(client, config, &system_prompt(language), text)
        .await
        .map_err(|e| format!("Translation failed: {e}"))?;
    Ok(strip_wrapping_fence(&out))
}

/// One non-streaming chat completion against the configured model.
pub(crate) async fn complete(
    client: &reqwest::Client,
    config: &ModelConfig,
    system: &str,
    user: &str,
) -> Result<String, String> {
    let (url, model, api_key) = match config {
        ModelConfig::Router(route) => return route.complete(system, user).await,
        ModelConfig::Endpoint { url, model, api_key } => (url, model, api_key),
    };
    let mut request = client.post(url).json(&json!({
        "model": model,
        "stream": false,
        "temperature": 0.2,
        "messages": [
            { "role": "system", "content": system },
            { "role": "user", "content": user },
        ],
    }));
    if let Some(key) = api_key {
        request = request.bearer_auth(key);
    }
    let response = request.send().await.map_err(|e| openui::format_reqwest_error(&e))?;
    let status = response.status();
    let body: Value = response.json().await.map_err(|e| openui::format_reqwest_error(&e))?;
    if !status.is_success() {
        let message = body
            .pointer("/error/message")
            .and_then(Value::as_str)
            .unwrap_or("the model returned an error");
        return Err(format!("({status}) {message}"));
    }
    body.pointer("/choices/0/message/content")
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| "The model returned no text".to_string())
}

/// Some models wrap the whole answer in ```markdown … ```; unwrap that.
fn strip_wrapping_fence(text: &str) -> String {
    let trimmed = text.trim();
    for opener in ["```markdown\n", "```md\n", "```\n"] {
        if let Some(inner) = trimmed.strip_prefix(opener).and_then(|t| t.strip_suffix("```")) {
            return inner.to_string();
        }
    }
    text.to_string()
}

/// Keep the original's leading and trailing whitespace around a translated chunk,
/// so paragraphs stay separated when the pieces are joined.
fn reattach_whitespace(original: &str, translated: &str) -> String {
    let lead = &original[..original.len() - original.trim_start().len()];
    let trail = &original[original.trim_end().len()..];
    format!("{lead}{}{trail}", translated.trim())
}

pub async fn translate_markdown(config: ModelConfig, text: &str, language: &str) -> Result<String, String> {
    let language = language.trim();
    if language.is_empty() {
        return Err("Pick a language to translate into.".to_string());
    }
    if text.len() > MAX_DOC_CHARS {
        return Err(format!(
            "This file is too long to translate here ({} KB; the limit is {} KB).",
            text.len() / 1024,
            MAX_DOC_CHARS / 1024
        ));
    }
    let client = openui::build_http_client(Some(180))?;
    let mut out = String::with_capacity(text.len());
    for segment in segments(text) {
        match segment {
            Segment::Keep(kept) => out.push_str(&kept),
            Segment::Prose(prose) => {
                for chunk in chunk_prose(&prose, CHUNK_CHARS) {
                    if chunk.trim().is_empty() {
                        out.push_str(&chunk);
                        continue;
                    }
                    let translated = translate_chunk(&client, &config, language, &chunk).await?;
                    out.push_str(&reattach_whitespace(&chunk, &translated));
                }
            }
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn join(segs: &[Segment]) -> String {
        segs.iter()
            .map(|s| match s {
                Segment::Prose(t) | Segment::Keep(t) => t.as_str(),
            })
            .collect()
    }

    #[test]
    fn code_and_front_matter_are_kept() {
        let doc = "---\ntitle: Hi\n---\n# Hello\n\nSome text.\n\n```rust\nfn main() {}\n```\nAfter.\n~~~\nraw\n~~~\n";
        let segs = segments(doc);
        assert_eq!(join(&segs), doc);
        assert_eq!(segs[0], Segment::Keep("---\ntitle: Hi\n---\n".into()));
        assert_eq!(segs[1], Segment::Prose("# Hello\n\nSome text.\n\n".into()));
        assert_eq!(segs[2], Segment::Keep("```rust\nfn main() {}\n```\n".into()));
        assert_eq!(segs[3], Segment::Prose("After.\n".into()));
        assert_eq!(segs[4], Segment::Keep("~~~\nraw\n~~~\n".into()));
    }

    #[test]
    fn unclosed_fence_is_kept_to_the_end() {
        let doc = "Intro\n```\nnever closed\n";
        let segs = segments(doc);
        assert_eq!(join(&segs), doc);
        assert_eq!(segs.last(), Some(&Segment::Keep("```\nnever closed\n".into())));
    }

    #[test]
    fn prose_chunks_split_at_blank_lines() {
        let prose = "aaaa\n\nbbbb\n\ncccc\n";
        let chunks = chunk_prose(prose, 8);
        assert_eq!(chunks.concat(), prose);
        assert!(chunks.len() > 1);
        assert!(chunks.iter().all(|c| c.ends_with('\n')));
    }

    #[test]
    fn unwraps_a_fenced_answer_and_keeps_spacing() {
        assert_eq!(strip_wrapping_fence("```markdown\n# Hola\n```"), "# Hola\n");
        assert_eq!(reattach_whitespace("\n# Hi\n\n", "# Hola"), "\n# Hola\n\n");
    }
}
