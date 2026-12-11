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

const POLL_TICK: Duration = Duration::from_millis(350);
const DEBOUNCE_WINDOW: Duration = Duration::from_millis(250);
const MAX_WATCH_DEPTH: usize = 4;
const MAX_TRACKED_FILES: usize = 4096;

#[derive(Debug, Clone, PartialEq, Eq)]
struct FileStamp {
    size: u64,
    mtime_ms: i64,
    file_id: Option<String>,
}

struct TrackerInner {
    watched_paths: HashSet<PathBuf>,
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
        let path = entry.path();
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if meta.is_dir() {
            let name = entry.file_name();
            let name_s = name.to_string_lossy();
            if name_s == ".git" || name_s == "node_modules" || name_s == "target" {
                continue;
            }
            scan_dir_stamps(&path, depth + 1, out);
        } else if meta.is_file() {
            out.insert(
                path,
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
        }));
        let stop_flag = Arc::new(AtomicBool::new(false));

        let inner_bg = Arc::clone(&inner);
        let stop_bg = Arc::clone(&stop_flag);

        let _ = std::thread::Builder::new()
            .name("agent-fs-watcher".to_string())
            .spawn(move || {
                // Establish initial baseline snapshot off the startup thread.
                let mut prev_stamps = HashMap::new();
                {
                    let roots_snapshot: Vec<PathBuf> = inner_bg
                        .lock()
                        .map(|g| g.watched_paths.iter().cloned().collect())
                        .unwrap_or_default();
                    for root in roots_snapshot {
                        scan_dir_stamps(&root, 0, &mut prev_stamps);
                    }
                }

                let mut pending: HashSet<String> = HashSet::new();
                let mut debounce_deadline: Option<Instant> = None;

                while !stop_bg.load(Ordering::Relaxed) {
                    std::thread::sleep(POLL_TICK);
                    if stop_bg.load(Ordering::Relaxed) {
                        break;
                    }

                    let roots_snapshot: Vec<PathBuf> = inner_bg
                        .lock()
                        .map(|g| g.watched_paths.iter().cloned().collect())
                        .unwrap_or_default();

                    let mut curr_stamps = HashMap::new();
                    for root in &roots_snapshot {
                        if root.is_dir() {
                            scan_dir_stamps(root, 0, &mut curr_stamps);
                        }
                    }

                    let delta = diff_stamps(&prev_stamps, &curr_stamps);
                    prev_stamps = curr_stamps;

                    if !delta.is_empty() {
                        for p in delta {
                            pending.insert(p);
                        }
                        if debounce_deadline.is_none() {
                            debounce_deadline = Some(Instant::now() + DEBOUNCE_WINDOW);
                        }
                    }

                    if let Some(deadline) = debounce_deadline {
                        if Instant::now() >= deadline && !pending.is_empty() {
                            let batch: Vec<String> = pending.drain().take(64).collect();
                            debounce_deadline = None;
                            on_activity(batch);
                        }
                    }
                }
            });

        Self { inner, stop_flag }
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
