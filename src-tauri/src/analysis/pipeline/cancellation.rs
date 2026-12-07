//! Cancellation registry for in-flight analysis jobs and security scans.
//!
//! A job is registered with [`track`] when it is queued; the returned guard
//! removes it when the job ends, however it ends, so ids never pile up.
//! [`mark`] only affects tracked jobs: cancelling a finished or unknown id is
//! a no-op instead of a leak. Long-running steps poll [`is_cancelled`].

use once_cell::sync::Lazy;
use std::collections::HashMap;
use std::sync::Mutex;

/// Tracked job id -> cancellation requested.
static JOBS: Lazy<Mutex<HashMap<String, bool>>> = Lazy::new(|| Mutex::new(HashMap::new()));

/// Keeps a job registered while alive; dropping it forgets the job.
#[must_use]
pub struct Tracked(String);

impl Drop for Tracked {
    fn drop(&mut self) {
        if let Ok(mut jobs) = JOBS.lock() {
            jobs.remove(&self.0);
        }
    }
}

/// Register `id` as an in-flight job. Call before spawning the job so a
/// cancel that arrives before it starts is not lost.
pub fn track(id: &str) -> Tracked {
    if let Ok(mut jobs) = JOBS.lock() {
        jobs.insert(id.to_string(), false);
    }
    Tracked(id.to_string())
}

/// Request cancellation for `id` if it is in flight. Idempotent.
pub fn mark(id: &str) {
    if let Ok(mut jobs) = JOBS.lock() {
        if let Some(cancelled) = jobs.get_mut(id) {
            *cancelled = true;
        }
    }
}

/// True if cancellation has been requested for the in-flight job `id`.
pub fn is_cancelled(id: &str) -> bool {
    JOBS.lock()
        .map(|jobs| jobs.get(id).copied().unwrap_or(false))
        .unwrap_or(false)
}

#[cfg(test)]
fn is_tracked(id: &str) -> bool {
    JOBS.lock().map(|jobs| jobs.contains_key(id)).unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mark_then_observe_then_drop() {
        let id = "test-mark-then-observe-then-drop";
        let guard = track(id);
        assert!(!is_cancelled(id));
        mark(id);
        mark(id);
        assert!(is_cancelled(id));
        drop(guard);
        assert!(!is_cancelled(id));
        assert!(!is_tracked(id));
    }

    #[test]
    fn marking_untracked_id_does_not_leak() {
        let id = "test-never-tracked";
        mark(id);
        assert!(!is_cancelled(id));
        assert!(!is_tracked(id));
    }
}
