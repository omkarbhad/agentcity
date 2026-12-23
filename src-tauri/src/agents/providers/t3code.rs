//! T3 Code (`~/.t3/userdata/statev2.sqlite`), an app that runs other agents.
//!
//! Its threads are read fresh on each poll and never stored. An agent that also writes its
//! own log keeps the session read from there and only gets the thread's title; T3 Code
//! supplies the steps of the rest.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use rusqlite::{params, Connection, Row};
use serde_json::Value;

use crate::agents::providers::shell::{command_event, ShellCall};
use crate::agents::providers::{
    map_generic_tool_call, open_readonly_sqlite, path_matches_root, paths_overlap,
    redact_and_cap_summary, relative_to_root,
};
use crate::agents::turn::TurnReader;
use crate::agents::types::{
    build_session_from_events, event_from_record, format_ts_ms, make_session_id, parse_ts_ms, AgentEvent,
    AgentEventKind, AgentSession,
};
use crate::analysis::db::{AgentEventRecord, NewAgentEvent};

pub const APP_ID: &str = "t3code";
const APP_NAME: &str = "T3 Code";
const MAX_THREADS: i64 = 50;
const MAX_STEPS: i64 = 400;

pub fn default_db_path() -> Option<PathBuf> {
    let home = std::env::var("T3CODE_HOME")
        .ok()
        .filter(|dir| !dir.trim().is_empty())
        .map(PathBuf::from)
        .or_else(|| dirs::home_dir().map(|home| home.join(".t3")))?;
    let db = home.join("userdata").join("statev2.sqlite");
    db.is_file().then_some(db)
}

/// Our id for the agent T3 Code drives.
fn agent_id(driver: &str) -> String {
    match driver {
        "claudeAgent" => "claude".to_string(),
        other => other.trim_start_matches("acpRegistry_").replace('_', "-").to_ascii_lowercase(),
    }
}

struct Thread {
    id: String,
    title: String,
    /// The project's folder, and the separate checkout this thread works in.
    folder: PathBuf,
    checkout: Option<PathBuf>,
}

fn threads(conn: &Connection, since_ms: i64) -> rusqlite::Result<Vec<Thread>> {
    conn.prepare(
        "SELECT t.thread_id, t.title, p.workspace_root, json_extract(t.payload_json, '$.worktreePath')
           FROM orchestration_v2_projection_threads t
           JOIN projection_projects p ON p.project_id = t.project_id
          WHERE t.deleted_at IS NULL AND t.updated_at >= ?1
          ORDER BY t.updated_at DESC",
    )?
    .query_map(params![format_ts_ms(since_ms)], |row| {
        Ok(Thread {
            id: row.get(0)?,
            title: row.get(1)?,
            folder: PathBuf::from(row.get::<_, String>(2)?),
            checkout: row.get::<_, Option<String>>(3)?.map(PathBuf::from),
        })
    })?
    .collect()
}

/// The agent sessions behind a thread: which one each part belongs to, and the agent that ran it.
fn native_sessions(conn: &Connection, thread: &str) -> rusqlite::Result<HashMap<String, (String, String)>> {
    conn.prepare(
        "SELECT provider_thread_id, json_extract(payload_json, '$.driver'),
                json_extract(payload_json, '$.nativeThreadRef.nativeId')
           FROM orchestration_v2_projection_provider_threads WHERE thread_id = ?1",
    )?
    .query_map(params![thread], |row| {
        let part: String = row.get(0)?;
        let driver: Option<String> = row.get(1)?;
        let native: Option<String> = row.get(2)?;
        let agent = agent_id(driver.as_deref().unwrap_or(APP_ID));
        Ok((part.clone(), (agent, native.unwrap_or(part))))
    })?
    .collect()
}

struct Step {
    part: Option<String>,
    seq: i64,
    kind: String,
    status: String,
    ts_ms: i64,
    tool: Option<String>,
    input: Option<String>,
    purpose: Option<String>,
    file: Option<String>,
    operation: Option<String>,
    pattern: Option<String>,
    title: Option<String>,
}

