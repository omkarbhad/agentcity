use serde::{Deserialize, Serialize};
use std::path::Path;

/// Git state the analyzer saw when a run *started*. Saved only when the run
/// reaches `COMPLETED`, so it is the "last analyzed" baseline that
/// `check_project_status_impl` compares against.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GitFingerprint {
    pub head: Option<String>,
    pub status_hash: String,
    /// RFC 3339 capture instant; also the mtime cutoff for the file scan.
    /// Excluded from staleness comparisons (see `compute_project_staleness`).
    pub started_at: String,
}

/// Inline 64-bit FNV-1a. Used instead of `DefaultHasher` because the digest is
/// persisted, and `DefaultHasher` gives no stability guarantee across releases.
pub fn fnv1a64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &byte in bytes {
        hash ^= byte as u64;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

/// The single hex rendering of a status digest; both the fingerprint capture
/// and the status check derive it from the same `git status --porcelain=v1 -z`
/// bytes through this function.
pub fn status_hash(bytes: &[u8]) -> String {
    format!("{:016x}", fnv1a64(bytes))
}

/// `git` with repository settings that could run programs switched off,
/// matching the existing `git_command` in `lib.rs`.
fn git_std(dir: &Path) -> std::process::Command {
    let mut command = super::process::std_command("git");
    command
        .arg("-C")
        .arg(dir)
        .arg("-c")
        .arg("core.quotepath=off")
        .arg("-c")
        .arg("core.fsmonitor=false")
        .arg("-c")
        .arg("core.hooksPath=/dev/null");
    command
}

fn run_git_bytes(dir: &Path, args: &[&str]) -> Option<Vec<u8>> {
    let output = git_std(dir).args(args).output().ok()?;
    if !output.status.success() {
        return None;
    }
    Some(output.stdout)
}

/// Current `(head, fnv1a status digest)` of a local git repo, or `None` when
/// `dir` is not a readable git status source (missing dir, no git, failure).
/// The digest is over `git status --porcelain=v1 -z` output bytes.
pub fn status_fingerprint_in_dir(dir: &Path) -> Option<(Option<String>, String)> {
    if !dir.is_dir() {
        return None;
    }
    let status = run_git_bytes(dir, &["status", "--porcelain=v1", "-z"])?;
    // An empty repository (no commits yet) still has a status; `head` is None.
    let head = run_git_bytes(dir, &["rev-parse", "HEAD"])
        .and_then(|out| String::from_utf8(out).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    Some((head, status_hash(&status)))
}

/// Capture the fingerprint of what the analyzer is about to see. `None` when
/// git is missing or the directory is unreadable, so the run still completes.
pub fn capture(dir: &Path) -> Option<GitFingerprint> {
    let (head, status_hash) = status_fingerprint_in_dir(dir)?;
    Some(GitFingerprint {
        head,
        status_hash,
        started_at: chrono::Utc::now().to_rfc3339(),
    })
}

/// The staleness rule (contract invariants):
/// - `changed_files > 0` → stale (a file newer than the analysis start).
/// - Both fingerprints present → stale iff `head` or `status_hash` differs.
///   `started_at` never participates; `current` is a bare tuple so it cannot
///   sneak in by struct equality.
/// - No saved fingerprint → the old fallback rule (`dirty_count > 0` once
///   `changed_files` is 0), so pre-upgrade projects behave as before until
///   their next completed refresh.
pub fn compute_project_staleness(
    changed_files: usize,
    dirty_count: usize,
    current: Option<&(Option<String>, String)>,
    saved: Option<&GitFingerprint>,
) -> bool {
    if changed_files > 0 {
        return true;
    }
    if let (Some((current_head, current_hash)), Some(saved)) = (current, saved) {
        return &saved.head != current_head || &saved.status_hash != current_hash;
    }
    dirty_count > 0
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn temp_dir(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "codecity_git_fp_{}_{}_{}",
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

    fn git(dir: &Path, args: &[&str]) {
        let ok = std::process::Command::new("git")
            .args(args)
            .current_dir(dir)
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
        assert!(ok, "git {args:?} failed in {}", dir.display());
    }

    fn init_repo(dir: &Path) {
        git(dir, &["init", "-q"]);
        git(dir, &["config", "user.email", "t@t.local"]);
        git(dir, &["config", "user.name", "Test"]);
        fs::write(dir.join("a.txt"), "hello\n").unwrap();
        git(dir, &["add", "a.txt"]);
        git(dir, &["commit", "-q", "--no-verify", "-m", "init"]);
    }

    #[test]
    fn fnv1a64_matches_published_vectors() {
        assert_eq!(fnv1a64(b""), 0xcbf2_9ce4_8422_2325);
        assert_eq!(fnv1a64(b"a"), 0xaf63_dc4c_8601_ec8c);
        assert_eq!(fnv1a64(b"foobar"), 0x8594_4171_f739_67e8);
    }

    #[test]
    fn status_fingerprint_is_stable_and_tracks_worktree_and_head() {
        let dir = temp_dir("stable");
        init_repo(&dir);

        let base = status_fingerprint_in_dir(&dir).expect("fingerprint after init");
        assert_eq!(
            status_fingerprint_in_dir(&dir).unwrap(),
            base,
            "same working tree must give the same fingerprint"
        );

        fs::write(dir.join("new.txt"), "untracked\n").unwrap();
        let after_add = status_fingerprint_in_dir(&dir).unwrap();
        assert_eq!(after_add.0, base.0, "head must be unchanged");
        assert_ne!(
            after_add.1, base.1,
            "a new untracked file must change the status hash"
        );

        git(&dir, &["add", "new.txt"]);
        git(&dir, &["commit", "-q", "--no-verify", "-m", "add new"]);
        let after_commit = status_fingerprint_in_dir(&dir).unwrap();
        assert_ne!(after_commit.0, base.0, "head must differ after commit");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn status_fingerprint_is_none_outside_a_git_repo_and_when_dir_is_gone() {
        let dir = temp_dir("nongit");
        assert!(status_fingerprint_in_dir(&dir).is_none());
        let _ = fs::remove_dir_all(&dir);

        // `capture` on a deleted directory must return None, not panic.
        assert!(capture(&dir).is_none());
    }

    #[test]
    fn stored_fingerprint_json_roundtrips_and_corrupt_values_parse_to_none() {
        let fp = GitFingerprint {
            head: Some("abc".into()),
            status_hash: "0000000000000001".into(),
            started_at: "2026-12-16T00:00:00+00:00".into(),
        };
        let json = serde_json::to_string(&fp).unwrap();
        assert_eq!(serde_json::from_str::<GitFingerprint>(&json).ok(), Some(fp));
        // `get_project_git_fingerprint` maps any parse error to None (fallback
        // rule). Corrupt values and the pre-rename `status_digest` format must
        // both land there instead of erroring or half-parsing.
        assert!(serde_json::from_str::<GitFingerprint>("{not json").is_err());
        assert!(
            serde_json::from_str::<GitFingerprint>(
                r#"{"head":"x","status_digest":"y","started_at":"z"}"#
            )
            .is_err()
        );
    }

    #[test]
    fn compute_project_staleness_follows_the_pinned_rule_table() {
        let current = (Some("h".to_string()), "s".to_string());
        let saved = GitFingerprint {
            head: Some("h".into()),
            status_hash: "s".into(),
            started_at: "2026-12-16T00:00:00+00:00".into(),
        };

        // Dirty working tree that still matches the saved fingerprint → not stale.
        assert!(!compute_project_staleness(0, 5, Some(&current), Some(&saved)));
        // Any file newer than the analysis start wins.
        assert!(compute_project_staleness(1, 0, Some(&current), Some(&saved)));
        // HEAD differs (new commits) → stale.
        let moved_head = (Some("h2".to_string()), "s".to_string());
        assert!(compute_project_staleness(0, 0, Some(&moved_head), Some(&saved)));
        // Status differs → stale.
        let moved_status = (Some("h".to_string()), "s2".to_string());
        assert!(compute_project_staleness(0, 0, Some(&moved_status), Some(&saved)));
        // started_at must never affect the comparison.
        let rebased_saved = GitFingerprint {
            started_at: "2026-01-01T00:00:00+00:00".into(),
            ..saved.clone()
        };
        assert!(!compute_project_staleness(
            0,
            9,
            Some(&current),
            Some(&rebased_saved)
        ));
        // No saved fingerprint → old fallback rule.
        assert!(compute_project_staleness(0, 1, Some(&current), None));
        assert!(!compute_project_staleness(0, 0, Some(&current), None));
        // No git at all (current None) → fallback rule too.
        assert!(compute_project_staleness(0, 2, None, None));
        assert!(!compute_project_staleness(0, 0, None, Some(&saved)));
    }
}
