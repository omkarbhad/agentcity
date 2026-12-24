//! Background auto-refresh watcher.
//!
//! One thread polls the single armed project and reports a settled burst of
//! changes through the `on_change` callback injected at construction. The
//! thread holds no locks during I/O; `AppHandle` emitting lives in `lib.rs`
//! so this module stays testable without a Tauri window.

use ignore::WalkBuilder;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant, UNIX_EPOCH};

pub const DEBOUNCE_WINDOW: Duration = Duration::from_millis(1500);
const ACTIVE_TICK: Duration = Duration::from_millis(2500);
const IDLE_TICK: Duration = Duration::from_secs(10);
/// Once this long without any observed change, fall back to `IDLE_TICK` polls.
const IDLE_AFTER: Duration = Duration::from_secs(60);
pub const WATCH_FILE_CAP: usize = 20_000;
/// Build outputs and VCS metadata must not trigger refreshes;
/// `lib.rs`'s status scan uses the same list.
const SKIP_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    ".next",
    "dist",
    "build",
    "__pycache__",
    ".venv",
];

/// Snapshot function seam; matches `git_fingerprint::status_fingerprint_in_dir`.
pub type GitFn = fn(&Path) -> Option<(Option<String>, String)>;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Snapshot {
    pub max_mtime_ms: u128,
    pub file_count: usize,
    pub git: Option<(Option<String>, String)>,
    pub capped: bool,
}

/// Cheap change-detection snapshot of a project directory. A deleted or
/// unreadable directory yields an empty snapshot (no panic, no error).
#[cfg(test)]
pub fn snapshot_dir(dir: &Path, git_fn: GitFn) -> Snapshot {
    snapshot_dir_with_options(dir, git_fn, true)
}

pub fn snapshot_dir_with_options(dir: &Path, git_fn: GitFn, respect_gitignore: bool) -> Snapshot {
    snapshot_dir_capped(dir, git_fn, WATCH_FILE_CAP, respect_gitignore)
}

fn snapshot_dir_capped(dir: &Path, git_fn: GitFn, cap: usize, respect_gitignore: bool) -> Snapshot {
    let git = git_fn(dir);
    if !dir.is_dir() {
        return Snapshot {
            git,
            ..Snapshot::default()
        };
    }

    let mut max_mtime_ms: u128 = 0;
    let mut file_count: usize = 0;
    let mut capped = false;

    let walker = WalkBuilder::new(dir)
        .hidden(false)
        .git_ignore(respect_gitignore)
        .git_global(false)
        .git_exclude(respect_gitignore)
        .require_git(false)
        .parents(false)
        .follow_links(false)
        .filter_entry(|entry| {
            if entry.depth() == 0 {
                return true;
            }
            if entry.file_type().is_some_and(|ft| ft.is_dir()) {
                let name = entry.file_name().to_string_lossy();
                if SKIP_DIRS.iter().any(|skip| *skip == name.as_ref()) {
                    return false;
                }
            }
            true
        })
        .build();

    'walk: for result in walker.flatten() {
        if !result.file_type().is_some_and(|ft| ft.is_file()) {
            continue;
        }
        file_count += 1;
        if file_count >= cap {
            capped = true;
            break 'walk;
        }
        if let Some(mtime) = result
            .metadata()
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        {
            max_mtime_ms = max_mtime_ms.max(mtime.as_millis());
        }
    }

    Snapshot {
        max_mtime_ms,
        file_count,
        git,
        capped,
    }
}

/// Shape used for debouncer comparisons. Arming takes a full-walk snapshot;
/// once that walk hits the cap, later polls switch to the git-only shape
/// (zero mtime/count). Both describe the same state, so capped snapshots
/// collapse to their git component: otherwise the shape change alone
/// reads as a burst and fires one tick after arming.
fn debounce_shape(snap: &Snapshot) -> Snapshot {
    if snap.capped {
        Snapshot {
            git: snap.git.clone(),
            capped: true,
            ..Snapshot::default()
        }
    } else {
        snap.clone()
    }
}

/// Fires `true` exactly once per burst, after `window` of quiet following the
/// last change, then takes that snapshot as the new baseline. Never fires
/// while disarmed.
#[derive(Debug)]
pub struct ChangeDebouncer {
    window: Duration,
    armed: bool,
    last: Option<Snapshot>,
    pending_since: Option<Instant>,
}

