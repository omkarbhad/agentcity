//! What went wrong: crashes, failed requests and interface errors.
//!
//! Kept in one small file on this computer and never sent anywhere. Settings →
//! Diagnostics shows it and copies it for a bug report. `log_file` keeps the
//! lines around it.

use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use log::Log;
use regex::{NoExpand, Regex};
use serde::{Deserialize, Serialize};

use crate::agents::providers::redact_secrets;
use crate::log_file;

const MAX_ENTRIES: usize = 200;
const MAX_CHARS: usize = 4_000;
const SAVE_REPEATS_EVERY: Duration = Duration::from_secs(1);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    /// The app or its window stopped.
    Crash,
    /// Uncaught in the interface.
    Interface,
    /// A request from the interface failed.
    Request,
    /// Logged by the backend.
    Backend,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    source: Source,
    message: String,
    /// Where it happened: a request, a source line or a stack.
    detail: String,
    count: u64,
    first_ms: i64,
    last_ms: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    /// Newest first.
    entries: Vec<Entry>,
    path: String,
    log_path: String,
    version: &'static str,
    platform: String,
}

struct ErrorLog {
    path: PathBuf,
    /// Oldest first.
    entries: Vec<Entry>,
    saved: Option<Instant>,
}

static LOG: Mutex<Option<ErrorLog>> = Mutex::new(None);
static LOG_FILE: OnceLock<(PathBuf, env_logger::Logger)> = OnceLock::new();
static HOME: LazyLock<Option<Regex>> = LazyLock::new(|| folder_pattern(&dirs::home_dir()?));

/// The log, also after a panic while it was held: that is when it is needed most.
fn log() -> MutexGuard<'static, Option<ErrorLog>> {
    LOG.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Starts recording: what the backend logs, and panics.
pub fn start() {
    let Some(data) = dirs::data_dir() else { return };
    let data = data.join("codecity");
    *log() = Some(ErrorLog::open(data.join("errors.jsonl")));
    let path = data.join("agentcity.log");
    match log_file::open(&path) {
        Ok(file) => drop(LOG_FILE.set((path, file))),
        Err(error) => eprintln!("No log file: {error}"),
    }

    let console =
        env_logger::Builder::from_env(env_logger::Env::default().default_filter_or("warn")).build();
    let level = LOG_FILE
        .get()
        .map_or(log::LevelFilter::Error, |(_, file)| file.filter())
        .max(console.filter());
    if log::set_boxed_logger(Box::new(Logger(console))).is_ok() {
        log::set_max_level(level);
    }
    log::info!("Agentcity {} started on {}", env!("CARGO_PKG_VERSION"), platform());

    let print = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let message = info
            .payload()
            .downcast_ref::<&str>()
            .map(|text| text.to_string())
            .or_else(|| info.payload().downcast_ref::<String>().cloned())
            .unwrap_or_else(|| "The app stopped unexpectedly.".to_string());
        let place = info.location().map(ToString::to_string).unwrap_or_default();
        // Without waiting: this thread may have panicked while holding it.
        if let Ok(mut log) = LOG.try_lock() {
            if let Some(log) = log.as_mut() {
                log.add(Source::Crash, &message, &place);
            }
        }
        to_file("crash", &message, &place);
        print(info);
    }));
}

pub fn record(source: Source, message: &str, detail: &str) {
    if let Some(log) = log().as_mut() {
        log.add(source, message, detail);
    }
    match source {
        Source::Crash => to_file("crash", message, detail),
        Source::Interface => to_file("interface", message, detail),
        Source::Request => to_file("request", message, detail),
        // Came from a log line, which the logger writes itself.
        Source::Backend => {}
    }
}

fn to_file(target: &str, message: &str, detail: &str) {
    if let Some((_, file)) = LOG_FILE.get() {
        file.log(
            &log::Record::builder()
                .level(log::Level::Error)
                .target(target)
                .args(format_args!("{message} ({detail})"))
                .build(),
        );
    }
}

