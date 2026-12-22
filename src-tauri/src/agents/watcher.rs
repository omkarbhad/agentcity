//! Live filesystem watcher for enabled provider roots & `~/.agentcity/trails/`.
//!
//! Uses a lightweight cross-platform metadata/mtime watcher on a dedicated background thread
//! (zero FD exhaustion on large directories, zero DB mutex held during filesystem I/O).
//! Debounces bursts (250ms) and emits Tauri `"agents:activity"` notifications so the UI
//! refreshes immediately without heavy transcript polling.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::json;
use tauri::{AppHandle, Emitter};

use crate::agents::providers::{file_identity, file_mtime_ms};
use crate::agents::registry;
use crate::analysis::Database;

const ACTIVE_POLL_TICK: Duration = Duration::from_millis(1_500);
const WARM_POLL_TICK: Duration = Duration::from_secs(5);
const IDLE_POLL_TICK: Duration = Duration::from_secs(15);
const SLEEP_SLICE: Duration = Duration::from_millis(250);
const DEBOUNCE_WINDOW: Duration = Duration::from_millis(250);
/// The window polls agent activity every 10s while its overlay is on. Past this long without
/// a request nobody is listening, so scanning stops until the next one.
const WANTED_FOR: Duration = Duration::from_secs(30);
const MAX_WATCH_DEPTH: usize = 3;
const MAX_TRACKED_FILES: usize = 1024;

fn is_watchable_file(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".jsonl")
        || lower.ends_with(".json")
        || lower.ends_with(".db")
        || lower.ends_with(".db-wal")
        || lower.ends_with(".vscdb")
        || lower.ends_with(".vscdb-wal")
        || lower.ends_with(".md")
        || lower.ends_with(".log")
}

fn is_ignored_dir(name: &str) -> bool {
    matches!(
        name,
        ".git"
            | "node_modules"
            | "target"
            | "browser_sandbox"
            | "browser_evidence"
            | "scratch"
            | "Cache"
            | "CachedData"
            | "GPUCache"
            | "Code Cache"
            | "DawnCache"
            | "ShaderCache"
            | ".user_uploaded"
    )
}