fn step(row: &Row<'_>) -> rusqlite::Result<Step> {
    let started: Option<String> = row.get(4)?;
    Ok(Step {
        part: row.get(0)?,
        seq: row.get(1)?,
        kind: row.get(2)?,
        status: row.get(3)?,
        ts_ms: started.as_deref().and_then(parse_ts_ms).unwrap_or_default(),
        tool: row.get(5)?,
        input: row.get(6)?,
        purpose: row.get(7)?,
        file: row.get(8)?,
        operation: row.get(9)?,
        pattern: row.get(10)?,
        title: row.get(11)?,
    })
}

/// The latest steps of a thread, oldest first.
fn steps(conn: &Connection, thread: &str) -> rusqlite::Result<Vec<Step>> {
    let mut steps = conn
        .prepare(
            "SELECT provider_thread_id, ordinal, type, status,
                    COALESCE(json_extract(payload_json, '$.startedAt'), updated_at),
                    json_extract(payload_json, '$.toolName'),
                    CASE type WHEN 'dynamic_tool' THEN json_extract(payload_json, '$.input')
                              ELSE substr(json_extract(payload_json, '$.input'), 1, 4000) END,
                    json_extract(payload_json, '$.description'),
                    json_extract(payload_json, '$.fileName'),
                    json_extract(payload_json, '$.operation'),
                    json_extract(payload_json, '$.pattern'),
                    json_extract(payload_json, '$.title')
               FROM orchestration_v2_projection_turn_items
              WHERE thread_id = ?1
                AND type IN ('command_execution', 'dynamic_tool', 'file_change', 'file_search', 'subagent')
              ORDER BY ordinal DESC LIMIT ?2",
        )?
        .query_map(params![thread, MAX_STEPS], step)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    steps.reverse();
    Ok(steps)
}

fn event(step: &Step, root: &Path, cwd: &Path) -> Option<NewAgentEvent> {
    let in_root = path_matches_root(root, cwd);
    let failed = step.status == "failed";
    let tool = step.tool.as_deref().unwrap_or(&step.kind);
    let input = step.input.as_deref().unwrap_or_default();
    let plain = |kind: AgentEventKind, file_path: Option<String>, words: Option<&str>| NewAgentEvent {
        ts_ms: step.ts_ms,
        kind: if failed { AgentEventKind::Error } else { kind }.as_str().to_string(),
        file_path,
        tool_name: tool.to_string(),
        summary: words.map(redact_and_cap_summary).filter(|words| !words.is_empty()),
        lines_added: None,
        lines_removed: None,
    };
    match step.kind.as_str() {
        "command_execution" => {
            let call = ShellCall { tool_name: tool, command: input, purpose: step.purpose.as_deref(), failed };
            command_event(call, step.ts_ms, root, Some(cwd), in_root)
        }
        "file_change" => {
            let kind = match step.operation.as_deref() {
                Some("create") => AgentEventKind::Create,
                Some("delete") => AgentEventKind::Delete,
                _ => AgentEventKind::Edit,
            };
            Some(plain(kind, Some(relative_to_root(root, step.file.as_deref()?, Some(cwd))?), None))
        }
        "file_search" if in_root => Some(plain(AgentEventKind::Search, None, step.pattern.as_deref())),
        "subagent" if in_root => Some(plain(AgentEventKind::Subagent, None, step.title.as_deref())),
        "dynamic_tool" => {
            let input: Value = serde_json::from_str(input).ok()?;
            map_generic_tool_call(tool, &input, step.ts_ms, root, Some(cwd), in_root, failed)
        }
        _ => None,
    }
}