fn platform() -> String {
    format!("{} {}", std::env::consts::OS, std::env::consts::ARCH)
}

pub fn report() -> Report {
    let log = log();
    let log = log.as_ref();
    Report {
        entries: log
            .map(|log| log.entries.iter().rev().cloned().collect())
            .unwrap_or_default(),
        path: log
            .map(|log| tidy(&log.path.to_string_lossy()))
            .unwrap_or_default(),
        log_path: LOG_FILE
            .get()
            .map(|(path, _)| tidy(&path.to_string_lossy()))
            .unwrap_or_default(),
        version: env!("CARGO_PKG_VERSION"),
        platform: platform(),
    }
}

pub fn clear() -> Result<(), String> {
    match log().as_mut() {
        Some(log) => {
            log.entries.clear();
            log.save().map_err(|e| e.to_string())
        }
        None => Ok(()),
    }
}

/// Prints like `env_logger`, writes to the log file, and records errors.
struct Logger(env_logger::Logger);

impl Log for Logger {
    fn enabled(&self, metadata: &log::Metadata) -> bool {
        metadata.level() == log::Level::Error
            || self.0.enabled(metadata)
            || LOG_FILE.get().is_some_and(|(_, file)| file.enabled(metadata))
    }

    fn log(&self, line: &log::Record) {
        if line.level() == log::Level::Error {
            record(Source::Backend, &line.args().to_string(), line.target());
        }
        self.0.log(line);
        if let Some((_, file)) = LOG_FILE.get() {
            file.log(line);
        }
    }

    fn flush(&self) {
        self.0.flush();
    }
}

/// Matches a folder however it is written: Windows paths come with either slash, doubled in JSON.
fn folder_pattern(folder: &Path) -> Option<Regex> {
    folder.parent()?;
    let text = folder.to_string_lossy();
    let names: Vec<String> = text.split(['/', '\\']).map(regex::escape).collect();
    Regex::new(&format!("(?i){}", names.join(r"[/\\]+"))).ok()
}

/// Without secrets, the name of the home folder, or more text than anyone reads.
pub fn tidy(text: &str) -> String {
    let mut text = redact_secrets(text.trim());
    if let Some(home) = HOME.as_ref() {
        text = home.replace_all(&text, NoExpand("~")).into_owned();
    }
    match text.char_indices().nth(MAX_CHARS) {
        Some((end, _)) => format!("{}…", &text[..end]),
        None => text,
    }
}

impl ErrorLog {
    fn open(path: PathBuf) -> Self {
        let entries = std::fs::read_to_string(&path)
            .unwrap_or_default()
            .lines()
            .filter_map(|line| serde_json::from_str(line).ok())
            .collect();
        Self {
            path,
            entries,
            saved: None,
        }
    }

    fn add(&mut self, source: Source, message: &str, detail: &str) {
        let (message, detail) = (tidy(message), tidy(detail));
        let now = chrono::Utc::now().timestamp_millis();
        let known = self
            .entries
            .iter()
            .position(|e| e.source == source && e.message == message && e.detail == detail);
        match known {
            Some(i) => {
                let mut entry = self.entries.remove(i);
                entry.count += 1;
                entry.last_ms = now;
                self.entries.push(entry);
            }
            None => self.entries.push(Entry {
                source,
                message,
                detail,
                count: 1,
                first_ms: now,
                last_ms: now,
            }),
        }
        let extra = self.entries.len().saturating_sub(MAX_ENTRIES);
        self.entries.drain(..extra);

        // An error that repeats many times a second is written once a second.
        let recent = self
            .saved
            .is_some_and(|at| at.elapsed() < SAVE_REPEATS_EVERY);
        if known.is_none() || !recent {
            // There is nowhere left to report a failure to.
            let _ = self.save();
        }
    }

