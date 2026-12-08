//! In-memory trace of Assistant turns: one event per turn start, model round, tool call and turn end,
//! with timings. Kept in a ring buffer (readable via `openui.trace`) and also emitted live as
//! `openui:trace` so the panel's Trace view updates while a turn runs.

use serde::Serialize;
use serde_json::Value;
use std::collections::VecDeque;
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter};

const CAPACITY: usize = 600;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TraceEvent {
    pub seq: u64,
    pub ts_ms: u64,
    pub request_id: String,
    /// `turn_start` | `round` | `tool` | `turn_end` | `error`
    pub kind: String,
    pub name: String,
    pub dur_ms: Option<u64>,
    pub detail: Value,
}

static BUFFER: OnceLock<Mutex<(u64, VecDeque<TraceEvent>)>> = OnceLock::new();

fn buffer() -> &'static Mutex<(u64, VecDeque<TraceEvent>)> {
    BUFFER.get_or_init(|| Mutex::new((0, VecDeque::with_capacity(CAPACITY))))
}

pub fn record(
    app: &AppHandle,
    request_id: &str,
    kind: &str,
    name: &str,
    dur_ms: Option<u64>,
    detail: Value,
) {
    let ts_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let event = {
        let Ok(mut guard) = buffer().lock() else { return };
        guard.0 += 1;
        let event = TraceEvent {
            seq: guard.0,
            ts_ms,
            request_id: request_id.to_string(),
            kind: kind.to_string(),
            name: name.to_string(),
            dur_ms,
            detail,
        };
        if guard.1.len() >= CAPACITY {
            guard.1.pop_front();
        }
        guard.1.push_back(event.clone());
        event
    };
    eprintln!(
        "[trace] {} {} {} {}ms {}",
        &request_id[..request_id.len().min(8)],
        event.kind,
        event.name,
        dur_ms.unwrap_or(0),
        event.detail
    );
    let _ = app.emit("openui:trace", &event);
}

pub fn list() -> Vec<TraceEvent> {
    buffer().lock().map(|g| g.1.iter().cloned().collect()).unwrap_or_default()
}

pub fn clear() {
    if let Ok(mut g) = buffer().lock() {
        g.1.clear();
    }
}
