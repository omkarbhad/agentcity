//! Agent trail engine: incremental multi-provider transcript & DB tailing,
//! SQLite persistence via `analysis::Database`, secret redaction, and throttled git status.

pub mod ingest;
pub mod providers;
pub mod registry;
pub mod turn;
pub mod types;
pub mod watcher;

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};

use once_cell::sync::Lazy;
use rayon::prelude::*;

use crate::agents::providers::{strip_verbatim_prefix, ProviderPollOutput, SESSION_WINDOW_MS};
use crate::agents::types::{
    session_from_db_record, AgentActivity, AgentHookSnippet, AgentProfile, AgentSession,
    AgentSourceKind, DiscoveredAgent, TestProfileResult,
};
use crate::analysis::Database;

const GIT_REFRESH_INTERVAL: Duration = Duration::from_secs(10);

struct GitRootCache {
    prefix: String,
    index_path: Option<PathBuf>,
    last_index_mtime: Option<SystemTime>,
    last_run: Instant,
    uncommitted: Vec<String>,
}

static GIT_CACHE: Lazy<Mutex<HashMap<PathBuf, GitRootCache>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));

/// Runs one incremental poll across all Phase A providers for `root`, persists
/// new events & cursors in one short `BEGIN IMMEDIATE` transaction (when `project_id`
/// is known), and returns live sessions, throttled uncommitted git paths, and profiles.
pub fn activity(db: &Database, project_id: Option<&str>, root: &Path) -> AgentActivity {
    let root = strip_verbatim_prefix(root);
    let now_ms = chrono::Utc::now().timestamp_millis();

    // 1. Snapshot cursors, profiles, and local project roots under brief locks, then release.
    let cursors = match project_id {
        Some(pid) => db.load_agent_cursors_for_project(pid).unwrap_or_default(),
        None => HashMap::new(),
    };
    let all_projects = db.local_project_roots().unwrap_or_default();
    let profiles = registry::merged_profiles(db);
    let enabled_builtins: HashSet<&str> = profiles
        .iter()
        .filter(|p| p.builtin && p.enabled)
        .map(|p| p.id.as_str())
        .collect();

    // 2. Parse all enabled providers in parallel completely off-lock.
    let builtin_ids: Vec<&str> = enabled_builtins.iter().copied().collect();
    let custom_profiles: Vec<&AgentProfile> = profiles
        .iter()
        .filter(|profile| {
            !profile.builtin
                && profile.enabled
                && matches!(
                    profile.source_kind,
                    AgentSourceKind::Jsonl | AgentSourceKind::Regex | AgentSourceKind::Sqlite
                )
        })
        .collect();

    let mut builtin_outputs: Vec<ProviderPollOutput> = builtin_ids
        .par_iter()
        .map(|&id| match id {
            "claude" => providers::claude::poll_default(project_id, &root, &cursors, now_ms),
            "codex" => providers::codex::poll_default(project_id, &root, &cursors, now_ms),
            "cursor" => providers::cursor::poll_default(project_id, &root, &cursors, now_ms),
            "opencode" => providers::opencode::poll_default(project_id, &root, &cursors, now_ms),
            "antigravity" => {
                providers::antigravity::poll_default(project_id, &root, &cursors, now_ms)
            }
            "gemini-cli" => {
                providers::gemini_cli::poll_default(project_id, &root, &cursors, now_ms)
            }
            "cline" => providers::vscode_ext::poll_cline_default(project_id, &root, &cursors, now_ms),
            "roo-code" => {
                providers::vscode_ext::poll_roo_default(project_id, &root, &cursors, now_ms)
            }
            "windsurf" => {
                providers::vscode_ext::poll_windsurf_default(project_id, &root, &cursors, now_ms)
            }
            "copilot" => providers::copilot::poll_default(project_id, &root, &cursors, now_ms),
            "aider" => providers::aider::poll_default(project_id, &root, &cursors, now_ms),
            "goose" => providers::goose::poll_default(project_id, &root, &cursors, now_ms),
            "amp" => providers::amp::poll_default(project_id, &root, &cursors, now_ms),
            "zed" => providers::zed::poll_default(project_id, &root, &cursors, now_ms),
            _ => ProviderPollOutput::default(),
        })
        .collect();

    let dropfolder_out = providers::dropfolder::poll_default(
        project_id,
        &root,
        &all_projects,
        &cursors,
        now_ms,
    );
    let custom_outputs: Vec<ProviderPollOutput> = custom_profiles
        .par_iter()
        .map(|profile| {
            providers::custom::poll_custom_profile(
                profile,
                project_id,
                &root,
                &cursors,
                now_ms,
                true,
            )
        })
        .collect();

    let mut combined = ProviderPollOutput::default();
    for out in builtin_outputs.drain(..) {
        combined.extend(out);
    }
    combined.extend(dropfolder_out);
    for out in custom_outputs {
        combined.extend(out);
    }

    // 3. Persist new events + cursor updates in a single short BEGIN IMMEDIATE transaction.
    let mut sessions: Vec<AgentSession> = if let Some(pid) = project_id {
        if !combined.writes.is_empty() {
            if let Err(err) = db.commit_agent_poll_batch(&combined.writes) {
                log::warn!("Failed to persist agent poll batch for {pid}: {err}");
            }
        }
        let window_start_ms = now_ms.saturating_sub(SESSION_WINDOW_MS);
        db.agent_sessions_for_project(pid, Some(window_start_ms), None)
            .unwrap_or_default()
            .into_iter()
            .map(|row| session_from_db_record(row, now_ms))
            .collect()
    } else {
        combined.ephemeral_sessions
    };

    add_t3_code(&enabled_builtins, project_id, &root, now_ms.saturating_sub(SESSION_WINDOW_MS), now_ms, &mut sessions);
    sessions.retain(|session| !session.events.is_empty());
    sessions.sort_by(|a, b| {
        a.idle_seconds
            .cmp(&b.idle_seconds)
            .then_with(|| a.id.cmp(&b.id))
    });

    // 4. Throttled git status (completely off DB lock).
    let uncommitted = uncommitted_files_throttled(&root, combined.produced_new_edits);

    AgentActivity {
        sessions,
        uncommitted,
        profiles,
    }
}

/// T3 Code runs other agents, so its threads join their sessions.
fn add_t3_code(
    enabled: &HashSet<&str>,
    project_id: Option<&str>,
    root: &Path,
    since_ms: i64,
    now_ms: i64,
    sessions: &mut Vec<AgentSession>,
) {
    if !enabled.contains(providers::t3code::APP_ID) {
        return;
    }
    if let Some(db) = providers::t3code::default_db_path() {
        let shows = |agent: &str| enabled.contains(agent) || !types::is_builtin_agent_id(agent);
        providers::t3code::add_sessions(&db, project_id, root, since_ms, now_ms, &shows, sessions);
    }
}

/// Reads persisted sessions + ordered trails from SQLite beyond the live 12h window.
pub fn sessions_history(
    db: &Database,
    project_id: &str,
    limit: Option<usize>,
) -> Result<Vec<AgentSession>, String> {
    let now_ms = chrono::Utc::now().timestamp_millis();
    let rows = db.agent_sessions_for_project(project_id, None, limit)?;
    let mut sessions: Vec<AgentSession> = rows
        .into_iter()
        .map(|row| session_from_db_record(row, now_ms))
        .filter(|s| !s.events.is_empty())
        .collect();
    sessions.sort_by(|a, b| {
        a.idle_seconds
            .cmp(&b.idle_seconds)
            .then_with(|| a.id.cmp(&b.id))
    });
    Ok(sessions)
}

pub fn discover_pc_agents(db: &Database, root: Option<&Path>) -> Vec<DiscoveredAgent> {
    registry::discover_pc_agents(db, root)
}

pub fn list_profiles(db: &Database) -> Vec<AgentProfile> {
    registry::merged_profiles(db)
}

pub fn upsert_profile(db: &Database, profile: AgentProfile) -> Result<AgentProfile, String> {
    registry::upsert_profile(db, profile)
}

pub fn delete_profile(db: &Database, id: &str) -> Result<(), String> {
    registry::delete_profile(db, id)
}

pub fn test_profile(
    profile: &AgentProfile,
    sample_path: &Path,
    root: &Path,
) -> TestProfileResult {
    providers::custom::test_profile(profile, sample_path, root)
}

pub fn hook_snippet(agent_id: &str, port: u16, token: &str) -> AgentHookSnippet {
    ingest::hook_snippet(agent_id, port, token)
}

// ── Throttled Git Status ───────────────────────────────────────────────────

fn find_git_index_path(root: &Path) -> Option<PathBuf> {
    let mut cur = Some(root);
    while let Some(dir) = cur {
        let dot_git = dir.join(".git");
        if dot_git.is_dir() {
            return Some(dot_git.join("index"));
        }
        if dot_git.is_file() {
            if let Ok(content) = fs::read_to_string(&dot_git) {
                if let Some(rest) = content.trim().strip_prefix("gitdir:") {
                    let gitdir = Path::new(rest.trim());
                    let resolved = if gitdir.is_absolute() {
                        gitdir.to_path_buf()
                    } else {
                        dir.join(gitdir)
                    };
                    return Some(resolved.join("index"));
                }
            }
            return None;
        }
        cur = dir.parent();
    }
    None
}

fn read_git_prefix(root: &Path) -> String {
    crate::analysis::pipeline::process::std_command("git")
        .arg("-C")
        .arg(root)
        .args(["rev-parse", "--show-prefix"])
        .output()
        .ok()
        .filter(|out| out.status.success())
        .map(|out| String::from_utf8_lossy(&out.stdout).trim().to_string())
        .unwrap_or_default()
}

fn run_git_status(root: &Path, prefix: &str) -> Vec<String> {
    let Ok(output) = crate::analysis::pipeline::process::git(root)
        .args([
            "status",
            "--porcelain",
            "-z",
            "--untracked-files=all",
        ])
        .output()
    else {
        return Vec::new();
    };
    if !output.status.success() {
        return Vec::new();
    }

    let text = String::from_utf8_lossy(&output.stdout);
    let mut entries = text.split('\0');
    let mut paths = Vec::new();
    while let Some(entry) = entries.next() {
        if entry.len() < 4 {
            continue;
        }
        let (status, path) = entry.split_at(3);
        // A rename or copy is followed by its old path as a separate entry.
        if status.starts_with('R') || status.starts_with('C') {
            entries.next();
        }
        if let Some(relative) = path.strip_prefix(prefix) {
            paths.push(relative.to_string());
        }
    }
    paths
}

/// Caches `git rev-parse --show-prefix` once per root and reruns `git status`
/// only when `.git/index` mtime changed, a transcript produced new edit events,
/// or 10 seconds have elapsed.
pub fn uncommitted_files_throttled(root: &Path, produced_new_edits: bool) -> Vec<String> {
    uncommitted_files_throttled_with_now(root, produced_new_edits, Instant::now())
}