    fn save(&mut self) -> std::io::Result<()> {
        self.saved = Some(Instant::now());
        if let Some(folder) = self.path.parent() {
            std::fs::create_dir_all(folder)?;
        }
        let mut text = String::new();
        for entry in &self.entries {
            text.push_str(&serde_json::to_string(entry)?);
            text.push('\n');
        }
        // Through a second file, so a crash half-way leaves the old log whole.
        let partial = self.path.with_extension("jsonl.tmp");
        std::fs::write(&partial, text)?;
        std::fs::rename(&partial, Path::new(&self.path))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn log_in(name: &str) -> ErrorLog {
        let folder =
            std::env::temp_dir().join(format!("agentcity-errors-{name}-{}", uuid::Uuid::new_v4()));
        ErrorLog::open(folder.join("errors.jsonl"))
    }

    #[test]
    fn a_repeated_error_is_counted_once_and_survives_a_restart() {
        let mut log = log_in("repeat");
        log.add(Source::Request, "No such table", "files.sqlitePage");
        log.add(Source::Interface, "x is undefined", "at draw");
        log.add(Source::Request, "No such table", "files.sqlitePage");
        log.save().unwrap();

        let reopened = ErrorLog::open(log.path.clone());
        assert_eq!(reopened.entries, log.entries);
        let last = reopened.entries.last().unwrap();
        assert_eq!(
            (last.source, last.count, reopened.entries.len()),
            (Source::Request, 2, 2)
        );
        std::fs::remove_dir_all(log.path.parent().unwrap()).unwrap();
    }

    #[test]
    fn only_the_newest_errors_are_kept() {
        let mut log = log_in("limit");
        for i in 0..MAX_ENTRIES + 5 {
            log.add(Source::Backend, &format!("error {i}"), "");
        }
        assert_eq!(log.entries.len(), MAX_ENTRIES);
        assert_eq!(log.entries[0].message, "error 5");
        std::fs::remove_dir_all(log.path.parent().unwrap()).unwrap();
    }

    #[test]
    fn a_damaged_line_does_not_lose_the_others() {
        let mut log = log_in("damaged");
        log.add(Source::Crash, "stopped", "main.rs:1");
        let text = std::fs::read_to_string(&log.path).unwrap();
        std::fs::write(&log.path, format!("{{half a li\n{text}")).unwrap();
        assert_eq!(ErrorLog::open(log.path.clone()).entries.len(), 1);
        std::fs::remove_dir_all(log.path.parent().unwrap()).unwrap();
    }

    #[test]
    fn secrets_and_the_home_folder_are_left_out() {
        let home = dirs::home_dir().unwrap();
        let text = format!(
            "clone of {}/work failed\nAuthorization: Bearer abc123 ghp_abcdefghijklmnopqrstuvwxyz",
            home.display()
        );
        let tidied = tidy(&text);
        assert!(tidied.starts_with("clone of ~/work failed\n"), "{tidied}");
        assert!(
            !tidied.contains("abc123") && !tidied.contains("ghp_"),
            "{tidied}"
        );
        assert_eq!(
            tidy(&"é".repeat(MAX_CHARS + 1)).chars().count(),
            MAX_CHARS + 1
        );
    }

    #[test]
    fn secrets_in_urls_json_and_settings_are_left_out() {
        for text in [
            "clone https://someone:hunter2@example.com/a.git failed",
            r#"bad reply: {"api_key": "hunter2", "ok": false}"#,
            r#"body "{\"token\":\"hunter2\"}""#,
            "password: hunter2",
            "client-secret: 'hunter2'",
        ] {
            assert!(!tidy(text).contains("hunter2"), "{}", tidy(text));
        }
        for text in [
            "Unknown key: name",
            "Unexpected token: } at line 3",
            "GET https://example.com:8080/a@b failed",
        ] {
            assert_eq!(tidy(text), text);
        }
    }

    #[test]
    fn a_windows_folder_is_found_in_any_spelling() {
        let home = folder_pattern(Path::new("/c:/Users/Ada")).unwrap();
        for text in ["/C:/users/ada/x", r"\c:\Users\Ada\x", r"\\C:\\Users\\Ada\\x"] {
            assert!(home.is_match(text), "{text}");
        }
        assert!(!home.is_match("/c:/Users/Bo/x"));
    }
}