impl ChangeDebouncer {
    pub fn new(window: Duration) -> Self {
        Self {
            window,
            armed: false,
            last: None,
            pending_since: None,
        }
    }

    pub fn arm(&mut self, baseline: Snapshot) {
        self.armed = true;
        self.last = Some(debounce_shape(&baseline));
        self.pending_since = None;
    }

    pub fn disarm(&mut self) {
        self.armed = false;
        self.last = None;
        self.pending_since = None;
    }

    pub fn observe(&mut self, now: Instant, snap: Snapshot) -> bool {
        if !self.armed {
            return false;
        }
        let snap = debounce_shape(&snap);
        match self.last.as_ref() {
            None => {
                self.last = Some(snap);
                false
            }
            Some(prev) if *prev != snap => {
                self.last = Some(snap);
                self.pending_since = Some(now);
                false
            }
            Some(_) => match self.pending_since {
                Some(since) if now.duration_since(since) >= self.window => {
                    self.pending_since = None;
                    true
                }
                _ => false,
            },
        }
    }
}

struct LoopState {
    version: u64,
    armed_for: Option<(String, PathBuf)>,
    prior: Option<Snapshot>,
    prior_capped: bool,
    last_change_at: Instant,
}

impl LoopState {
    fn new() -> Self {
        Self {
            version: u64::MIN,
            armed_for: None,
            prior: None,
            prior_capped: false,
            last_change_at: Instant::now(),
        }
    }
}

/// Target and version live behind one lock so the watcher thread always
/// reads a consistent pair and `set_target` can notify while holding the
/// lock (separate mutexes allowed stale reads and missed
/// wakeups). The thread waits on this lock via the condvar.
struct SharedState {
    version: u64,
    target: Option<(String, PathBuf)>,
    respect_gitignore: bool,
}

struct Inner {
    state: Mutex<SharedState>,
    cvar: Condvar,
    stop: AtomicBool,
}