/// What the thread is doing, from its latest run. Only the part that ran last can be at work.
fn turn(conn: &Connection, thread: &str, part: &str, last: Option<&Step>) -> TurnReader {
    let mut turn = TurnReader::default();
    let run = conn.query_row(
        "SELECT provider_thread_id, status, requested_at, completed_at
           FROM orchestration_v2_projection_runs WHERE thread_id = ?1 ORDER BY ordinal DESC LIMIT 1",
        params![thread],
        |row| Ok((row.get::<_, Option<String>>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?, row.get::<_, Option<String>>(3)?)),
    );
    let Ok((ran, status, asked, completed)) = run else {
        return turn;
    };
    let asked = parse_ts_ms(&asked).unwrap_or_default();
    let last_ms = last.map_or(asked, |step| step.ts_ms.max(asked));
    if status != "running" || ran.is_some_and(|ran| ran != part) {
        turn.end(completed.as_deref().and_then(parse_ts_ms).unwrap_or(last_ms));
        return turn;
    }
    match last {
        Some(step) if step.status == "running" => {
            turn.call("step", step.tool.as_deref().unwrap_or(&step.kind), step.ts_ms);
        }
        _ => turn.start(last_ms),
    }
    turn
}

/// The folder a thread's paths are relative to: the project's, or the same place in its own checkout.
fn thread_root(thread: &Thread, root: &Path) -> PathBuf {
    let Some(checkout) = &thread.checkout else {
        return root.to_path_buf();
    };
    if path_matches_root(&thread.folder, root) {
        match relative_to_root(&thread.folder, &root.to_string_lossy(), None) {
            Some(inside) => checkout.join(inside),
            None => checkout.clone(),
        }
    } else {
        root.to_path_buf()
    }
}

fn add_thread(
    conn: &Connection,
    thread: &Thread,
    project_id: Option<&str>,
    root: &Path,
    now_ms: i64,
    shows: &dyn Fn(&str) -> bool,
    sessions: &mut Vec<AgentSession>,
) -> rusqlite::Result<()> {
    let natives = native_sessions(conn, &thread.id)?;
    let mut known = HashSet::new();
    for (_, native) in natives.values() {
        let suffix = format!(":{native}");
        for session in sessions.iter_mut().filter(|session| session.id.ends_with(&suffix)) {
            session.title = Some(thread.title.clone());
            session.app = Some(APP_NAME.to_string());
            known.insert(native.as_str());
        }
    }
    if natives.values().all(|(agent, native)| known.contains(native.as_str()) || !shows(agent)) {
        return Ok(());
    }

    let own_root = thread_root(thread, root);
    let cwd = thread.checkout.as_ref().unwrap_or(&thread.folder);
    let mut groups: HashMap<&(String, String), Vec<&Step>> = HashMap::new();
    let steps = steps(conn, &thread.id)?;
    for step in &steps {
        let Some(native) = step.part.as_ref().and_then(|part| natives.get(part)) else {
            continue;
        };
        if !known.contains(native.1.as_str()) && shows(&native.0) {
            groups.entry(native).or_default().push(step);
        }
    }
    for ((agent, native), steps) in groups {
        let events: Vec<AgentEvent> = steps
            .iter()
            .filter_map(|step| {
                let event = event(step, &own_root, cwd)?;
                Some(event_from_record(AgentEventRecord {
                    seq: step.seq,
                    ts_ms: event.ts_ms,
                    kind: event.kind,
                    file_path: event.file_path,
                    tool_name: event.tool_name,
                    summary: event.summary,
                    lines_added: event.lines_added,
                    lines_removed: event.lines_removed,
                }))
            })
            .collect();
        let last = steps.last().copied();
        let part = last.and_then(|step| step.part.as_deref()).unwrap_or_default();
        let last_ms = last.map_or(0, |step| step.ts_ms);
        let id = make_session_id(project_id, agent, native);
        let mut session = build_session_from_events(agent.clone(), id, None, last_ms, now_ms, events)
            .with_turn(turn(conn, &thread.id, part, last).0, now_ms);
        session.title = Some(thread.title.clone());
        session.app = Some(APP_NAME.to_string());
        sessions.push(session);
    }
    Ok(())
}