fn sleep_interruptible(duration: Duration, stop_flag: &AtomicBool) -> bool {
    let deadline = Instant::now() + duration;
    while !stop_flag.load(Ordering::Relaxed) {
        let now = Instant::now();
        if now >= deadline {
            return true;
        }
        std::thread::sleep(SLEEP_SLICE.min(deadline - now));
    }
    false
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct FileStamp {
    size: u64,
    mtime_ms: i64,
    file_id: Option<String>,
}

struct TrackerInner {
    watched_paths: HashSet<PathBuf>,
    wanted_until: Option<Instant>,
}

/// Managed in Tauri `AppState` to push `"agents:activity"` events when transcripts,
/// drop-folder JSONL files, or third-party SQLite DBs change on disk.
#[derive(Clone)]
pub struct AgentTracker {
    inner: Arc<Mutex<TrackerInner>>,
    stop_flag: Arc<AtomicBool>,
}

fn scan_dir_stamps(
    dir: &Path,
    depth: usize,
    out: &mut HashMap<PathBuf, FileStamp>,
) {
    if depth > MAX_WATCH_DEPTH || out.len() >= MAX_TRACKED_FILES {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        if out.len() >= MAX_TRACKED_FILES {
            break;
        }
        let name = entry.file_name();
        let name_s = name.to_string_lossy();
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_dir() {
            if is_ignored_dir(&name_s) {
                continue;
            }
            scan_dir_stamps(&entry.path(), depth + 1, out);
        } else if file_type.is_file() && is_watchable_file(&name_s) {
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            out.insert(
                entry.path(),
                FileStamp {
                    size: meta.len(),
                    mtime_ms: file_mtime_ms(&meta),
                    file_id: file_identity(&meta),
                },
            );
        }
    }
}

fn diff_stamps(
    prev: &HashMap<PathBuf, FileStamp>,
    curr: &HashMap<PathBuf, FileStamp>,
) -> Vec<String> {
    let mut changed = Vec::new();
    for (path, stamp) in curr {
        if prev.get(path) != Some(stamp) {
            changed.push(path.to_string_lossy().into_owned());
        }
    }
    for path in prev.keys() {
        if !curr.contains_key(path) {
            changed.push(path.to_string_lossy().into_owned());
        }
    }
    changed
}

impl AgentTracker {
    pub fn start(db: &Database, app_handle: AppHandle) -> Self {
        let initial_roots = registry::watchable_provider_roots(db);
        Self::start_with_callback(
            initial_roots,
            Arc::new(move |changed: Vec<String>| {
                let payload = json!({
                    "source": "watcher",
                    "paths": changed,
                    "tsMs": chrono::Utc::now().timestamp_millis(),
                });
                let _ = app_handle.emit("agents:activity", &payload);
            }),
        )
    }

    pub fn start_with_callback<F>(roots: Vec<PathBuf>, on_activity: Arc<F>) -> Self
    where
        F: Fn(Vec<String>) + Send + Sync + 'static,
    {
        let existing_roots: HashSet<PathBuf> = roots.into_iter().filter(|p| p.is_dir()).collect();
        let inner = Arc::new(Mutex::new(TrackerInner {
            watched_paths: existing_roots,
            wanted_until: None,
        }));
        let stop_flag = Arc::new(AtomicBool::new(false));

        let inner_bg = Arc::clone(&inner);
        let stop_bg = Arc::clone(&stop_flag);

        let _ = std::thread::Builder::new()
            .name("agent-fs-watcher".to_string())
            .spawn(move || {
                // `None` until the first scan, and again after a pause: that scan is only a baseline.
                let mut prev_stamps: Option<HashMap<PathBuf, FileStamp>> = None;
                let mut pending: HashSet<String> = HashSet::new();
                let mut debounce_deadline: Option<Instant> = None;
                let mut last_activity_at = Instant::now();

                while !stop_bg.load(Ordering::Relaxed) {
                    let wanted_roots = inner_bg.lock().ok().and_then(|g| {
                        let wanted = g.wanted_until.is_some_and(|until| Instant::now() < until);
                        wanted.then(|| g.watched_paths.iter().cloned().collect::<Vec<_>>())
                    });
                    let Some(roots) = wanted_roots else {
                        prev_stamps = None;
                        pending.clear();
                        debounce_deadline = None;
                        std::thread::sleep(SLEEP_SLICE);
                        continue;
                    };

                    let mut curr_stamps = HashMap::new();
                    for root in &roots {
                        scan_dir_stamps(root, 0, &mut curr_stamps);
                    }
                    let delta = match &prev_stamps {
                        Some(prev) => diff_stamps(prev, &curr_stamps),
                        None => Vec::new(),
                    };
                    prev_stamps = Some(curr_stamps);

                    if !delta.is_empty() {
                        last_activity_at = Instant::now();
                        pending.extend(delta);
                        if debounce_deadline.is_none() {
                            debounce_deadline = Some(Instant::now() + DEBOUNCE_WINDOW);
                        }
                    }
                    if debounce_deadline.is_some_and(|deadline| Instant::now() >= deadline) {
                        debounce_deadline = None;
                        on_activity(pending.drain().take(64).collect());
                    }

                    let idle_for = last_activity_at.elapsed();
                    let tick = if debounce_deadline.is_some() {
                        DEBOUNCE_WINDOW
                    } else if idle_for < Duration::from_secs(15) {
                        ACTIVE_POLL_TICK
                    } else if idle_for < Duration::from_secs(60) {
                        WARM_POLL_TICK
                    } else {
                        IDLE_POLL_TICK
                    };
                    if !sleep_interruptible(tick, &stop_bg) {
                        break;
                    }
                }
            });

        Self { inner, stop_flag }
    }

    /// Keeps the scan running for a while; called whenever the window asks for agent activity.
    pub fn keep_watching(&self) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.wanted_until = Some(Instant::now() + WANTED_FOR);
        }
    }

    /// Synchronizes watched directories after profiles are added, toggled, or deleted.
    /// Never fails startup or RPCs if a directory does not exist on disk yet.
    pub fn refresh_watches(&self, db: &Database) {
        let desired: HashSet<PathBuf> = registry::watchable_provider_roots(db)
            .into_iter()
            .filter(|p| p.is_dir())
            .collect();
        if let Ok(mut guard) = self.inner.lock() {
            guard.watched_paths = desired;
        }
    }

    #[cfg(test)]
    pub fn watched_count(&self) -> usize {
        self.inner
            .lock()
            .map(|g| g.watched_paths.len())
            .unwrap_or(0)
    }

    #[cfg(test)]
    pub fn stop(&self) {
        self.stop_flag.store(true, Ordering::Relaxed);
    }
}

impl Drop for AgentTracker {
    fn drop(&mut self) {
        if Arc::strong_count(&self.stop_flag) == 2 {
            // Only self + background thread hold references -> signal shutdown.
            self.stop_flag.store(true, Ordering::Relaxed);
        }
    }
}