pub struct ProjectWatcher {
    inner: Arc<Inner>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl ProjectWatcher {
    pub fn new(
        git_fn: GitFn,
        on_change: Arc<dyn Fn(String) + Send + Sync>,
    ) -> Self {
        let inner = Arc::new(Inner {
            state: Mutex::new(SharedState {
                version: 0,
                target: None,
                respect_gitignore: true,
            }),
            cvar: Condvar::new(),
            stop: AtomicBool::new(false),
        });
        let bg_inner = Arc::clone(&inner);
        let thread = std::thread::spawn(move || Self::run(bg_inner, git_fn, on_change));
        Self {
            inner,
            thread: Some(thread),
        }
    }

    /// Arm the watcher for one project (`Some`) or go idle (`None`). Only one
    /// project is ever armed at a time.
    pub fn set_target(&self, target: Option<(String, PathBuf)>) {
        self.set_target_with_options(target, true);
    }

    pub fn set_target_with_options(&self, target: Option<(String, PathBuf)>, respect_gitignore: bool) {
        let mut guard = self
            .inner
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.target = target;
        guard.respect_gitignore = respect_gitignore;
        guard.version += 1;
        // Notify while holding the lock: a thread already waiting re-checks
        // the version under the same lock, so its wakeup cannot be missed.
        // A notify landing during snapshot I/O (before the thread waits)
        // still delays re-arming by at most the current tick.
        self.inner.cvar.notify_all();
    }

    fn take_snapshot(dir: &Path, git_fn: GitFn, capped_mode: bool, respect_gitignore: bool) -> Snapshot {
        if capped_mode {
            // Past the file cap, polls cost one `git status` instead of a full
            // walk.
            Snapshot {
                git: git_fn(dir),
                capped: true,
                ..Snapshot::default()
            }
        } else {
            snapshot_dir_with_options(dir, git_fn, respect_gitignore)
        }
    }

    fn run(
        inner: Arc<Inner>,
        git_fn: GitFn,
        on_change: Arc<dyn Fn(String) + Send + Sync>,
    ) {
        let mut debouncer = ChangeDebouncer::new(DEBOUNCE_WINDOW);
        let mut state = LoopState::new();

        while !inner.stop.load(Ordering::Relaxed) {
            let (current_version, target, respect_gitignore) = {
                let guard = inner
                    .state
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                (guard.version, guard.target.clone(), guard.respect_gitignore)
            };

            if current_version != state.version {
                state.version = current_version;
                debouncer.disarm();
                state.armed_for = None;
                state.prior = None;
                state.prior_capped = false;
                if let Some((id, dir)) = target {
                    if dir.is_dir() {
                        let snap = debounce_shape(&Self::take_snapshot(&dir, git_fn, false, respect_gitignore));
                        state.prior_capped = snap.capped;
                        debouncer.arm(snap.clone());
                        state.prior = Some(snap);
                        state.armed_for = Some((id, dir));
                        state.last_change_at = Instant::now();
                    }
                    // Deleted directory: go idle without emitting.
                }
            }

            let mut sleep = IDLE_TICK;
            if let Some((id, dir)) = state.armed_for.clone() {
                if !dir.is_dir() {
                    // Directory vanished while armed → idle, no emit.
                    debouncer.disarm();
                    state.armed_for = None;
                    state.prior = None;
                    state.prior_capped = false;
                } else {
                    let snap = debounce_shape(&Self::take_snapshot(&dir, git_fn, state.prior_capped, respect_gitignore));
                    state.prior_capped = snap.capped;
                    let changed = state.prior.as_ref().is_some_and(|prev| *prev != snap);
                    if changed {
                        state.last_change_at = Instant::now();
                    }
                    if debouncer.observe(Instant::now(), snap.clone()) {
                        on_change(id.clone());
                        state.last_change_at = Instant::now();
                    }
                    state.prior = Some(snap);
                    sleep = if state.last_change_at.elapsed() < IDLE_AFTER {
                        ACTIVE_TICK
                    } else {
                        IDLE_TICK
                    };
                }
            }

            // Interruptible sleep: wake early when the target changes or on
            // shutdown, never hold a lock across I/O (the snapshot above
            // already completed before locking).
            let version_guard = inner
                .state
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let version_guard = inner
                .cvar
                .wait_timeout(version_guard, sleep)
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .0;
            drop(version_guard);
        }

        debouncer.disarm();
    }
}

impl Drop for ProjectWatcher {
    fn drop(&mut self) {
        self.inner.stop.store(true, Ordering::Relaxed);
        {
            let _guard = self
                .inner
                .state
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            self.inner.cvar.notify_all();
        }
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::atomic::AtomicUsize;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "agentcity_watch_{}_{}_{}",
            tag,
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.subsec_nanos())
                .unwrap_or(0)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn no_git(_: &Path) -> Option<(Option<String>, String)> {
        None
    }