/// Adds what T3 Code knows about `root` to the sessions read from the agents' own logs.
/// `shows` says which agents the person wants to see.
pub fn add_sessions(
    db_path: &Path,
    project_id: Option<&str>,
    root: &Path,
    since_ms: i64,
    now_ms: i64,
    shows: &dyn Fn(&str) -> bool,
    sessions: &mut Vec<AgentSession>,
) {
    let Some(conn) = open_readonly_sqlite(db_path) else {
        return;
    };
    let result = threads(&conn, since_ms).and_then(|threads| {
        threads
            .iter()
            .filter(|thread| paths_overlap(&thread.folder, root))
            .take(MAX_THREADS as usize)
            .try_for_each(|thread| add_thread(&conn, thread, project_id, root, now_ms, shows, sessions))
    });
    // Another version of T3 Code may store its threads in another way.
    if let Err(err) = result {
        log::debug!("T3 Code's threads could not be read: {err}");
    }
}

/// Where its database is, and how many threads it has: all, and in `root`.
pub fn discover(root: Option<&Path>) -> (Vec<String>, usize, usize) {
    let Some(db) = default_db_path() else {
        return (Vec::new(), 0, 0);
    };
    let threads = open_readonly_sqlite(&db).and_then(|conn| threads(&conn, 0).ok()).unwrap_or_default();
    let here = threads.iter().filter(|thread| root.is_some_and(|root| paths_overlap(&thread.folder, root))).count();
    (vec![db.to_string_lossy().into_owned()], threads.len(), here)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agents::turn::TurnState;

    const NOW: &str = "2026-06-01T10:10:00.000Z";

    /// Two agents in one thread: Claude Code, which keeps its own log, and Codex.
    fn store(folder: &Path, checkout: Option<&Path>) -> PathBuf {
        let path = folder.join("statev2.sqlite");
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch(
            "CREATE TABLE projection_projects (project_id, workspace_root);
             CREATE TABLE orchestration_v2_projection_threads (thread_id, project_id, title, updated_at, deleted_at, payload_json);
             CREATE TABLE orchestration_v2_projection_provider_threads (provider_thread_id, thread_id, payload_json);
             CREATE TABLE orchestration_v2_projection_runs (thread_id, provider_thread_id, ordinal, status, requested_at, completed_at);
             CREATE TABLE orchestration_v2_projection_turn_items (thread_id, provider_thread_id, ordinal, type, status, updated_at, payload_json);",
        )
        .unwrap();
        conn.execute("INSERT INTO projection_projects VALUES ('p', ?1)", params![folder.to_string_lossy()]).unwrap();
        let place = serde_json::json!({ "worktreePath": checkout }).to_string();
        conn.execute(
            "INSERT INTO orchestration_v2_projection_threads VALUES ('t', 'p', 'Fix the login', ?1, NULL, ?2)",
            params![NOW, place],
        )
        .unwrap();
        for (part, driver, native) in [("a", "claudeAgent", "claude-1"), ("b", "codex", "codex-1")] {
            let payload = serde_json::json!({ "driver": driver, "nativeThreadRef": { "nativeId": native } });
            conn.execute(
                "INSERT INTO orchestration_v2_projection_provider_threads VALUES (?1, 't', ?2)",
                params![part, payload.to_string()],
            )
            .unwrap();
        }
        conn.execute(
            "INSERT INTO orchestration_v2_projection_runs VALUES ('t', 'b', 1, 'running', '2026-06-01T10:00:00.000Z', NULL)",
            [],
        )
        .unwrap();
        let base = checkout.unwrap_or(folder);
        let steps = [
            ("a", "command_execution", "completed", serde_json::json!({ "input": "ls" })),
            ("b", "file_change", "completed", serde_json::json!({ "fileName": base.join("src/a.ts"), "operation": "edit" })),
            ("b", "dynamic_tool", "completed", serde_json::json!({ "toolName": "Read", "input": { "file_path": base.join("src/b.ts") } })),
            ("b", "dynamic_tool", "completed", serde_json::json!({ "toolName": "Read", "input": { "file_path": "/etc/hosts" } })),
            ("b", "command_execution", "running", serde_json::json!({ "input": "cd /x && pnpm test", "description": "Run the tests" })),
        ];
        for (i, (part, kind, status, mut payload)) in steps.into_iter().enumerate() {
            payload["startedAt"] = format!("2026-06-01T10:09:0{i}.000Z").into();
            conn.execute(
                "INSERT INTO orchestration_v2_projection_turn_items VALUES ('t', ?1, ?2, ?3, ?4, ?5, ?6)",
                params![part, i as i64 + 1, kind, status, NOW, payload.to_string()],
            )
            .unwrap();
        }
        path
    }

    fn folder(name: &str) -> PathBuf {
        let folder = std::env::temp_dir().join(format!("agentcity-t3-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&folder);
        std::fs::create_dir_all(&folder).unwrap();
        folder
    }

    fn read(db: &Path, root: &Path, shows: &dyn Fn(&str) -> bool, sessions: &mut Vec<AgentSession>) {
        add_sessions(db, Some("p1"), root, 0, parse_ts_ms(NOW).unwrap(), shows, sessions);
    }

    #[test]
    fn names_a_session_read_from_its_own_log_and_adds_the_others() {
        let root = folder("both");
        let db = store(&root, None);
        let own = make_session_id(Some("p1"), "claude", "claude-1");
        let mut sessions = vec![build_session_from_events("claude".into(), own.clone(), None, 0, 0, Vec::new())];
        read(&db, &root, &|_| true, &mut sessions);

        assert_eq!(sessions.len(), 2);
        assert_eq!((sessions[0].id.as_str(), sessions[0].events.len()), (own.as_str(), 0), "nothing is added twice");
        for session in &sessions {
            assert_eq!((session.title.as_deref(), session.app.as_deref()), (Some("Fix the login"), Some("T3 Code")));
        }
        let codex = &sessions[1];
        assert_eq!((codex.agent.as_str(), codex.active), ("codex", true));
        let steps: Vec<_> = codex.events.iter().map(|e| (e.kind, e.file_path.as_deref(), e.summary.as_deref())).collect();
        assert_eq!(
            steps,
            [
                (AgentEventKind::Edit, Some("src/a.ts"), None),
                (AgentEventKind::Read, Some("src/b.ts"), None),
                (AgentEventKind::Command, None, Some("Run the tests")),
            ]
        );
        let turn = codex.turn.as_ref().unwrap();
        assert_eq!((turn.state, turn.since_ms), (TurnState::Running, codex.events[2].ts_ms));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn follows_a_thread_into_its_own_checkout_and_respects_what_is_hidden() {
        let (root, checkout) = (folder("main"), folder("checkout"));
        let db = store(&root, Some(&checkout));
        let mut sessions = Vec::new();
        read(&db, &root, &|agent| agent != "claude", &mut sessions);
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].events[0].file_path.as_deref(), Some("src/a.ts"));

        let mut elsewhere = Vec::new();
        read(&db, Path::new("/somewhere/else"), &|_| true, &mut elsewhere);
        assert!(elsewhere.is_empty());
        for folder in [root, checkout] {
            let _ = std::fs::remove_dir_all(folder);
        }
    }

    #[test]
    fn another_layout_of_the_database_is_left_alone() {
        let root = folder("other");
        let db = root.join("statev2.sqlite");
        Connection::open(&db).unwrap().execute_batch("CREATE TABLE something (x)").unwrap();
        let mut sessions = Vec::new();
        read(&db, &root, &|_| true, &mut sessions);
        assert!(sessions.is_empty());
        let _ = std::fs::remove_dir_all(&root);
    }
}