fn uncommitted_files_throttled_with_now(
    root: &Path,
    produced_new_edits: bool,
    now: Instant,
) -> Vec<String> {
    let cached_snapshot = {
        let guard = GIT_CACHE.lock().ok();
        guard.and_then(|map| {
            map.get(root).map(|entry| {
                (
                    entry.prefix.clone(),
                    entry.index_path.clone(),
                    entry.last_index_mtime,
                    entry.last_run,
                    entry.uncommitted.clone(),
                )
            })
        })
    };

    if let Some((prefix, index_path, last_index_mtime, last_run, cached_files)) = cached_snapshot {
        let curr_index_mtime = index_path
            .as_deref()
            .and_then(|p| fs::metadata(p).ok())
            .and_then(|m| m.modified().ok());
        let index_changed = curr_index_mtime != last_index_mtime;
        let expired = now.saturating_duration_since(last_run) >= GIT_REFRESH_INTERVAL;

        if !produced_new_edits && !index_changed && !expired {
            return cached_files;
        }

        let fresh = run_git_status(root, &prefix);
        if let Ok(mut map) = GIT_CACHE.lock() {
            map.insert(
                root.to_path_buf(),
                GitRootCache {
                    prefix,
                    index_path,
                    last_index_mtime: curr_index_mtime,
                    last_run: now,
                    uncommitted: fresh.clone(),
                },
            );
        }
        return fresh;
    }

    // First poll for this root: resolve prefix and `.git/index` path once.
    let prefix = read_git_prefix(root);
    let index_path = find_git_index_path(root);
    let curr_index_mtime = index_path
        .as_deref()
        .and_then(|p| fs::metadata(p).ok())
        .and_then(|m| m.modified().ok());
    let uncommitted = run_git_status(root, &prefix);

    if let Ok(mut map) = GIT_CACHE.lock() {
        map.insert(
            root.to_path_buf(),
            GitRootCache {
                prefix,
                index_path,
                last_index_mtime: curr_index_mtime,
                last_run: now,
                uncommitted: uncommitted.clone(),
            },
        );
    }
    uncommitted
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    use crate::agents::providers::{
        aider, amp, antigravity, claude, codex, copilot, cursor, custom, dropfolder, gemini_cli,
        goose, opencode, read_incremental_lines, redact_and_cap_summary, relative_to_root,
        vscode_ext, zed,
    };
    use crate::agents::turn::TurnState;
    use crate::agents::types::{
        build_session_from_events, builtin_profiles, format_ts_ms, make_session_id, AgentEvent,
        AgentEventKind, AgentProfile, AgentSourceKind,
    };
    use crate::analysis::db::AgentCursorRecord;

    fn temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "agentcity-agents-test-{label}-{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn fixture_dir() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("tests")
            .join("fixtures")
            .join("agents")
    }

    #[test]
    fn paths_outside_the_project_are_dropped() {
        let root = Path::new("/work/app");
        assert_eq!(
            relative_to_root(root, "/work/app/src/main.rs", None).as_deref(),
            Some("src/main.rs")
        );
        assert_eq!(relative_to_root(root, "/work/other/main.rs", None), None);
        assert_eq!(
            relative_to_root(root, "src/lib.rs", Some(Path::new("/work/app"))).as_deref(),
            Some("src/lib.rs")
        );
        assert_eq!(relative_to_root(root, "src/lib.rs", None), None);
        assert_eq!(relative_to_root(root, "/work/app", None), None);
        assert_eq!(
            relative_to_root(root, "/work/app/../other/main.rs", None),
            None
        );
    }

    #[test]
    fn claude_folder_names_replace_punctuation() {
        assert_eq!(
            claude::claude_folder_name(Path::new("/Users/me/my.app_x")),
            "-Users-me-my-app-x"
        );
    }

    #[test]
    fn codex_patch_lines_name_their_files() {
        let line = r#"{"payload":{"input":"*** Begin Patch\n*** Update File: src/a.ts\n@@\n*** Add File: /work/app/b.ts\n*** Delete File: src/c.ts\n"}}"#;
        let ops: Vec<(&str, &str)> = codex::CODEX_PATCH_FILE
            .captures_iter(line)
            .map(|c| (c.get(1).unwrap().as_str(), c.get(2).unwrap().as_str()))
            .collect();
        assert_eq!(
            ops,
            [
                ("Update", "src/a.ts"),
                ("Add", "/work/app/b.ts"),
                ("Delete", "src/c.ts"),
            ]
        );
    }

    #[test]
    fn an_edit_after_a_read_marks_the_file_edited_and_current() {
        let t1 = 1_780_000_001_000i64;
        let t2 = 1_780_000_002_000i64;
        let t3 = 1_780_000_003_000i64;
        let events = vec![
            AgentEvent {
                seq: 1,
                ts_ms: t1,
                at: format_ts_ms(t1),
                kind: AgentEventKind::Read,
                file_path: Some("a.ts".into()),
                tool_name: "Read".into(),
                summary: None,
                lines_added: None,
                lines_removed: None,
            },
            AgentEvent {
                seq: 2,
                ts_ms: t2,
                at: format_ts_ms(t2),
                kind: AgentEventKind::Edit,
                file_path: Some("b.ts".into()),
                tool_name: "Edit".into(),
                summary: None,
                lines_added: Some(1),
                lines_removed: Some(1),
            },
            AgentEvent {
                seq: 3,
                ts_ms: t3,
                at: format_ts_ms(t3),
                kind: AgentEventKind::Edit,
                file_path: Some("a.ts".into()),
                tool_name: "Edit".into(),
                summary: None,
                lines_added: Some(2),
                lines_removed: Some(0),
            },
        ];
        let session = build_session_from_events(
            "claude".into(),
            "p:claude:s".into(),
            None,
            t3,
            t3 + 5_000,
            events,
        );
        assert!(session.active);
        assert_eq!(session.current_file.as_deref(), Some("a.ts"));
        assert_eq!(session.files[0].path, "a.ts");
        assert!(session.files[0].edited && session.files[0].edits == 1);
    }

    #[test]
    fn order_is_kept_across_read_edit_read_edit_on_same_file() {
        let db = Database::new_in_memory().unwrap();
        let root = temp_dir("order-proj");
        let proj = db
            .create_project("order", &root.to_string_lossy(), "PRIVATE", "COMPLETED", "local")
            .unwrap();
        let claude_root = temp_dir("order-claude");
        let folder = claude_root.join(claude::claude_folder_name(&root));
        fs::create_dir_all(&folder).unwrap();

        let file_a = root.join("src/main.rs").to_string_lossy().into_owned();
        let transcript = folder.join("sess-1.jsonl");
        let lines = [
            serde_json::json!({
                "timestamp": "2026-06-01T10:00:01Z",
                "message": {"content": [{"type": "tool_use", "name": "Read", "input": {"file_path": file_a}}]}
            }),
            serde_json::json!({
                "timestamp": "2026-06-01T10:00:02Z",
                "message": {"content": [{"type": "tool_use", "name": "Edit", "input": {"file_path": file_a, "old_string": "a", "new_string": "b"}}]}
            }),
            serde_json::json!({
                "timestamp": "2026-06-01T10:00:03Z",
                "message": {"content": [{"type": "tool_use", "name": "Read", "input": {"file_path": file_a}}]}
            }),
            serde_json::json!({
                "timestamp": "2026-06-01T10:00:04Z",
                "message": {"content": [{"type": "tool_use", "name": "Edit", "input": {"file_path": file_a, "old_string": "b", "new_string": "c\nd"}}]}
            }),
        ];
        let body: String = lines.iter().map(|v| format!("{v}\n")).collect();
        fs::write(&transcript, body).unwrap();

        let now_ms = chrono::Utc::now().timestamp_millis();
        let cursors = db.load_agent_cursors_for_project(&proj.id).unwrap();
        let out = claude::poll_claude_dir(&claude_root, Some(&proj.id), &root, &cursors, now_ms, false);
        assert!(out.produced_new_edits);
        db.commit_agent_poll_batch(&out.writes).unwrap();

        let sessions = sessions_history(&db, &proj.id, None).unwrap();
        assert_eq!(sessions.len(), 1);
        let kinds: Vec<AgentEventKind> = sessions[0].events.iter().map(|e| e.kind).collect();
        let seqs: Vec<i64> = sessions[0].events.iter().map(|e| e.seq).collect();
        assert_eq!(
            kinds,
            vec![
                AgentEventKind::Read,
                AgentEventKind::Edit,
                AgentEventKind::Read,
                AgentEventKind::Edit,
            ]
        );
        assert_eq!(seqs, vec![1, 2, 3, 4]);
        assert_eq!(sessions[0].files.len(), 1);
        assert_eq!(sessions[0].files[0].edits, 2);

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&claude_root);
    }

    #[test]
    fn claude_session_says_what_it_is_doing_from_one_poll_to_the_next() {
        let db = Database::new_in_memory().unwrap();
        let root = temp_dir("turn-proj");
        let proj = db
            .create_project("turn", &root.to_string_lossy(), "PRIVATE", "COMPLETED", "local")
            .unwrap();
        let claude_root = temp_dir("turn-claude");
        let folder = claude_root.join(claude::claude_folder_name(&root));
        fs::create_dir_all(&folder).unwrap();
        let transcript = folder.join("sess-turn.jsonl");
        let now_ms = chrono::Utc::now().timestamp_millis();
        let at = |seconds_ago: i64| format_ts_ms(now_ms - seconds_ago * 1000);

        // Appends records, polls, and returns the session as the interface gets it.
        let poll_after = |records: &[serde_json::Value]| -> AgentSession {
            let mut body = fs::read_to_string(&transcript).unwrap_or_default();
            body.extend(records.iter().map(|record| format!("{record}\n")));
            fs::write(&transcript, body).unwrap();
            let cursors = db.load_agent_cursors_for_project(&proj.id).unwrap();
            let out = claude::poll_claude_dir(&claude_root, Some(&proj.id), &root, &cursors, now_ms, false);
            db.commit_agent_poll_batch(&out.writes).unwrap();
            sessions_history(&db, &proj.id, None).unwrap().remove(0)
        };
        let turn = |session: &AgentSession| {
            let turn = session.turn.clone().expect("a turn");
            (turn.state, turn.tool, session.active)
        };

        let session = poll_after(&[
            serde_json::json!({"type": "user", "timestamp": at(400), "message": {"content": "Run the tests"}}),
            serde_json::json!({"type": "assistant", "timestamp": at(390), "message": {"stop_reason": "tool_use", "content": [
                {"type": "tool_use", "id": "t1", "name": "Bash", "input": {"command": "pnpm test"}}
            ]}}),
        ]);
        assert_eq!(turn(&session), (TurnState::Running, Some("Bash".into()), true));
        assert_eq!(session.turn.unwrap().since_ms, now_ms - 390_000);

        let session = poll_after(&[
            serde_json::json!({"type": "user", "timestamp": at(30), "message": {"content": [
                {"type": "tool_result", "tool_use_id": "t1", "is_error": true, "content": "Exit code 1"}
            ]}}),
        ]);
        assert_eq!(turn(&session), (TurnState::Failed, None, true));

        let session = poll_after(&[
            serde_json::json!({"type": "assistant", "timestamp": at(5), "message": {"stop_reason": "end_turn", "content": [
                {"type": "text", "text": "One test fails."}
            ]}}),
        ]);
        assert_eq!(turn(&session), (TurnState::Done, None, false));
        assert_eq!(session.idle_seconds, 5, "counted from the end of the turn, not from the file's last change");
        assert_eq!(session.events.len(), 1, "a turn's state is not a step of the trail");

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&claude_root);
    }

    #[test]
    fn codex_turns_start_fail_and_end() {
        let root = temp_dir("codex-turn-proj");
        let codex_dir = temp_dir("codex-turn-sessions");
        let now_ms = chrono::Utc::now().timestamp_millis();
        let state_after = |records: &[(&str, serde_json::Value)]| {
            let meta = serde_json::json!({"type": "session_meta", "payload": {"cwd": root.to_string_lossy()}});
            let mut body = format!("{meta}\n");
            for (kind, payload) in records {
                let record = serde_json::json!({"timestamp": format_ts_ms(now_ms), "type": kind, "payload": payload});
                body.push_str(&format!("{record}\n"));
            }
            fs::write(codex_dir.join("rollout-1.jsonl"), body).unwrap();
            let out = codex::poll_codex_dir(&codex_dir, None, &root, &HashMap::new(), now_ms, false);
            out.ephemeral_sessions[0].turn.clone().unwrap().state
        };
        let start = ("event_msg", serde_json::json!({"type": "task_started"}));
        let call = |id: &str, cmd: &str| {
            let arguments = serde_json::json!({"command": ["bash", "-lc", cmd]}).to_string();
            ("response_item", serde_json::json!({"type": "function_call", "name": "shell", "call_id": id, "arguments": arguments}))
        };
        let failure = |id: &str| {
            let output = serde_json::json!({"output": "", "metadata": {"exit_code": 1}}).to_string();
            ("response_item", serde_json::json!({"type": "function_call_output", "call_id": id, "output": output}))
        };
        let end = ("event_msg", serde_json::json!({"type": "task_complete"}));

        let test = call("a", "cargo test");
        assert_eq!(state_after(&[start.clone(), test.clone()]), TurnState::Running);
        assert_eq!(state_after(&[start.clone(), test.clone(), failure("a")]), TurnState::Failed);
        assert_eq!(state_after(&[start.clone(), call("b", "rg missing src"), failure("b")]), TurnState::Thinking);
        assert_eq!(state_after(&[start, test, failure("a"), end]), TurnState::Done);

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&codex_dir);
    }

    #[test]
    fn cursor_resumes_from_byte_offset_without_duplicating_events() {
        let db = Database::new_in_memory().unwrap();
        let root = temp_dir("cursor-proj");
        let proj = db
            .create_project("cur", &root.to_string_lossy(), "PRIVATE", "COMPLETED", "local")
            .unwrap();
        let claude_root = temp_dir("cursor-claude");
        let folder = claude_root.join(claude::claude_folder_name(&root));
        fs::create_dir_all(&folder).unwrap();

        let file_a = root.join("src/a.rs").to_string_lossy().into_owned();
        let file_b = root.join("src/b.rs").to_string_lossy().into_owned();
        let transcript = folder.join("sess-cur.jsonl");

        let line1 = format!(
            "{}\n",
            serde_json::json!({
                "timestamp": "2026-06-01T10:00:01Z",
                "message": {"content": [{"type": "tool_use", "name": "Read", "input": {"file_path": file_a}}]}
            })
        );
        fs::write(&transcript, &line1).unwrap();

        let now_ms = chrono::Utc::now().timestamp_millis();
        // Poll 1
        let cursors = db.load_agent_cursors_for_project(&proj.id).unwrap();
        let out1 = claude::poll_claude_dir(&claude_root, Some(&proj.id), &root, &cursors, now_ms, false);
        db.commit_agent_poll_batch(&out1.writes).unwrap();

        // Poll 2 with no changes -> 0 new writes, still 1 event
        let cursors2 = db.load_agent_cursors_for_project(&proj.id).unwrap();
        let out2 = claude::poll_claude_dir(&claude_root, Some(&proj.id), &root, &cursors2, now_ms, false);
        assert!(out2.writes.is_empty());

        // Append second line
        let line2 = format!(
            "{}\n",
            serde_json::json!({
                "timestamp": "2026-06-01T10:00:05Z",
                "message": {"content": [{"type": "tool_use", "name": "Write", "input": {"file_path": file_b, "content": "fn b() {}"}}]}
            })
        );
        let mut f = fs::OpenOptions::new().append(true).open(&transcript).unwrap();
        f.write_all(line2.as_bytes()).unwrap();
        drop(f);

        // Poll 3 -> appends only event #2, no duplicate #1
        let cursors3 = db.load_agent_cursors_for_project(&proj.id).unwrap();
        let out3 = claude::poll_claude_dir(&claude_root, Some(&proj.id), &root, &cursors3, now_ms, false);
        db.commit_agent_poll_batch(&out3.writes).unwrap();

        let sessions = sessions_history(&db, &proj.id, None).unwrap();
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].events.len(), 2);
        assert_eq!(sessions[0].events[0].file_path.as_deref(), Some("src/a.rs"));
        assert_eq!(sessions[0].events[1].file_path.as_deref(), Some("src/b.rs"));
        assert_eq!(sessions[0].events[1].kind, AgentEventKind::Create);

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&claude_root);
    }

    /// Windows gives a file that takes over a name the creation time of the file before it.
    #[test]
    fn a_replacement_with_the_old_creation_time_is_read_from_its_start() {
        let dir = temp_dir("same-birth");
        let path = dir.join("session.jsonl");
        fs::write(&path, "old\n").unwrap();
        #[cfg(windows)]
        let created = fs::metadata(&path).unwrap().created().unwrap();
        let first = read_incremental_lines(&path, None).unwrap();
        let cursor = AgentCursorRecord {
            project_id: String::new(),
            source_path: String::new(),
            agent_id: String::new(),
            byte_offset: first.new_offset,
            last_rowid: 0,
            file_size: first.file_size,
            file_id: first.file_id,
            mtime_ms: first.mtime_ms,
            turn: None,
        };

        let replacement = dir.join("session.tmp");
        fs::write(&replacement, "new one\nnew two\n").unwrap();
        fs::rename(&replacement, &path).unwrap();
        #[cfg(windows)]
        {
            use std::os::windows::fs::FileTimesExt;
            let file = fs::OpenOptions::new().write(true).open(&path).unwrap();
            file.set_times(fs::FileTimes::new().set_created(created)).unwrap();
        }

        let second = read_incremental_lines(&path, Some(&cursor)).unwrap();
        assert!(second.reset);
        assert_eq!(second.lines, ["new one", "new two"]);

        // A file that only grew is read on from the cursor
        let grown = AgentCursorRecord {
            byte_offset: second.new_offset,
            file_id: second.file_id,
            ..cursor
        };
        let mut file = fs::OpenOptions::new().append(true).open(&path).unwrap();
        writeln!(file, "new three").unwrap();
        let third = read_incremental_lines(&path, Some(&grown)).unwrap();
        assert!(!third.reset);
        assert_eq!(third.lines, ["new three"]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn truncated_or_replaced_transcript_resets_cursor() {
        let db = Database::new_in_memory().unwrap();
        let root = temp_dir("reset-proj");
        let proj = db
            .create_project("rst", &root.to_string_lossy(), "PRIVATE", "COMPLETED", "local")
            .unwrap();
        let claude_root = temp_dir("reset-claude");
        let folder = claude_root.join(claude::claude_folder_name(&root));
        fs::create_dir_all(&folder).unwrap();

        let file_a = root.join("src/a.rs").to_string_lossy().into_owned();
        let file_b = root.join("src/b.rs").to_string_lossy().into_owned();
        let file_c = root.join("src/c.rs").to_string_lossy().into_owned();
        let transcript = folder.join("sess-rst.jsonl");

        let big_initial = format!(
            "{}\n{}\n",
            serde_json::json!({
                "timestamp": "2026-06-01T10:00:01Z",
                "message": {"content": [{"type": "tool_use", "name": "Read", "input": {"file_path": file_a}}]}
            }),
            serde_json::json!({
                "timestamp": "2026-06-01T10:00:02Z",
                "message": {"content": [{"type": "tool_use", "name": "Edit", "input": {"file_path": file_a, "old_string": "x", "new_string": "y"}}]}
            })
        );
        fs::write(&transcript, &big_initial).unwrap();

        let now_ms = chrono::Utc::now().timestamp_millis();
        let cursors = db.load_agent_cursors_for_project(&proj.id).unwrap();
        let out1 = claude::poll_claude_dir(&claude_root, Some(&proj.id), &root, &cursors, now_ms, false);
        db.commit_agent_poll_batch(&out1.writes).unwrap();
        assert_eq!(sessions_history(&db, &proj.id, None).unwrap()[0].events.len(), 2);

        // Case 1: File truncated (shrank) with new shorter content
        let truncated = format!(
            "{}\n",
            serde_json::json!({
                "timestamp": "2026-06-01T10:01:00Z",
                "message": {"content": [{"type": "tool_use", "name": "Read", "input": {"file_path": file_b}}]}
            })
        );
        fs::write(&transcript, &truncated).unwrap();

        let cursors2 = db.load_agent_cursors_for_project(&proj.id).unwrap();
        let out2 = claude::poll_claude_dir(&claude_root, Some(&proj.id), &root, &cursors2, now_ms, false);
        db.commit_agent_poll_batch(&out2.writes).unwrap();

        let s2 = sessions_history(&db, &proj.id, None).unwrap();
        assert_eq!(s2.len(), 1);
        assert_eq!(s2[0].events.len(), 1);
        assert_eq!(s2[0].events[0].file_path.as_deref(), Some("src/b.rs"));

        // Case 2: File replaced atomically (new inode, larger size than previous)
        let tmp_replacement = folder.join("sess-rst.jsonl.tmp");
        let replaced = format!(
            "{}\n{}\n",
            serde_json::json!({
                "timestamp": "2026-06-01T10:02:00Z",
                "message": {"content": [{"type": "tool_use", "name": "Read", "input": {"file_path": file_c}}]}
            }),
            serde_json::json!({
                "timestamp": "2026-06-01T10:02:05Z",
                "message": {"content": [{"type": "tool_use", "name": "Edit", "input": {"file_path": file_c, "old_string": "1", "new_string": "2"}}]}
            })
        );
        fs::write(&tmp_replacement, &replaced).unwrap();
        fs::rename(&tmp_replacement, &transcript).unwrap();

        let cursors3 = db.load_agent_cursors_for_project(&proj.id).unwrap();
        let out3 = claude::poll_claude_dir(&claude_root, Some(&proj.id), &root, &cursors3, now_ms, false);
        db.commit_agent_poll_batch(&out3.writes).unwrap();

        let s3 = sessions_history(&db, &proj.id, None).unwrap();
        assert_eq!(s3.len(), 1);
        assert_eq!(s3[0].events.len(), 2);
        assert_eq!(s3[0].events[0].file_path.as_deref(), Some("src/c.rs"));
        assert_eq!(s3[0].events[1].kind, AgentEventKind::Edit);

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&claude_root);
    }

    #[test]
    fn half_written_last_line_is_not_consumed_until_newline() {
        let db = Database::new_in_memory().unwrap();
        let root = temp_dir("partial-proj");
        let proj = db
            .create_project("part", &root.to_string_lossy(), "PRIVATE", "COMPLETED", "local")
            .unwrap();
        let claude_root = temp_dir("partial-claude");
        let folder = claude_root.join(claude::claude_folder_name(&root));
        fs::create_dir_all(&folder).unwrap();

        let file_a = root.join("src/a.rs").to_string_lossy().into_owned();
        let file_b = root.join("src/b.rs").to_string_lossy().into_owned();
        let transcript = folder.join("sess-partial.jsonl");

        let line1 = format!(
            "{}\n",
            serde_json::json!({
                "timestamp": "2026-06-01T10:00:01Z",
                "message": {"content": [{"type": "tool_use", "name": "Read", "input": {"file_path": file_a}}]}
            })
        );
        let line2_full = format!(
            "{}\n",
            serde_json::json!({
                "timestamp": "2026-06-01T10:00:02Z",
                "message": {"content": [{"type": "tool_use", "name": "Edit", "input": {"file_path": file_b, "old_string": "a", "new_string": "b"}}]}
            })
        );
        let split_at = line2_full.len() / 2;
        fs::write(&transcript, format!("{}{}", line1, &line2_full[..split_at])).unwrap();

        let now_ms = chrono::Utc::now().timestamp_millis();
        let cursors = db.load_agent_cursors_for_project(&proj.id).unwrap();
        let out1 = claude::poll_claude_dir(&claude_root, Some(&proj.id), &root, &cursors, now_ms, false);
        db.commit_agent_poll_batch(&out1.writes).unwrap();

        // Only line 1 was consumed; cursor byte_offset must stop exactly at end of line 1
        let cursor = db
            .load_agent_cursor(&proj.id, &transcript.to_string_lossy())
            .unwrap()
            .unwrap();
        assert_eq!(cursor.byte_offset, line1.len() as u64);
        assert_eq!(sessions_history(&db, &proj.id, None).unwrap()[0].events.len(), 1);

        // Now finish writing the rest of line 2 including '\n'
        let mut f = fs::OpenOptions::new().append(true).open(&transcript).unwrap();
        f.write_all(&line2_full.as_bytes()[split_at..]).unwrap();
        drop(f);

        let cursors2 = db.load_agent_cursors_for_project(&proj.id).unwrap();
        let out2 = claude::poll_claude_dir(&claude_root, Some(&proj.id), &root, &cursors2, now_ms, false);
        db.commit_agent_poll_batch(&out2.writes).unwrap();

        let sessions = sessions_history(&db, &proj.id, None).unwrap();
        assert_eq!(sessions[0].events.len(), 2);
        assert_eq!(sessions[0].events[1].file_path.as_deref(), Some("src/b.rs"));

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&claude_root);
    }

    #[test]
    fn secrets_in_shell_summary_are_redacted_and_capped() {
        let raw = "OPENAI_API_KEY=sk-1234567890abcdef123456 MY_TOKEN=tok_abc999 curl -H 'Authorization: Bearer mysecretjwt' --password supersecretpw 0123456789abcdef0123456789abcdef dGhpcyBpcyBhIHZlcnkgbG9uZyBzZWNyZXQgdG9rZW4xMjM0NTY3ODkwPQ==";
        let redacted = redact_and_cap_summary(raw);
        assert!(!redacted.contains("sk-1234567890"));
        assert!(!redacted.contains("tok_abc999"));
        assert!(!redacted.contains("mysecretjwt"));
        assert!(!redacted.contains("supersecretpw"));
        assert!(!redacted.contains("0123456789abcdef0123456789abcdef"));
        assert!(!redacted.contains("dGhpcyBpcyBhIHZlcnkg"));
        assert!(redacted.contains("[REDACTED]"));

        // Verify 200-char cap
        let long = "cargo test ".repeat(40);
        let capped = redact_and_cap_summary(&long);
        assert!(capped.chars().count() <= 200);
        assert!(capped.ends_with("..."));
    }

    #[test]
    fn claude_subagent_files_at_depth_2_get_parent_session_id() {
        let db = Database::new_in_memory().unwrap();
        let root = temp_dir("subagent-proj");
        let proj = db
            .create_project("sub", &root.to_string_lossy(), "PRIVATE", "COMPLETED", "local")
            .unwrap();
        let claude_root = temp_dir("subagent-claude");
        let folder = claude_root.join(claude::claude_folder_name(&root));
        let sub_dir = folder.join("parent-uuid-1").join("subagents");
        fs::create_dir_all(&sub_dir).unwrap();

        let main_file = root.join("src/main.rs").to_string_lossy().into_owned();
        let sub_file = root.join("src/worker.rs").to_string_lossy().into_owned();

        fs::write(
            folder.join("parent-uuid-1.jsonl"),
            format!(
                "{}\n",
                serde_json::json!({
                    "timestamp": "2026-06-01T10:00:01Z",
                    "message": {"content": [
                        {"type": "tool_use", "name": "Read", "input": {"file_path": main_file}},
                        {"type": "tool_use", "name": "Agent", "input": {"description": "Inspect worker"}}
                    ]}
                })
            ),
        )
        .unwrap();

        fs::write(
            sub_dir.join("agent-child42.jsonl"),
            format!(
                "{}\n",
                serde_json::json!({
                    "timestamp": "2026-06-01T10:00:05Z",
                    "message": {"content": [
                        {"type": "tool_use", "name": "Edit", "input": {"file_path": sub_file, "old_string": "a", "new_string": "b"}}
                    ]}
                })
            ),
        )
        .unwrap();

        // Non-matching file at depth 2 must be ignored
        fs::write(
            sub_dir.join("other.jsonl"),
            format!(
                "{}\n",
                serde_json::json!({
                    "timestamp": "2026-06-01T10:00:06Z",
                    "message": {"content": [{"type": "tool_use", "name": "Read", "input": {"file_path": sub_file}}]}
                })
            ),
        )
        .unwrap();

        let now_ms = chrono::Utc::now().timestamp_millis();
        let cursors = db.load_agent_cursors_for_project(&proj.id).unwrap();
        let out = claude::poll_claude_dir(&claude_root, Some(&proj.id), &root, &cursors, now_ms, false);
        db.commit_agent_poll_batch(&out.writes).unwrap();

        let sessions = sessions_history(&db, &proj.id, None).unwrap();
        assert_eq!(sessions.len(), 2);

        let expected_parent_id = make_session_id(Some(&proj.id), "claude", "parent-uuid-1");
        let expected_child_id = make_session_id(Some(&proj.id), "claude", "agent-child42");

        let parent = sessions.iter().find(|s| s.id == expected_parent_id).unwrap();
        let child = sessions.iter().find(|s| s.id == expected_child_id).unwrap();
        assert_eq!(parent.parent_session_id, None);
        assert_eq!(child.parent_session_id.as_deref(), Some(expected_parent_id.as_str()));
        assert_eq!(child.events[0].file_path.as_deref(), Some("src/worker.rs"));

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&claude_root);
    }

    #[test]
    fn shared_transcript_touching_two_projects_creates_isolated_sessions_and_cursors() {
        let db = Database::new_in_memory().unwrap();
        let parent_dir = temp_dir("monorepo");
        let proj_a_root = parent_dir.join("app-a");
        let proj_b_root = parent_dir.join("app-b");
        fs::create_dir_all(&proj_a_root).unwrap();
        fs::create_dir_all(&proj_b_root).unwrap();

        let proj_a = db
            .create_project("a", &proj_a_root.to_string_lossy(), "PRIVATE", "COMPLETED", "local")
            .unwrap();
        let proj_b = db
            .create_project("b", &proj_b_root.to_string_lossy(), "PRIVATE", "COMPLETED", "local")
            .unwrap();

        // Transcript lives in the parent folder's Claude project directory
        let claude_root = temp_dir("mono-claude");
        let parent_folder = claude_root.join(claude::claude_folder_name(&parent_dir));
        fs::create_dir_all(&parent_folder).unwrap();
        let transcript = parent_folder.join("shared-sess.jsonl");

        let fa = proj_a_root.join("src/a.rs").to_string_lossy().into_owned();
        let fb = proj_b_root.join("src/b.rs").to_string_lossy().into_owned();

        fs::write(
            &transcript,
            format!(
                "{}\n{}\n",
                serde_json::json!({
                    "timestamp": "2026-06-01T10:00:01Z",
                    "cwd": parent_dir.to_string_lossy(),
                    "message": {"content": [{"type": "tool_use", "name": "Edit", "input": {"file_path": fa, "old_string": "1", "new_string": "2"}}]}
                }),
                serde_json::json!({
                    "timestamp": "2026-06-01T10:00:02Z",
                    "cwd": parent_dir.to_string_lossy(),
                    "message": {"content": [{"type": "tool_use", "name": "Read", "input": {"file_path": fb}}]}
                })
            ),
        )
        .unwrap();

        let now_ms = chrono::Utc::now().timestamp_millis();

        // Poll Project A first: this advances Project A's cursor only!
        let cur_a = db.load_agent_cursors_for_project(&proj_a.id).unwrap();
        let out_a = claude::poll_claude_dir(&claude_root, Some(&proj_a.id), &proj_a_root, &cur_a, now_ms, false);
        db.commit_agent_poll_batch(&out_a.writes).unwrap();

        // Poll Project B second: Project B's cursor is still at 0, so it reads the whole file!
        let cur_b = db.load_agent_cursors_for_project(&proj_b.id).unwrap();
        assert!(cur_b.is_empty());
        let out_b = claude::poll_claude_dir(&claude_root, Some(&proj_b.id), &proj_b_root, &cur_b, now_ms, false);
        db.commit_agent_poll_batch(&out_b.writes).unwrap();

        let sess_a = sessions_history(&db, &proj_a.id, None).unwrap();
        let sess_b = sessions_history(&db, &proj_b.id, None).unwrap();
        assert_eq!(sess_a.len(), 1);
        assert_eq!(sess_b.len(), 1);
        assert_ne!(sess_a[0].id, sess_b[0].id);
        assert_eq!(sess_a[0].events.len(), 1);
        assert_eq!(sess_a[0].events[0].file_path.as_deref(), Some("src/a.rs"));
        assert_eq!(sess_b[0].events.len(), 1);
        assert_eq!(sess_b[0].events[0].file_path.as_deref(), Some("src/b.rs"));

        let _ = fs::remove_dir_all(&parent_dir);
        let _ = fs::remove_dir_all(&claude_root);
    }

    #[test]
    fn codex_extracts_apply_patch_and_heuristic_shell_reads_with_redaction() {
        let db = Database::new_in_memory().unwrap();
        let root = temp_dir("codex-proj");
        let proj = db
            .create_project("cx", &root.to_string_lossy(), "PRIVATE", "COMPLETED", "local")
            .unwrap();
        let codex_dir = temp_dir("codex-sessions");
        let day_dir = codex_dir.join("2026").join("06").join("01");
        fs::create_dir_all(&day_dir).unwrap();

        let transcript = day_dir.join("rollout-demo.jsonl");
        let lines = [
            serde_json::json!({
                "timestamp": "2026-06-01T10:00:00Z",
                "type": "session_meta",
                "payload": {"cwd": root.to_string_lossy()}
            }),
            serde_json::json!({
                "timestamp": "2026-06-01T10:00:02Z",
                "type": "response_item",
                "payload": {
                    "type": "function_call",
                    "name": "shell_command",
                    "arguments": serde_json::json!({"command": "sed -n '1,40p' src/main.rs"}).to_string()
                }
            }),
            serde_json::json!({
                "timestamp": "2026-06-01T10:00:04Z",
                "type": "response_item",
                "payload": {
                    "type": "custom_tool_call",
                    "name": "apply_patch",
                    "input": "*** Begin Patch\n*** Update File: src/main.rs\n@@\n*** Add File: src/new.rs\n*** Delete File: src/old.rs\n"
                }
            }),
            serde_json::json!({
                "timestamp": "2026-06-01T10:00:06Z",
                "type": "response_item",
                "payload": {
                    "type": "local_shell_call",
                    "action": {"command": ["bash", "-lc", "SECRET_TOKEN=topsecret123456 cat src/lib.rs"]}
                }
            }),
        ];
        let body: String = lines.iter().map(|v| format!("{v}\n")).collect();
        fs::write(&transcript, body).unwrap();

        let now_ms = chrono::Utc::now().timestamp_millis();
        let cursors = db.load_agent_cursors_for_project(&proj.id).unwrap();
        let out = codex::poll_codex_dir(&codex_dir, Some(&proj.id), &root, &cursors, now_ms, false);
        db.commit_agent_poll_batch(&out.writes).unwrap();

        let sessions = sessions_history(&db, &proj.id, None).unwrap();
        assert_eq!(sessions.len(), 1);
        let evs = &sessions[0].events;
        assert_eq!(evs.len(), 5);
        assert_eq!(evs[0].kind, AgentEventKind::Read);
        assert_eq!(evs[0].file_path.as_deref(), Some("src/main.rs"));
        assert_eq!(evs[1].kind, AgentEventKind::Edit);
        assert_eq!(evs[1].file_path.as_deref(), Some("src/main.rs"));
        assert_eq!(evs[2].kind, AgentEventKind::Create);
        assert_eq!(evs[2].file_path.as_deref(), Some("src/new.rs"));
        assert_eq!(evs[3].kind, AgentEventKind::Delete);
        assert_eq!(evs[3].file_path.as_deref(), Some("src/old.rs"));
        assert_eq!(evs[4].kind, AgentEventKind::Read);
        assert_eq!(evs[4].file_path.as_deref(), Some("src/lib.rs"));
        let summary = evs[4].summary.as_deref().unwrap();
        assert!(!summary.contains("topsecret123456"));
        assert!(summary.contains("[REDACTED]"));

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&codex_dir);
    }

    #[test]
    fn opencode_fixture_parses_read_only_sqlite_with_incremental_cursor() {
        let db = Database::new_in_memory().unwrap();
        let root = PathBuf::from("/workspace/demo-app");
        let proj = db
            .create_project("oc", "/workspace/demo-app", "PRIVATE", "COMPLETED", "local")
            .unwrap();

        // Copy scrubbed fixture to a temp file and open strictly read-only
        let tmp = temp_dir("opencode-fixture");
        let temp_db = tmp.join("opencode.db");
        fs::copy(fixture_dir().join("opencode").join("opencode.db"), &temp_db).unwrap();

        let now_ms = 1_790_000_060_000i64;
        let cursors = db.load_agent_cursors_for_project(&proj.id).unwrap();
        let out = opencode::poll_opencode_db(&temp_db, Some(&proj.id), &root, &cursors, now_ms, false);
        assert!(out.produced_new_edits);
        db.commit_agent_poll_batch(&out.writes).unwrap();

        let sessions = sessions_history(&db, &proj.id, None).unwrap();
        assert_eq!(sessions.len(), 2);

        let parent_id = make_session_id(Some(&proj.id), "opencode", "sess_oc_1");
        let child_id = make_session_id(Some(&proj.id), "opencode", "sess_oc_sub");

        let parent = sessions.iter().find(|s| s.id == parent_id).unwrap();
        let child = sessions.iter().find(|s| s.id == child_id).unwrap();
        assert_eq!(child.parent_session_id.as_deref(), Some(parent_id.as_str()));

        // Outside-app read must have been dropped; 5 events remain on parent:
        // read(main.rs), edit(main.rs), write(new_file.rs), bash(described), patch(lib.rs)
        assert_eq!(parent.events.len(), 5);
        assert_eq!(parent.events[0].kind, AgentEventKind::Read);
        assert_eq!(parent.events[0].file_path.as_deref(), Some("src/main.rs"));
        assert_eq!(parent.events[1].kind, AgentEventKind::Edit);
        assert_eq!(parent.events[2].kind, AgentEventKind::Create);
        assert_eq!(parent.events[3].kind, AgentEventKind::Command);
        let cmd = parent.events[3].summary.as_deref().unwrap();
        assert_eq!(cmd, "run tests", "the agent's words, not the command with its secret");
        assert_eq!(parent.events[4].kind, AgentEventKind::Edit);
        assert_eq!(parent.events[4].file_path.as_deref(), Some("src/lib.rs"));

        assert_eq!(child.events.len(), 1);
        assert_eq!(child.events[0].kind, AgentEventKind::Search);

        // Second poll with no new rows produces zero writes (last_rowid cursor holds)
        let cursors2 = db.load_agent_cursors_for_project(&proj.id).unwrap();
        let out2 = opencode::poll_opencode_db(&temp_db, Some(&proj.id), &root, &cursors2, now_ms, false);
        assert!(out2.writes.is_empty());

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn antigravity_fixture_parses_tools_and_redacts_secrets() {
        let db = Database::new_in_memory().unwrap();
        let root = PathBuf::from("/workspace/demo-app");
        let proj = db
            .create_project("ag", "/workspace/demo-app", "PRIVATE", "COMPLETED", "local")
            .unwrap();

        let brain = temp_dir("antigravity-brain");
        let log_dir = brain
            .join("conv-demo-001")
            .join(".system_generated")
            .join("logs");
        fs::create_dir_all(&log_dir).unwrap();
        fs::copy(
            fixture_dir().join("antigravity").join("transcript.jsonl"),
            log_dir.join("transcript.jsonl"),
        )
        .unwrap();

        let now_ms = chrono::Utc::now().timestamp_millis();
        let cursors = db.load_agent_cursors_for_project(&proj.id).unwrap();
        let out = antigravity::poll_antigravity_dir(&brain, Some(&proj.id), &root, &cursors, now_ms, false);
        assert!(out.produced_new_edits);
        db.commit_agent_poll_batch(&out.writes).unwrap();

        let sessions = sessions_history(&db, &proj.id, None).unwrap();
        assert_eq!(sessions.len(), 1);
        let evs = &sessions[0].events;
        // 5 valid events (outside-app read_file dropped)
        assert_eq!(evs.len(), 5);
        assert_eq!(evs[0].kind, AgentEventKind::Read);
        assert_eq!(evs[0].file_path.as_deref(), Some("src/main.rs"));
        assert_eq!(evs[1].kind, AgentEventKind::Edit);
        assert_eq!(evs[2].kind, AgentEventKind::Create);
        assert_eq!(evs[2].file_path.as_deref(), Some("src/helper.rs"));
        assert_eq!(evs[3].kind, AgentEventKind::Command);
        assert!(!evs[3].summary.as_deref().unwrap().contains("supersecret999"));
        assert_eq!(evs[4].kind, AgentEventKind::Subagent);

        let _ = fs::remove_dir_all(&brain);
    }

    #[test]
    fn gemini_cli_fixture_parses_session_json_and_filters_outside_paths() {
        let db = Database::new_in_memory().unwrap();
        let root = PathBuf::from("/workspace/demo-app");
        let proj = db
            .create_project("gm", "/workspace/demo-app", "PRIVATE", "COMPLETED", "local")
            .unwrap();

        let gm_fixture = fixture_dir().join("gemini_cli");
        let now_ms = chrono::Utc::now().timestamp_millis();
        let cursors = db.load_agent_cursors_for_project(&proj.id).unwrap();
        let out = gemini_cli::poll_gemini_cli_dir(&gm_fixture, Some(&proj.id), &root, &cursors, now_ms, false);
        assert!(out.produced_new_edits);
        db.commit_agent_poll_batch(&out.writes).unwrap();

        let sessions = sessions_history(&db, &proj.id, None).unwrap();
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].agent, "gemini-cli");
        let evs = &sessions[0].events;
        // 4 valid events (outside /workspace/other/nope.ts dropped)
        assert_eq!(evs.len(), 4);
        assert_eq!(evs[0].kind, AgentEventKind::Read);
        assert_eq!(evs[0].file_path.as_deref(), Some("src/app.ts"));
        assert_eq!(evs[1].kind, AgentEventKind::Edit);
        assert_eq!(evs[2].kind, AgentEventKind::Create);
        assert_eq!(evs[2].file_path.as_deref(), Some("src/util.ts"));
        assert_eq!(evs[3].kind, AgentEventKind::Command);
        assert!(!evs[3].summary.as_deref().unwrap().contains("topsecret123456"));
    }

    #[test]
    fn dropfolder_matches_longest_prefix_and_skips_unmatched_lines() {
        let db = Database::new_in_memory().unwrap();
        let outer = temp_dir("drop-outer");
        let inner = outer.join("pkg-a");
        fs::create_dir_all(&inner).unwrap();

        let outer_proj = db
            .create_project("outer", &outer.to_string_lossy(), "PRIVATE", "COMPLETED", "local")
            .unwrap();
        let inner_proj = db
            .create_project("inner", &inner.to_string_lossy(), "PRIVATE", "COMPLETED", "local")
            .unwrap();

        let all_projects = db.local_project_roots().unwrap();
        let trails = temp_dir("drop-trails");
        let custom_dir = trails.join("my-custom-bot");
        fs::create_dir_all(&custom_dir).unwrap();

        let outer_file = outer.join("root.md").to_string_lossy().into_owned();
        let inner_file = inner.join("src/index.ts").to_string_lossy().into_owned();

        let lines = [
            // Belongs to outer only
            serde_json::json!({
                "tsMs": 1_790_000_001_000i64,
                "kind": "read",
                "filePath": outer_file,
                "toolName": "read"
            }),
            // Inside inner (which is nested inside outer) -> MUST match inner ONLY!
            serde_json::json!({
                "tsMs": 1_790_000_002_000i64,
                "kind": "edit",
                "cwd": inner.to_string_lossy(),
                "filePath": "src/index.ts",
                "toolName": "patch"
            }),
            // Also test absolute path inside inner without cwd
            serde_json::json!({
                "tsMs": 1_790_000_003_000i64,
                "kind": "create",
                "filePath": inner_file,
                "toolName": "write"
            }),
            // Unmatched path outside all projects -> skipped
            serde_json::json!({
                "tsMs": 1_790_000_004_000i64,
                "kind": "read",
                "filePath": "/unmatched/somewhere/else.rs",
                "toolName": "read"
            }),
        ];
        let body: String = lines.iter().map(|v| format!("{v}\n")).collect();
        fs::write(custom_dir.join("s1.jsonl"), body).unwrap();

        let now_ms = chrono::Utc::now().timestamp_millis();

        // Poll outer project
        let cur_outer = db.load_agent_cursors_for_project(&outer_proj.id).unwrap();
        let out_outer = dropfolder::poll_dropfolder_dir(
            &trails,
            Some(&outer_proj.id),
            &outer,
            &all_projects,
            &cur_outer,
            now_ms,
            false,
        );
        db.commit_agent_poll_batch(&out_outer.writes).unwrap();

        // Poll inner project
        let cur_inner = db.load_agent_cursors_for_project(&inner_proj.id).unwrap();
        let out_inner = dropfolder::poll_dropfolder_dir(
            &trails,
            Some(&inner_proj.id),
            &inner,
            &all_projects,
            &cur_inner,
            now_ms,
            false,
        );
        db.commit_agent_poll_batch(&out_inner.writes).unwrap();

        let outer_sessions = sessions_history(&db, &outer_proj.id, None).unwrap();
        let inner_sessions = sessions_history(&db, &inner_proj.id, None).unwrap();

        assert_eq!(outer_sessions.len(), 1);
        assert_eq!(outer_sessions[0].events.len(), 1);
        assert_eq!(
            outer_sessions[0].events[0].file_path.as_deref(),
            Some("root.md")
        );

        assert_eq!(inner_sessions.len(), 1);
        assert_eq!(inner_sessions[0].agent, "my-custom-bot");
        assert_eq!(inner_sessions[0].events.len(), 2);
        assert_eq!(
            inner_sessions[0].events[0].file_path.as_deref(),
            Some("src/index.ts")
        );
        assert_eq!(inner_sessions[0].events[1].kind, AgentEventKind::Create);

        // Verify drop-folder profile discovery
        let discovered = dropfolder::discover_dropfolder_profiles(&trails);
        assert_eq!(discovered.len(), 1);
        assert_eq!(discovered[0].id, "my-custom-bot");
        assert_eq!(discovered[0].source_kind, AgentSourceKind::Dropfolder);
        assert!(!discovered[0].builtin);

        let _ = fs::remove_dir_all(&outer);
        let _ = fs::remove_dir_all(&trails);
    }

    #[test]
    fn json_contract_matches_canonical_camel_case_schema() {
        let activity = AgentActivity {
            sessions: vec![AgentSession {
                agent: "claude".into(),
                id: "p1:claude:s1".into(),
                parent_session_id: Some("p1:claude:parent".into()),
                active: true,
                idle_seconds: 12,
                current_file: Some("src/main.rs".into()),
                files: vec![],
                events: vec![AgentEvent {
                    seq: 1,
                    ts_ms: 1_790_000_000_000,
                    at: format_ts_ms(1_790_000_000_000),
                    kind: AgentEventKind::Subagent,
                    file_path: None,
                    tool_name: "Agent".into(),
                    summary: Some("Check".into()),
                    lines_added: Some(3),
                    lines_removed: Some(1),
                }],
                turn: None,
                title: Some("Fix the login".into()),
                app: None,
            }],
            uncommitted: vec!["src/main.rs".into()],
            profiles: builtin_profiles(),
        };

        let val = serde_json::to_value(&activity).unwrap();
        assert!(val["sessions"][0]["parentSessionId"].is_string());
        assert!(val["sessions"][0]["idleSeconds"].is_u64());
        assert!(val["sessions"][0]["currentFile"].is_string());
        assert_eq!(val["sessions"][0]["events"][0]["tsMs"], 1_790_000_000_000i64);
        assert_eq!(val["sessions"][0]["events"][0]["kind"], "subagent");
        assert_eq!(val["sessions"][0]["events"][0]["toolName"], "Agent");
        assert_eq!(val["sessions"][0]["events"][0]["linesAdded"], 3);
        assert_eq!(val["sessions"][0]["events"][0]["linesRemoved"], 1);
        assert_eq!(val["profiles"][0]["sourceKind"], "builtin");
        assert_eq!(val["profiles"].as_array().unwrap().len(), 15);
    }

    /// Run with AGENTCITY_ROOT=<folder> to see what the agents on this computer did there.
    #[test]
    #[ignore]
    fn prints_real_activity() {
        let root = PathBuf::from(std::env::var("AGENTCITY_ROOT").unwrap());
        let started = Instant::now();
        let activity = activity(&Database::new_in_memory().unwrap(), None, &root);
        eprintln!("{} sessions in {:?}", activity.sessions.len(), started.elapsed());
        if let Ok(out) = std::env::var("AGENTCITY_OUT") {
            fs::write(out, serde_json::to_string(&activity).unwrap()).unwrap();
        }
    }

    #[test]
    fn git_throttle_skips_rerun_within_window_and_refreshes_on_edits_or_timeout() {
        let repo = temp_dir("git-throttle");
        let init = crate::analysis::pipeline::process::std_command("git")
            .arg("-C")
            .arg(&repo)
            .arg("init")
            .output();
        if init.is_err() || !init.unwrap().status.success() {
            let _ = fs::remove_dir_all(&repo);
            return;
        }

        let t0 = Instant::now();
        let first = uncommitted_files_throttled_with_now(&repo, false, t0);
        assert!(first.is_empty());

        // Create an untracked file (does not touch .git/index)
        fs::write(repo.join("hello.txt"), "hi\n").unwrap();

        // Within 10s and no new edits and .git/index unchanged -> returns cached empty list!
        let cached = uncommitted_files_throttled_with_now(&repo, false, t0 + Duration::from_secs(2));
        assert!(cached.is_empty());

        // When produced_new_edits = true -> forces refresh and sees hello.txt
        let refreshed =
            uncommitted_files_throttled_with_now(&repo, true, t0 + Duration::from_secs(3));
        assert_eq!(refreshed, vec!["hello.txt".to_string()]);

        // Add another file and test 10s expiry refresh
        fs::write(repo.join("second.txt"), "yo\n").unwrap();
        let still_cached =
            uncommitted_files_throttled_with_now(&repo, false, t0 + Duration::from_secs(8));
        assert_eq!(still_cached, vec!["hello.txt".to_string()]);

        let expired =
            uncommitted_files_throttled_with_now(&repo, false, t0 + Duration::from_secs(14));
        assert!(expired.contains(&"hello.txt".to_string()));
        assert!(expired.contains(&"second.txt".to_string()));

        let _ = fs::remove_dir_all(&repo);
    }

    // ── Phase B Tests (Slices B1, B2, B3) ──────────────────────────────────

    #[test]
    fn phase_b1_cursor_jsonl_and_vscdb_fixtures() {
        let db = Database::new_in_memory().unwrap();
        let root = Path::new("/workspace/demo-app");
        let proj = db
            .create_project("demo", "/workspace/demo-app", "PRIVATE", "COMPLETED", "local")
            .unwrap();
        let now_ms = chrono::Utc::now().timestamp_millis();

        // 1. JSONL transcript fixture
        let cursor_projects = fixture_dir().join("cursor").join("projects");
        let cursors = db.load_agent_cursors_for_project(&proj.id).unwrap();
        let out_jsonl = cursor::poll_cursor_projects_dir(
            &cursor_projects,
            Some(&proj.id),
            root,
            &cursors,
            now_ms,
            false,
        );
        assert!(out_jsonl.produced_new_edits);
        db.commit_agent_poll_batch(&out_jsonl.writes).unwrap();

        // 2. Read-only SQLite state.vscdb (cursorDiskKV) fallback fixture
        let src_db = fixture_dir().join("cursor").join("state.vscdb");
        let tmp_dir = temp_dir("cursor-vscdb");
        let tmp_db = tmp_dir.join("state.vscdb");
        fs::copy(&src_db, &tmp_db).unwrap();

        let cursors2 = db.load_agent_cursors_for_project(&proj.id).unwrap();
        let out_db = cursor::poll_cursor_state_db(&tmp_db, Some(&proj.id), root, &cursors2, now_ms);
        assert!(out_db.produced_new_edits);
        db.commit_agent_poll_batch(&out_db.writes).unwrap();

        let sessions = sessions_history(&db, &proj.id, None).unwrap();
        assert_eq!(sessions.len(), 2);

        let jsonl_sess = sessions
            .iter()
            .find(|s| s.id.ends_with(":cursor-sess-1"))
            .expect("cursor jsonl session");
        assert_eq!(jsonl_sess.events.len(), 3);
        assert_eq!(jsonl_sess.events[0].kind, AgentEventKind::Read);
        assert_eq!(jsonl_sess.events[0].file_path.as_deref(), Some("src/index.ts"));
        assert_eq!(jsonl_sess.events[1].kind, AgentEventKind::Edit);
        assert_eq!(jsonl_sess.events[2].kind, AgentEventKind::Command);
        // Secret in command summary must be redacted
        assert!(!jsonl_sess.events[2]
            .summary
            .as_deref()
            .unwrap_or("")
            .contains("supersecret123"));

        let kv_sess = sessions
            .iter()
            .find(|s| s.id.ends_with(":comp-1"))
            .expect("cursor vscdb session");
        assert_eq!(kv_sess.events.len(), 2);
        assert_eq!(kv_sess.events[0].file_path.as_deref(), Some("src/cursor_kv.ts"));
        assert_eq!(kv_sess.events[1].kind, AgentEventKind::Edit);

        // Incremental cursor prevents duplicate ingestion on re-poll
        let cursors3 = db.load_agent_cursors_for_project(&proj.id).unwrap();
        let out_db_again =
            cursor::poll_cursor_state_db(&tmp_db, Some(&proj.id), root, &cursors3, now_ms);
        assert!(out_db_again.writes.is_empty());

        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn phase_b1_cline_roo_and_windsurf_fixtures() {
        let db = Database::new_in_memory().unwrap();
        let root = Path::new("/workspace/demo-app");
        let proj = db
            .create_project("demo", "/workspace/demo-app", "PRIVATE", "COMPLETED", "local")
            .unwrap();
        let now_ms = chrono::Utc::now().timestamp_millis();

        // Cline
        let cline_tasks = fixture_dir().join("cline").join("tasks");
        let cursors = db.load_agent_cursors_for_project(&proj.id).unwrap();
        let out_cline = vscode_ext::poll_cline_like_tasks_dir(
            &cline_tasks,
            vscode_ext::CLINE_AGENT_ID,
            Some(&proj.id),
            root,
            &cursors,
            now_ms,
            false,
        );
        db.commit_agent_poll_batch(&out_cline.writes).unwrap();

        // Roo Code
        let roo_tasks = fixture_dir().join("roo").join("tasks");
        let cursors = db.load_agent_cursors_for_project(&proj.id).unwrap();
        let out_roo = vscode_ext::poll_cline_like_tasks_dir(
            &roo_tasks,
            vscode_ext::ROO_AGENT_ID,
            Some(&proj.id),
            root,
            &cursors,
            now_ms,
            false,
        );
        db.commit_agent_poll_batch(&out_roo.writes).unwrap();

        // Windsurf
        let ws_dir = fixture_dir().join("windsurf");
        let cursors = db.load_agent_cursors_for_project(&proj.id).unwrap();
        let out_ws = vscode_ext::poll_windsurf_storage_dir(
            &ws_dir,
            Some(&proj.id),
            root,
            &cursors,
            now_ms,
            false,
        );
        db.commit_agent_poll_batch(&out_ws.writes).unwrap();

        let sessions = sessions_history(&db, &proj.id, None).unwrap();
        let cline = sessions.iter().find(|s| s.agent == "cline").expect("cline");
        assert_eq!(cline.events.len(), 3);
        assert_eq!(cline.events[0].kind, AgentEventKind::Read);
        assert_eq!(cline.events[0].file_path.as_deref(), Some("src/auth.ts"));
        assert_eq!(cline.events[1].kind, AgentEventKind::Edit);
        assert_eq!(cline.events[2].kind, AgentEventKind::Create);
        assert_eq!(cline.events[2].file_path.as_deref(), Some("src/new_helper.ts"));

        let roo = sessions.iter().find(|s| s.agent == "roo-code").expect("roo");
        assert_eq!(roo.events.len(), 2);
        assert_eq!(roo.events[0].file_path.as_deref(), Some("src/router.ts"));
        assert_eq!(roo.events[1].kind, AgentEventKind::Edit);

        let ws = sessions.iter().find(|s| s.agent == "windsurf").expect("windsurf");
        assert_eq!(ws.events.len(), 2);
        assert_eq!(ws.events[0].file_path.as_deref(), Some("src/view.tsx"));
        assert_eq!(ws.events[1].kind, AgentEventKind::Edit);
    }

    #[test]
    fn phase_b1_copilot_aider_goose_amp_and_zed_zstd_fixtures() {
        let db = Database::new_in_memory().unwrap();
        let root = Path::new("/workspace/demo-app");
        let proj = db
            .create_project("demo", "/workspace/demo-app", "PRIVATE", "COMPLETED", "local")
            .unwrap();
        let now_ms = chrono::Utc::now().timestamp_millis();

        // Copilot CLI
        let cop_dir = fixture_dir().join("copilot").join("session-state");
        let out_cop = copilot::poll_copilot_dir(
            &cop_dir,
            Some(&proj.id),
            root,
            &HashMap::new(),
            now_ms,
            false,
        );
        db.commit_agent_poll_batch(&out_cop.writes).unwrap();

        // Aider
        let aider_file = fixture_dir().join("aider").join(".aider.chat.history.md");
        let out_aider = aider::poll_aider_file(
            &aider_file,
            Some(&proj.id),
            root,
            &HashMap::new(),
            now_ms,
            false,
        );
        db.commit_agent_poll_batch(&out_aider.writes).unwrap();

        // Goose (read-only SQLite)
        let goose_db = fixture_dir().join("goose").join("sessions.db");
        let out_goose = goose::poll_goose_db(
            &goose_db,
            Some(&proj.id),
            root,
            &HashMap::new(),
            now_ms,
            false,
        );
        db.commit_agent_poll_batch(&out_goose.writes).unwrap();

        // Amp
        let amp_dir = fixture_dir().join("amp");
        let out_amp = amp::poll_amp_dir(
            &amp_dir,
            Some(&proj.id),
            root,
            &HashMap::new(),
            now_ms,
            false,
        );
        db.commit_agent_poll_batch(&out_amp.writes).unwrap();

        // Zed (read-only SQLite + zstd decompression!)
        let zed_db = fixture_dir().join("zed").join("threads.db");
        let out_zed = zed::poll_zed_db(
            &zed_db,
            Some(&proj.id),
            root,
            &HashMap::new(),
            now_ms,
            false,
        );
        db.commit_agent_poll_batch(&out_zed.writes).unwrap();

        let sessions = sessions_history(&db, &proj.id, None).unwrap();

        let cop = sessions.iter().find(|s| s.agent == "copilot").expect("copilot");
        assert_eq!(cop.events.len(), 3);
        assert_eq!(cop.events[0].file_path.as_deref(), Some("src/server.ts"));
        assert_eq!(cop.events[1].kind, AgentEventKind::Edit);
        assert_eq!(cop.events[2].kind, AgentEventKind::Command);

        let aider_s = sessions.iter().find(|s| s.agent == "aider").expect("aider");
        assert!(aider_s
            .events
            .iter()
            .any(|e| e.kind == AgentEventKind::Edit && e.file_path.as_deref() == Some("src/app.py")));
        assert!(aider_s
            .events
            .iter()
            .any(|e| e.kind == AgentEventKind::Create && e.file_path.as_deref() == Some("src/utils.py")));
        assert!(aider_s.events.iter().any(|e| e.kind == AgentEventKind::Command));

        let goose_s = sessions.iter().find(|s| s.agent == "goose").expect("goose");
        assert_eq!(goose_s.events.len(), 2);
        assert_eq!(goose_s.events[0].kind, AgentEventKind::Read);
        assert_eq!(goose_s.events[0].file_path.as_deref(), Some("src/goose.py"));
        assert_eq!(goose_s.events[1].kind, AgentEventKind::Edit);

        let amp_s = sessions.iter().find(|s| s.agent == "amp").expect("amp");
        assert_eq!(amp_s.events.len(), 3);
        assert_eq!(amp_s.events[0].file_path.as_deref(), Some("src/db.ts"));
        assert_eq!(amp_s.events[2].kind, AgentEventKind::Create);
        assert_eq!(amp_s.events[2].file_path.as_deref(), Some("src/schema.ts"));

        let zed_s = sessions.iter().find(|s| s.agent == "zed").expect("zed zstd");
        assert_eq!(zed_s.events.len(), 2);
        assert_eq!(zed_s.events[0].kind, AgentEventKind::Read);
        assert_eq!(zed_s.events[0].file_path.as_deref(), Some("src/zed_mod.rs"));
        assert_eq!(zed_s.events[1].kind, AgentEventKind::Edit);
    }

    #[test]
    fn phase_b1_registry_and_discover_pc_agents() {
        let db = Database::new_in_memory().unwrap();
        let all_before = list_profiles(&db);
        assert!(all_before.len() >= 15);
        assert!(all_before.iter().any(|p| p.id == "zed" && p.builtin && p.enabled));

        // Disable a built-in via upsert
        let mut cursor_prof = all_before.iter().find(|p| p.id == "cursor").unwrap().clone();
        cursor_prof.enabled = false;
        let saved_builtin = upsert_profile(&db, cursor_prof).unwrap();
        assert!(saved_builtin.builtin);
        assert!(!saved_builtin.enabled);

        // Built-in deletion must be refused
        assert!(delete_profile(&db, "cursor").is_err());

        // Add & delete custom profile
        let custom_prof = AgentProfile {
            id: "my-custom-agent".into(),
            name: "My Custom Agent".into(),
            color: "#8b5cf6".into(),
            icon: "robot".into(),
            builtin: false,
            enabled: true,
            source_kind: AgentSourceKind::Jsonl,
            config: serde_json::json!({ "path": "/tmp/custom.jsonl" }),
        };
        upsert_profile(&db, custom_prof).unwrap();
        assert!(list_profiles(&db).iter().any(|p| p.id == "my-custom-agent" && !p.builtin));

        // discover_pc_agents lists all built-ins, marks hook-installable agents, respects disabled flag
        let discovered = discover_pc_agents(&db, None);
        assert_eq!(discovered.len(), 15);
        let d_cursor = discovered.iter().find(|d| d.id == "cursor").unwrap();
        assert!(!d_cursor.enabled);
        assert!(d_cursor.supports_hook_install);
        let d_aider = discovered.iter().find(|d| d.id == "aider").unwrap();
        assert!(!d_aider.supports_hook_install);

        delete_profile(&db, "my-custom-agent").unwrap();
        assert!(!list_profiles(&db).iter().any(|p| p.id == "my-custom-agent"));
    }

    #[test]
    fn phase_b2_custom_jsonl_and_regex_profiles_and_test_dry_run() {
        let tmp = temp_dir("custom-profiles");
        let root = tmp.join("repo");
        fs::create_dir_all(&root).unwrap();

        // 1. Custom JSONL with JSON pointers & kindMap
        let jsonl_file = tmp.join("agent.jsonl");
        let f1 = root.join("src/engine.rs").to_string_lossy().into_owned();
        let outside = "/outside/other/file.rs";
        fs::write(
            &jsonl_file,
            format!(
                "{}\n{}\n{}\n",
                serde_json::json!({
                    "meta": { "ts": "2026-06-03T10:00:01Z", "sid": "s-42", "cwd": root.to_string_lossy() },
                    "call": { "tool": "my_open", "target": { "file": f1 } }
                }),
                serde_json::json!({
                    "meta": { "ts": "2026-06-03T10:00:05Z", "sid": "s-42", "cwd": root.to_string_lossy() },
                    "call": { "tool": "my_patch", "target": { "file": f1 } }
                }),
                serde_json::json!({
                    "meta": { "ts": "2026-06-03T10:00:08Z", "sid": "s-42" },
                    "call": { "tool": "my_open", "target": { "file": outside } }
                })
            ),
        )
        .unwrap();

        let jsonl_profile = AgentProfile {
            id: "hermes".into(),
            name: "Hermes".into(),
            color: "#8b5cf6".into(),
            icon: "robot".into(),
            builtin: false,
            enabled: true,
            source_kind: AgentSourceKind::Jsonl,
            config: serde_json::json!({
                "path": jsonl_file.to_string_lossy(),
                "tsPath": "/meta/ts",
                "sessionIdPath": "/meta/sid",
                "cwdPath": "/meta/cwd",
                "toolNamePath": "/call/tool",
                "filePathPtr": "/call/target/file",
                "kindMap": { "my_open": "read", "my_patch": "edit" }
            }),
        };

        let res = test_profile(&jsonl_profile, &jsonl_file, &root);
        assert!(res.error.is_none());
        assert_eq!(res.matched_events.len(), 2);
        assert_eq!(res.skipped_lines, 1); // outside path skipped
        assert_eq!(res.matched_events[0].kind, AgentEventKind::Read);
        assert_eq!(res.matched_events[0].file_path.as_deref(), Some("src/engine.rs"));
        assert_eq!(res.matched_events[1].kind, AgentEventKind::Edit);

        // 2. Custom Regex with named captures
        let log_file = tmp.join("agent.log");
        fs::write(
            &log_file,
            "2026-06-03T10:01:00Z [sess-9] READ src/lib.rs\n\
             unmatched noise line\n\
             2026-06-03T10:01:05Z [sess-9] EDIT src/lib.rs\n",
        )
        .unwrap();

        let regex_profile = AgentProfile {
            id: "regex-bot".into(),
            name: "Regex Bot".into(),
            color: "#14b8a6".into(),
            icon: "robot".into(),
            builtin: false,
            enabled: true,
            source_kind: AgentSourceKind::Regex,
            config: serde_json::json!({
                "path": log_file.to_string_lossy(),
                "pattern": r"^(?P<ts>\S+)\s+\[(?P<session>[^\]]+)\]\s+(?P<action>\w+)\s+(?P<path>\S+)$"
            }),
        };

        let rres = test_profile(&regex_profile, &log_file, &root);
        assert!(rres.error.is_none());
        assert_eq!(rres.matched_events.len(), 2);
        assert_eq!(rres.skipped_lines, 1);
        assert_eq!(rres.matched_events[0].kind, AgentEventKind::Read);
        assert_eq!(rres.matched_events[1].kind, AgentEventKind::Edit);
        assert_eq!(rres.matched_events[1].file_path.as_deref(), Some("src/lib.rs"));

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn phase_b2_custom_sqlite_guardrails_authorizer_row_cap_and_timeout() {
        let tmp = temp_dir("custom-sqlite-guard");
        let root = tmp.join("repo");
        fs::create_dir_all(&root).unwrap();
        let db_path = tmp.join("custom.db");

        // Seed 1,500 rows to verify the 1,000-row cap
        {
            let conn = rusqlite::Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "CREATE TABLE logs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    ts_ms INTEGER,
                    session_id TEXT,
                    kind TEXT,
                    file_path TEXT,
                    tool_name TEXT,
                    summary TEXT
                );",
            )
            .unwrap();
            let tx = conn.unchecked_transaction().unwrap();
            {
                let mut stmt = tx
                    .prepare("INSERT INTO logs (ts_ms, session_id, kind, file_path, tool_name, summary) VALUES (?1, 's1', 'read', 'src/a.rs', 'read_file', 'ok')")
                    .unwrap();
                for i in 0..1500i64 {
                    stmt.execute(rusqlite::params![1_780_000_000_000i64 + i]).unwrap();
                }
            }
            tx.commit().unwrap();
        }

        // 1. Valid SELECT respects the 1,000-row cap
        let (rows, skipped) = custom::run_guarded_sqlite_query(
            &db_path,
            "SELECT ts_ms, session_id, kind, file_path, tool_name, summary FROM logs",
            &root,
            "s1",
            custom::SQLITE_MAX_ROWS,
            custom::SQLITE_TIMEOUT,
        )
        .unwrap();
        assert_eq!(skipped, 0);
        assert_eq!(rows.len(), 1_000);

        // 2. Authorizer rejects INSERT
        let insert_err = custom::run_guarded_sqlite_query(
            &db_path,
            "INSERT INTO logs (ts_ms, session_id, kind, file_path, tool_name) VALUES (1, 's', 'read', 'a', 't')",
            &root,
            "s1",
            custom::SQLITE_MAX_ROWS,
            custom::SQLITE_TIMEOUT,
        );
        assert!(insert_err.is_err(), "INSERT must be rejected by authorizer");

        // 3. Authorizer rejects ATTACH DATABASE
        let attach_err = custom::run_guarded_sqlite_query(
            &db_path,
            "ATTACH DATABASE ':memory:' AS evil",
            &root,
            "s1",
            custom::SQLITE_MAX_ROWS,
            custom::SQLITE_TIMEOUT,
        );
        assert!(attach_err.is_err(), "ATTACH must be rejected by authorizer");

        // 4. Authorizer rejects PRAGMA
        let pragma_err = custom::run_guarded_sqlite_query(
            &db_path,
            "PRAGMA table_info(logs)",
            &root,
            "s1",
            custom::SQLITE_MAX_ROWS,
            custom::SQLITE_TIMEOUT,
        );
        assert!(pragma_err.is_err(), "PRAGMA must be rejected by authorizer");

        // 5. progress_handler aborts a runaway recursive CTE after timeout
        let cte_start = Instant::now();
        let cte_err = custom::run_guarded_sqlite_query(
            &db_path,
            "WITH RECURSIVE cnt(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM cnt) \
             SELECT SUM(x) AS ts_ms, 's1' AS session_id, 'read' AS kind, 'src/a.rs' AS file_path, 'cte' AS tool_name FROM cnt",
            &root,
            "s1",
            custom::SQLITE_MAX_ROWS,
            Duration::from_millis(250),
        );
        assert!(cte_err.is_err(), "Runaway recursive CTE must be aborted");
        assert!(
            cte_start.elapsed() < Duration::from_secs(3),
            "CTE abort should happen promptly"
        );

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn phase_b2_otlp_span_normalization_and_hook_snippets() {
        let otlp_body = serde_json::json!({
            "resourceSpans": [{
                "resource": {
                    "attributes": [
                        { "key": "service.name", "value": { "stringValue": "claude-code" } },
                        { "key": "workspace.root", "value": { "stringValue": "/workspace/demo-app" } }
                    ]
                },
                "scopeSpans": [{
                    "spans": [{
                        "traceId": "trace-abc",
                        "name": "edit_file",
                        "startTimeUnixNano": "1780500000000000000",
                        "attributes": [
                            { "key": "gen_ai.system", "value": { "stringValue": "anthropic" } },
                            { "key": "gen_ai.operation.name", "value": { "stringValue": "execute_tool" } },
                            { "key": "ai.agent.tool.name", "value": { "stringValue": "edit_file" } },
                            { "key": "file.path", "value": { "stringValue": "/workspace/demo-app/src/main.ts" } },
                            { "key": "gen_ai.conversation.id", "value": { "stringValue": "conv-99" } }
                        ]
                    }]
                }]
            }]
        });

        let events = ingest::parse_otlp_traces(&otlp_body);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].agent_id, "claude");
        assert_eq!(events[0].session_id, "conv-99");
        assert_eq!(events[0].kind.as_deref(), Some("edit"));
        assert_eq!(events[0].tool_name.as_deref(), Some("edit_file"));
        assert_eq!(
            events[0].file_path.as_deref(),
            Some("/workspace/demo-app/src/main.ts")
        );
        assert_eq!(events[0].ts_ms, Some(1_780_500_000_000));

        // Verify all supported hook snippets
        for id in ["claude", "codex", "cursor", "gemini-cli", "otlp", "curl", "dropfolder"] {
            let snip = hook_snippet(id, 4319, "tok-xyz");
            assert_eq!(snip.agent_id, id);
            assert!(!snip.snippet.is_empty());
            if id != "dropfolder" {
                assert!(snip.snippet.contains("tok-xyz") || snip.snippet.contains("4319"));
            }
        }
    }

    #[tokio::test]
    async fn phase_b2_loopback_http_and_otlp_listener_security_and_ingest() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpStream;

        let db = Database::new_in_memory().unwrap();
        let proj_dir = temp_dir("ingest-proj");
        let proj = db
            .create_project(
                "ingest-demo",
                &proj_dir.to_string_lossy(),
                "PRIVATE",
                "COMPLETED",
                "local",
            )
            .unwrap();
        let token = db.get_or_create_ingest_token().unwrap();

        let listener = ingest::spawn_listener(0, token.clone(), db.clone(), None).await;
        let (port, shutdown_tx) = match listener {
            Ok(listener) => listener,
            // Sandboxes that deny all sockets (macOS sandbox-exec) cannot run this test.
            Err(e) if e.contains("Operation not permitted") => {
                eprintln!("skipping loopback ingest test: binding is not permitted here ({e})");
                return;
            }
            Err(e) => panic!("{e}"),
        };

        async fn send_raw(port: u16, raw: &[u8]) -> (u16, String) {
            let mut stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
            stream.write_all(raw).await.unwrap();
            let mut resp = Vec::new();
            let _ = stream.read_to_end(&mut resp).await;
            let text = String::from_utf8_lossy(&resp).into_owned();
            let status = text
                .lines()
                .next()
                .and_then(|l| l.split_whitespace().nth(1))
                .and_then(|code| code.parse::<u16>().ok())
                .unwrap_or(0);
            (status, text)
        }

        let valid_body = serde_json::json!({
            "agentId": "custom-hook",
            "sessionId": "hook-sess-1",
            "cwd": proj_dir.to_string_lossy(),
            "filePath": "src/hooked.rs",
            "kind": "edit",
            "toolName": "Edit",
            "summary": "run API_KEY=supersecret999"
        })
        .to_string();

        // 1. Missing Bearer token -> 401
        let req_no_auth = format!(
            "POST /v1/agent-events HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
            valid_body.len(),
            valid_body
        );
        let (code, _) = send_raw(port, req_no_auth.as_bytes()).await;
        assert_eq!(code, 401);

        // 2. Bad Host header (DNS rebinding) -> 403
        let req_bad_host = format!(
            "POST /v1/agent-events HTTP/1.1\r\nHost: evil.example:{port}\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
            valid_body.len(),
            valid_body
        );
        let (code, _) = send_raw(port, req_bad_host.as_bytes()).await;
        assert_eq!(code, 403);

        // 3. Origin header present (browser CSRF) -> 403
        let req_origin = format!(
            "POST /v1/agent-events HTTP/1.1\r\nHost: localhost:{port}\r\nOrigin: https://evil.example\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
            valid_body.len(),
            valid_body
        );
        let (code, _) = send_raw(port, req_origin.as_bytes()).await;
        assert_eq!(code, 403);

        // 4. Wrong Content-Type -> 415
        let req_bad_ct = format!(
            "POST /v1/agent-events HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {token}\r\nContent-Type: text/plain\r\nContent-Length: {}\r\n\r\n{}",
            valid_body.len(),
            valid_body
        );
        let (code, _) = send_raw(port, req_bad_ct.as_bytes()).await;
        assert_eq!(code, 415);

        // 5. Body > 256 KiB -> 413
        let big_len = ingest::MAX_BODY_BYTES + 100;
        let req_too_big = format!(
            "POST /v1/agent-events HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nContent-Length: {big_len}\r\n\r\n"
        );
        let (code, _) = send_raw(port, req_too_big.as_bytes()).await;
        assert_eq!(code, 413);

        // 6. Valid POST /v1/agent-events -> 200 & persisted with secret redaction
        let req_ok = format!(
            "POST /v1/agent-events HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
            valid_body.len(),
            valid_body
        );
        let (code, _) = send_raw(port, req_ok.as_bytes()).await;
        assert_eq!(code, 200);

        // 7. Valid POST /v1/traces (OTLP) -> 200 & persisted
        let otlp_body = serde_json::json!({
            "resourceSpans": [{
                "resource": {
                    "attributes": [
                        { "key": "gen_ai.system", "value": { "stringValue": "openai" } },
                        { "key": "cwd", "value": { "stringValue": proj_dir.to_string_lossy() } }
                    ]
                },
                "scopeSpans": [{
                    "spans": [{
                        "traceId": "otlp-t1",
                        "name": "read_file",
                        "startTimeUnixNano": "1780500001000000000",
                        "attributes": [
                            { "key": "ai.agent.tool.name", "value": { "stringValue": "read_file" } },
                            { "key": "file.path", "value": { "stringValue": proj_dir.join("src/otlp.rs").to_string_lossy() } }
                        ]
                    }]
                }]
            }]
        })
        .to_string();
        let req_otlp = format!(
            "POST /v1/traces HTTP/1.1\r\nHost: localhost:{port}\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\n\r\n{}",
            otlp_body.len(),
            otlp_body
        );
        let (code, _) = send_raw(port, req_otlp.as_bytes()).await;
        assert_eq!(code, 200);

        let sessions = sessions_history(&db, &proj.id, None).unwrap();
        assert_eq!(sessions.len(), 2);
        let hook_s = sessions.iter().find(|s| s.agent == "custom-hook").unwrap();
        assert_eq!(hook_s.events[0].file_path.as_deref(), Some("src/hooked.rs"));
        assert!(!hook_s.events[0]
            .summary
            .as_deref()
            .unwrap_or("")
            .contains("supersecret999"));

        let otlp_s = sessions.iter().find(|s| s.agent == "codex").unwrap();
        assert_eq!(otlp_s.events[0].file_path.as_deref(), Some("src/otlp.rs"));
        assert_eq!(otlp_s.events[0].kind, AgentEventKind::Read);

        let _ = shutdown_tx.send(());
        let _ = fs::remove_dir_all(&proj_dir);
    }

    #[test]
    fn phase_b3_watcher_detects_changes_and_ignores_missing_dirs() {
        use std::sync::{Arc, Mutex as StdMutex};

        let watch_dir = temp_dir("watcher-live");
        let missing_dir = watch_dir.join("does-not-exist");
        let notified: Arc<StdMutex<Vec<String>>> = Arc::new(StdMutex::new(Vec::new()));
        let notified_cb = Arc::clone(&notified);

        let tracker = watcher::AgentTracker::start_with_callback(
            vec![watch_dir.clone(), missing_dir],
            Arc::new(move |paths| {
                if let Ok(mut guard) = notified_cb.lock() {
                    guard.extend(paths);
                }
            }),
        );
        // Only existing directories are watched; missing dirs never block or fail
        assert_eq!(tracker.watched_count(), 1);

        // Nobody has asked for agent activity yet, so nothing is scanned or reported
        std::thread::sleep(Duration::from_millis(100));
        fs::write(watch_dir.join("before-anyone-asked.jsonl"), "{}\n").unwrap();
        std::thread::sleep(Duration::from_millis(2_000));
        assert!(notified.lock().unwrap().is_empty());

        // Once asked, give the baseline scan a moment, then write a new transcript file
        tracker.keep_watching();
        std::thread::sleep(Duration::from_millis(600));
        let new_file = watch_dir.join("session-live.jsonl");
        fs::write(&new_file, "{\"kind\":\"edit\"}\n").unwrap();

        let wait_start = Instant::now();
        let mut saw_file = false;
        while wait_start.elapsed() < Duration::from_secs(3) {
            if let Ok(guard) = notified.lock() {
                if guard.iter().any(|p| p.ends_with("session-live.jsonl")) {
                    saw_file = true;
                    break;
                }
            }
            std::thread::sleep(Duration::from_millis(50));
        }

        tracker.stop();
        assert!(saw_file, "AgentTracker must notify on newly written file");

        let _ = fs::remove_dir_all(&watch_dir);
    }
}