    #[test]
    fn snapshot_ignores_build_and_vcs_directories() {
        let dir = temp_dir("skip");
        fs::create_dir_all(dir.join("src")).unwrap();
        fs::write(dir.join("src/main.ts"), "export const a = 1;\n").unwrap();
        let base = snapshot_dir(&dir, no_git);

        // Hardcoded on purpose: pinning SKIP_DIRS membership itself, not
        // just that whatever the constant holds is skipped.
        for ignored in [
            ".git",
            "node_modules",
            "target",
            ".next",
            "dist",
            "build",
            "__pycache__",
            ".venv",
        ] {
            fs::create_dir_all(dir.join(ignored)).unwrap();
            fs::write(dir.join(ignored).join("noise.txt"), "ignored\n").unwrap();
        }
        assert_eq!(
            snapshot_dir(&dir, no_git),
            base,
            "skipped directories must not change the snapshot"
        );

        // The time is set by hand: Linux stamps files in steps of a few
        // milliseconds, so two quick writes can carry the same time.
        let source = fs::File::options().write(true).open(dir.join("src/main.ts")).unwrap();
        source.set_modified(std::time::SystemTime::now() + Duration::from_secs(1)).unwrap();
        assert_ne!(
            snapshot_dir(&dir, no_git),
            base,
            "a source edit must change the snapshot"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn snapshot_stops_and_flags_at_the_file_cap() {
        let dir = temp_dir("cap");
        for i in 0..5 {
            fs::write(dir.join(format!("f{i}.txt")), "x").unwrap();
        }
        let snap = snapshot_dir_capped(&dir, no_git, 3, true);
        assert!(snap.capped, "walk must report hitting the cap");
        assert!(
            snap.file_count <= 3,
            "walk must stop at the cap, counted {}",
            snap.file_count
        );
        let uncapped = snapshot_dir_capped(&dir, no_git, WATCH_FILE_CAP, true);
        assert!(!uncapped.capped);
        assert_eq!(uncapped.file_count, 5);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn debouncer_fires_once_per_burst_after_the_quiet_window() {
        let baseline = Snapshot {
            max_mtime_ms: 1,
            ..Snapshot::default()
        };
        let mut deb = ChangeDebouncer::new(DEBOUNCE_WINDOW);
        deb.arm(baseline.clone());

        let t0 = Instant::now();
        let a = Snapshot {
            max_mtime_ms: 2,
            ..Snapshot::default()
        };
        let b = Snapshot {
            max_mtime_ms: 3,
            ..Snapshot::default()
        };
        assert!(!deb.observe(t0, a.clone()), "change inside window keeps waiting");
        assert!(
            !deb.observe(t0 + Duration::from_millis(300), b.clone()),
            "later change restarts the window"
        );
        assert!(
            !deb.observe(t0 + Duration::from_millis(1700), b.clone()),
            "still under 1500 ms of quiet since the last change"
        );
        assert!(
            deb.observe(t0 + Duration::from_millis(1801), b.clone()),
            "fires once after 1500 ms of quiet"
        );
        assert!(
            !deb.observe(t0 + Duration::from_millis(5000), b.clone()),
            "never fires twice for one burst"
        );

        deb.disarm();
        let c = Snapshot {
            max_mtime_ms: 99,
            ..Snapshot::default()
        };
        assert!(!deb.observe(t0 + Duration::from_millis(6000), c.clone()));
        assert!(
            !deb.observe(t0 + Duration::from_millis(99_000), c),
            "disarmed debouncer never fires"
        );
    }

    #[test]
    fn snapshot_of_deleted_dir_is_empty_and_debouncer_does_not_fire() {
        let dir = temp_dir("gone");
        fs::write(dir.join("f.txt"), "x").unwrap();
        let present = snapshot_dir(&dir, no_git);
        fs::remove_dir_all(&dir).unwrap();

        let empty = snapshot_dir(&dir, no_git);
        assert_eq!(
            empty,
            Snapshot::default(),
            "deleted directory must give the empty snapshot"
        );

        let mut deb = ChangeDebouncer::new(DEBOUNCE_WINDOW);
        deb.arm(empty.clone());
        assert!(!deb.observe(Instant::now(), empty.clone()));
        assert!(!deb.observe(Instant::now() + DEBOUNCE_WINDOW * 2, empty));
        assert!(present.file_count > 0);
    }

    #[test]
    fn capped_baseline_does_not_fire_on_git_only_poll_shape() {
        // Regression: arming takes a full-walk snapshot; when
        // the walk hits the cap, later polls switch to the git-only shape
        // (zero mtime/count). That shape change alone must not read as a
        // burst of changes and fire ~one tick after arming.
        let dir = temp_dir("capshape");
        for i in 0..5 {
            fs::write(dir.join(format!("f{i}.txt")), "x").unwrap();
        }
        let walk_baseline = snapshot_dir_capped(&dir, no_git, 3, true);
        assert!(walk_baseline.capped, "baseline walk must hit the cap");
        let git_only = Snapshot {
            git: no_git(&dir),
            capped: true,
            ..Snapshot::default()
        };

        let mut deb = ChangeDebouncer::new(DEBOUNCE_WINDOW);
        deb.arm(walk_baseline);
        let t0 = Instant::now();
        assert!(
            !deb.observe(t0, git_only.clone()),
            "git-only poll after a capped walk is not a change"
        );
        assert!(
            !deb.observe(t0 + DEBOUNCE_WINDOW * 2, git_only),
            "capped baseline must never fire without a real change"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn no_target_means_no_callback_calls() {
        // The thread must never emit while idle: set_target(None) is the
        // initial state, and nothing is armed.
        let calls = Arc::new(AtomicUsize::new(0));
        let calls_cb = Arc::clone(&calls);
        let watcher = ProjectWatcher::new(no_git, Arc::new(move |_| {
            calls_cb.fetch_add(1, Ordering::Relaxed);
        }));
        watcher.set_target(None);
        std::thread::sleep(Duration::from_millis(50));
        assert_eq!(calls.load(Ordering::Relaxed), 0);
        drop(watcher);
    }
}
