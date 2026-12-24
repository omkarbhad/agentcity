use rusqlite::Row;
use rusqlite::{params, Connection, OptionalExtension, Result as SqlResult};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use codecity_core::layout::{
    Bounds, CitySnapshot, DistrictData, FileData, Position, SubDistrictData,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThumbnailDistrict {
    pub name: String,
    pub color: String,
    pub bounds: Option<Bounds>,
    pub sub_districts: Vec<ThumbnailDistrict>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThumbnailFile {
    pub position: Position,
    pub lines: usize,
    pub width: f32,
    pub district: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThumbnailData {
    pub districts: Vec<ThumbnailDistrict>,
    pub files: Vec<ThumbnailFile>,
}

/// The few snapshot fields a thumbnail draws; the rest is skipped while parsing.
#[derive(Deserialize)]
struct ThumbnailSource {
    districts: Vec<DistrictData>,
    files: Vec<ThumbnailSourceFile>,
}

#[derive(Deserialize)]
struct ThumbnailSourceFile {
    position: codecity_core::layout::Position,
    lines: usize,
    width: Option<f32>,
    functions: Vec<serde::de::IgnoredAny>,
    district: String,
}

fn thumbnail_file(f: &ThumbnailSourceFile) -> ThumbnailFile {
    ThumbnailFile {
        position: f.position.clone(),
        lines: f.lines,
        width: f
            .width
            .unwrap_or_else(|| (1.0 + f.functions.len() as f32 * 0.12).clamp(1.0, 2.2)),
        district: f.district.clone(),
    }
}

fn map_sub_district(d: SubDistrictData) -> ThumbnailDistrict {
    ThumbnailDistrict {
        name: d.name,
        color: d.color,
        bounds: Some(d.bounds),
        sub_districts: d.sub_districts.unwrap_or_default().into_iter().map(map_sub_district).collect(),
    }
}

fn map_district(d: DistrictData) -> ThumbnailDistrict {
    ThumbnailDistrict {
        name: d.name,
        color: d.color,
        bounds: Some(d.bounds),
        sub_districts: d.sub_districts.unwrap_or_default().into_iter().map(map_sub_district).collect(),
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct SecurityScanRecord {
    pub id: String,
    pub project_id: String,
    pub status: String,
    pub ruleset: String,
    pub total_findings: i64,
    pub error: Option<String>,
    pub started_at: String,
    pub finished_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct FindingRecord {
    pub id: String,
    pub scan_id: String,
    pub project_id: String,
    pub severity: String,
    pub rule_id: String,
    pub file_path: String,
    pub start_line: i64,
    pub end_line: i64,
    pub message: String,
    pub snippet: Option<String>,
}

#[derive(Debug, Clone)]
pub struct NewFinding {
    pub id: String,
    pub scan_id: String,
    pub project_id: String,
    pub severity: String,
    pub rule_id: String,
    pub file_path: String,
    pub start_line: i64,
    pub end_line: i64,
    pub message: String,
    pub snippet: Option<String>,
}

fn row_to_scan(r: &Row) -> SqlResult<SecurityScanRecord> {
    Ok(SecurityScanRecord {
        id: r.get(0)?,
        project_id: r.get(1)?,
        status: r.get(2)?,
        ruleset: r.get(3)?,
        total_findings: r.get(4)?,
        error: r.get(5)?,
        started_at: r.get(6)?,
        finished_at: r.get(7)?,
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProjectRecord {
    pub id: String,
    pub name: String,
    pub repo_url: String,
    pub visibility: String,
    pub status: String,
    pub file_count: i64,
    pub line_count: i64,
    pub progress: f64,
    pub progress_stage: String,
    pub progress_message: String,
    pub files_discovered: i64,
    pub files_parsed: i64,
    pub user_id: String,
    pub error: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    /// Whether files that `.gitignore` lists are left out of the city.
    pub respect_gitignore: bool,
}

/// The compressed city and network JSON of a project.
type StoredSnapshot = (Vec<u8>, Vec<u8>);

#[derive(Clone)]
pub struct Database {
    conn: Arc<Mutex<Connection>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenUiThreadRecord {
    pub id: String,
    pub project_id: String,
    pub title: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentProfileRecord {
    pub id: String,
    pub name: String,
    pub color: String,
    pub icon: String,
    pub builtin: bool,
    pub enabled: bool,
    pub source_kind: String,
    pub config_json: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct IngestConfig {
    pub enabled: bool,
    pub port: u16,
}

pub const DEFAULT_INGEST_PORT: u16 = 4319;
const INGEST_TOKEN_KEY: &str = "agents_ingest_token";
const INGEST_ENABLED_KEY: &str = "agents_ingest_enabled";
const INGEST_PORT_KEY: &str = "agents_ingest_port";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentSessionRecord {
    pub id: String,
    pub project_id: String,
    pub agent_id: String,
    pub external_id: String,
    pub parent_session_id: Option<String>,
    pub source_path: Option<String>,
    pub started_at_ms: i64,
    pub last_event_at_ms: i64,
    pub status: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewAgentEvent {
    pub ts_ms: i64,
    pub kind: String,
    pub file_path: Option<String>,
    pub tool_name: String,
    pub summary: Option<String>,
    pub lines_added: Option<i64>,
    pub lines_removed: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentEventRecord {
    pub seq: i64,
    pub ts_ms: i64,
    pub kind: String,
    pub file_path: Option<String>,
    pub tool_name: String,
    pub summary: Option<String>,
    pub lines_added: Option<i64>,
    pub lines_removed: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentCursorRecord {
    pub project_id: String,
    pub source_path: String,
    pub agent_id: String,
    pub byte_offset: u64,
    pub last_rowid: i64,
    pub file_size: u64,
    pub file_id: Option<String>,
    pub mtime_ms: i64,
    /// What the session was doing at this place in the file, as JSON.
    pub turn: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentSessionWithEvents {
    pub session: AgentSessionRecord,
    pub turn: Option<String>,
    pub events: Vec<AgentEventRecord>,
}

#[derive(Debug, Clone)]
pub struct AgentPollWrite {
    pub reset_session_ids: Vec<String>,
    pub sessions: Vec<AgentSessionRecord>,
    pub new_events: Vec<(String, Vec<NewAgentEvent>)>,
    pub cursor: Option<AgentCursorRecord>,
}

const AGENT_RETENTION_MS: i64 = 30 * 24 * 60 * 60 * 1000;

fn strip_verbatim_prefix_local(path: &Path) -> PathBuf {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{rest}"))
    } else if let Some(rest) = text.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        path.to_path_buf()
    }
}

/// Older versions stored the token here, in plain text.
const LEGACY_TOKEN_KEY: &str = "github_token";

#[cfg(not(test))]
fn keychain_entry(name: &str) -> keyring::Result<keyring::Entry> {
    keyring::Entry::new("com.codecity.desktop", name)
}

/// Tests must not see the keys of the person who runs them, nor make macOS ask for them.
#[cfg(test)]
fn keychain_entry(_name: &str) -> keyring::Result<keyring::Entry> {
    Ok(keyring::Entry::new_with_credential(Box::new(keyring::mock::MockCredential::default())))
}

fn github_keychain_entry() -> Option<keyring::Entry> {
    keychain_entry("github").ok()
}

/// Each provider behind the router has an entry of its own, so its key is only ever sent there.
fn router_keychain_entry(router: &str) -> Result<keyring::Entry, String> {
    keychain_entry(&format!("router_{router}_api_key"))
        .map_err(|e| format!("Keychain is unavailable: {e}"))
}

fn thesys_keychain_entry() -> Option<keyring::Entry> {
    keychain_entry("thesys_api_key").ok()
}

fn direct_keychain_entry() -> Option<keyring::Entry> {
    keychain_entry("openui_direct_api_key").ok()
}

/// Connection settings that SQLite does not persist in the file.
/// `foreign_keys` makes the schema's `ON DELETE CASCADE` clauses take effect.
fn configure(conn: &Connection) -> SqlResult<()> {
    conn.busy_timeout(std::time::Duration::from_secs(5))?;
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA foreign_keys = ON;
         PRAGMA temp_store = MEMORY;
         PRAGMA cache_size = -16000;",
    )
}

fn gzip_json<T: Serialize + ?Sized>(value: &T) -> Result<Vec<u8>, String> {
    let encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
    // serde_json writes a few bytes at a time; gather them so the encoder isn't called for each.
    let mut writer = std::io::BufWriter::with_capacity(1 << 16, encoder);
    serde_json::to_writer(&mut writer, value).map_err(|e| e.to_string())?;
    writer.into_inner().map_err(|e| e.to_string())?.finish().map_err(|e| e.to_string())
}

fn gunzip(compressed: &[u8]) -> Result<Vec<u8>, String> {
    let mut json = Vec::new();
    std::io::Read::read_to_end(&mut flate2::read::GzDecoder::new(compressed), &mut json)
        .map_err(|e| format!("Failed to unzip snapshot: {e}"))?;
    Ok(json)
}

/// Parsing a slice is many times faster than `serde_json::from_reader` on the gzip stream.
fn parse_json<T: serde::de::DeserializeOwned>(json: &[u8]) -> Result<T, String> {
    serde_json::from_slice(json).map_err(|e| format!("Failed to parse snapshot: {e}"))
}

impl Database {
    pub fn new() -> Result<Self, String> {
        let db_path = Self::db_path()?;
        let conn = Connection::open(&db_path).map_err(|e| e.to_string())?;
        configure(&conn).map_err(|e| e.to_string())?;
        let db = Self {
            conn: Arc::new(Mutex::new(conn)),
        };
        db.migrate().map_err(|e| e.to_string())?;
        Ok(db)
    }

    /// Jobs still marked as running when the app starts were interrupted (a crash
    /// or quit mid-analysis); mark them failed so they can be retried.
    pub fn reap_interrupted_jobs(&self) -> Result<usize, String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        let projects = tx
            .execute(
                "UPDATE projects SET status = 'FAILED', error = 'Interrupted: Agentcity was closed during analysis. Try again.' \
                 WHERE status IN ('PENDING', 'PROCESSING')",
                [],
            )
            .map_err(|e| e.to_string())?;
        tx.execute(
            "UPDATE security_scans SET status = 'FAILED', error = 'Interrupted: Agentcity was closed during the scan.' \
             WHERE status IN ('PENDING', 'RUNNING')",
            [],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(projects)
    }

    fn db_path() -> Result<PathBuf, String> {
        let data_dir =
            dirs::data_dir().ok_or_else(|| "Could not find data directory".to_string())?;
        let dir = data_dir.join("codecity");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        Ok(dir.join("codecity.db"))
    }

    fn migrate(&self) -> SqlResult<()> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "DB lock poisoned".to_string())
            .map_err(rusqlite::Error::InvalidParameterName)?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS projects (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                repo_url TEXT NOT NULL,
                visibility TEXT NOT NULL DEFAULT 'PRIVATE',
                status TEXT NOT NULL DEFAULT 'PENDING',
                file_count INTEGER NOT NULL DEFAULT 0,
                line_count INTEGER NOT NULL DEFAULT 0,
                progress REAL NOT NULL DEFAULT 0,
                progress_stage TEXT NOT NULL DEFAULT 'queued',
                progress_message TEXT NOT NULL DEFAULT 'Queued',
                files_discovered INTEGER NOT NULL DEFAULT 0,
                files_parsed INTEGER NOT NULL DEFAULT 0,
                user_id TEXT NOT NULL DEFAULT 'local',
                error TEXT,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            );

            CREATE TABLE IF NOT EXISTS snapshots (
                id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                name TEXT NOT NULL DEFAULT 'default',
                data_compressed BLOB,
                network_compressed BLOB,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            );

            -- A second copy of every analysis that nothing read.
            DROP TABLE IF EXISTS parsed_files;

            CREATE INDEX IF NOT EXISTS idx_projects_user_id ON projects(user_id);
            CREATE INDEX IF NOT EXISTS idx_snapshots_project_id ON snapshots(project_id);


            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            );

            CREATE TABLE IF NOT EXISTS security_scans (
                id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                status TEXT NOT NULL DEFAULT 'PENDING',
                ruleset TEXT NOT NULL DEFAULT 'auto',
                total_findings INTEGER NOT NULL DEFAULT 0,
                error TEXT,
                started_at TEXT NOT NULL DEFAULT (datetime('now')),
                finished_at TEXT
            );

            CREATE TABLE IF NOT EXISTS security_findings (
                id TEXT PRIMARY KEY,
                scan_id TEXT NOT NULL REFERENCES security_scans(id) ON DELETE CASCADE,
                project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                severity TEXT NOT NULL,
                rule_id TEXT NOT NULL,
                file_path TEXT NOT NULL,
                start_line INTEGER NOT NULL,
                end_line INTEGER NOT NULL,
                message TEXT NOT NULL,
                snippet TEXT
            );

            CREATE INDEX IF NOT EXISTS idx_security_scans_project_id
                ON security_scans(project_id);
            CREATE INDEX IF NOT EXISTS idx_security_findings_scan_id
                ON security_findings(scan_id);
            CREATE INDEX IF NOT EXISTS idx_security_findings_project_severity
                ON security_findings(project_id, severity);

            CREATE TABLE IF NOT EXISTS openui_threads (
                id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                title TEXT NOT NULL,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            );

            CREATE TABLE IF NOT EXISTS openui_messages (
                id TEXT PRIMARY KEY,
                thread_id TEXT NOT NULL REFERENCES openui_threads(id) ON DELETE CASCADE,
                seq INTEGER NOT NULL,
                role TEXT NOT NULL,
                payload_json TEXT NOT NULL,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                UNIQUE(thread_id, seq)
            );

            CREATE INDEX IF NOT EXISTS idx_openui_threads_project
                ON openui_threads(project_id, updated_at DESC);
            CREATE INDEX IF NOT EXISTS idx_openui_messages_thread
                ON openui_messages(thread_id, seq ASC);

            CREATE TABLE IF NOT EXISTS agent_profiles (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                color TEXT NOT NULL,
                icon TEXT NOT NULL DEFAULT 'robot',
                builtin INTEGER NOT NULL DEFAULT 0,
                enabled INTEGER NOT NULL DEFAULT 1,
                source_kind TEXT NOT NULL,
                config_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            );

            CREATE TABLE IF NOT EXISTS agent_sessions (
                id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                agent_id TEXT NOT NULL,
                external_id TEXT NOT NULL,
                parent_session_id TEXT,
                source_path TEXT,
                started_at_ms INTEGER NOT NULL,
                last_event_at_ms INTEGER NOT NULL,
                status TEXT NOT NULL DEFAULT 'idle',
                UNIQUE(project_id, agent_id, external_id)
            );

            CREATE TABLE IF NOT EXISTS agent_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                session_id TEXT NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
                seq INTEGER NOT NULL,
                ts_ms INTEGER NOT NULL,
                kind TEXT NOT NULL,
                file_path TEXT,
                tool_name TEXT NOT NULL,
                summary TEXT,
                lines_added INTEGER,
                lines_removed INTEGER,
                UNIQUE(session_id, seq)
            );

            CREATE TABLE IF NOT EXISTS agent_cursors (
                project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                source_path TEXT NOT NULL,
                agent_id TEXT NOT NULL,
                byte_offset INTEGER NOT NULL DEFAULT 0,
                last_rowid INTEGER NOT NULL DEFAULT 0,
                file_size INTEGER NOT NULL DEFAULT 0,
                file_id TEXT,
                mtime_ms INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (project_id, source_path)
            );

            CREATE INDEX IF NOT EXISTS idx_agent_sessions_project
                ON agent_sessions(project_id, last_event_at_ms DESC);
            CREATE INDEX IF NOT EXISTS idx_agent_events_session_seq
                ON agent_events(session_id, seq ASC);
            CREATE INDEX IF NOT EXISTS idx_agent_events_session_ts
                ON agent_events(session_id, ts_ms ASC);
            ",
        )?;
        Self::add_column_if_missing(&conn, "projects", "progress", "REAL NOT NULL DEFAULT 0")?;
        Self::add_column_if_missing(&conn, "projects", "respect_gitignore", "INTEGER NOT NULL DEFAULT 1")?;
        Self::add_column_if_missing(
            &conn,
            "projects",
            "progress_stage",
            "TEXT NOT NULL DEFAULT 'queued'",
        )?;
        Self::add_column_if_missing(
            &conn,
            "projects",
            "progress_message",
            "TEXT NOT NULL DEFAULT 'Queued'",
        )?;
        Self::add_column_if_missing(
            &conn,
            "projects",
            "files_discovered",
            "INTEGER NOT NULL DEFAULT 0",
        )?;
        Self::add_column_if_missing(
            &conn,
            "projects",
            "files_parsed",
            "INTEGER NOT NULL DEFAULT 0",
        )?;
        Self::add_column_if_missing(&conn, "snapshots", "network_compressed", "BLOB")?;
        Self::add_column_if_missing(&conn, "agent_cursors", "turn", "TEXT")?;
        // Rows left behind by deletes made before foreign keys were enforced.
        conn.execute_batch(
            "DELETE FROM security_findings WHERE scan_id NOT IN (SELECT id FROM security_scans)
                OR project_id NOT IN (SELECT id FROM projects);
             DELETE FROM security_scans WHERE project_id NOT IN (SELECT id FROM projects);
             DELETE FROM snapshots WHERE project_id NOT IN (SELECT id FROM projects);",
        )?;
        // Older versions saved a city and its network as one, up to hundreds of megabytes that every
        // read went through. Opening such a city builds it again.
        if conn.execute("DELETE FROM snapshots WHERE network_compressed IS NULL", [])? > 0 {
            if let Err(error) = conn.execute_batch("VACUUM") {
                log::warn!("The space of older cities could not be freed: {error}");
            }
        }
        Ok(())
    }

    fn add_column_if_missing(
        conn: &Connection,
        table: &str,
        column: &str,
        definition: &str,
    ) -> SqlResult<()> {
        let mut stmt = conn.prepare(&format!("PRAGMA table_info({})", table))?;
        let exists = stmt
            .query_map([], |row| row.get::<_, String>(1))?
            .filter_map(Result::ok)
            .any(|name| name == column);

        if !exists {
            conn.execute(
                &format!("ALTER TABLE {} ADD COLUMN {} {}", table, column, definition),
                [],
            )?;
        }

        Ok(())
    }

    fn project_from_row(row: &Row<'_>) -> rusqlite::Result<ProjectRecord> {
        Ok(ProjectRecord {
            id: row.get(0)?,
            name: row.get(1)?,
            repo_url: row.get(2)?,
            visibility: row.get(3)?,
            status: row.get(4)?,
            file_count: row.get(5)?,
            line_count: row.get(6)?,
            progress: row.get(7)?,
            progress_stage: row.get(8)?,
            progress_message: row.get(9)?,
            files_discovered: row.get(10)?,
            files_parsed: row.get(11)?,
            user_id: row.get(12)?,
            error: row.get(13)?,
            created_at: row.get(14)?,
            updated_at: row.get(15)?,
            respect_gitignore: row.get(16)?,
        })
    }

    pub fn create_project(
        &self,
        name: &str,
        repo_url: &str,
        visibility: &str,
        status: &str,
        user_id: &str,
    ) -> Result<ProjectRecord, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let id = uuid::Uuid::new_v4().to_string();
        let now = chrono::Utc::now().to_rfc3339();

        conn.execute(
            "INSERT INTO projects (id, name, repo_url, visibility, status, user_id, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
            params![id, name, repo_url, visibility, status, user_id, now],
        ).map_err(|e| e.to_string())?;

        Ok(ProjectRecord {
            id,
            name: name.to_string(),
            repo_url: repo_url.to_string(),
            visibility: visibility.to_string(),
            status: status.to_string(),
            file_count: 0,
            line_count: 0,
            progress: 0.0,
            progress_stage: "queued".to_string(),
            progress_message: "Queued".to_string(),
            files_discovered: 0,
            files_parsed: 0,
            user_id: user_id.to_string(),
            error: None,
            created_at: now.clone(),
            updated_at: now,
            respect_gitignore: true,
        })
    }

    pub fn set_respect_gitignore(&self, project_id: &str, respect: bool) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE projects SET respect_gitignore = ?2 WHERE id = ?1",
            params![project_id, respect],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_project(&self, id: &str) -> Result<Option<ProjectRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn.prepare(
            "SELECT id, name, repo_url, visibility, status, file_count, line_count, progress, progress_stage, progress_message, files_discovered, files_parsed, user_id, error, created_at, updated_at, respect_gitignore
             FROM projects WHERE id = ?1"
        ).map_err(|e| e.to_string())?;

        let result = stmt.query_row(params![id], Self::project_from_row);

        match result {
            Ok(record) => Ok(Some(record)),
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }

    pub fn update_project_status(
        &self,
        id: &str,
        status: &str,
        file_count: i64,
        line_count: i64,
        error: Option<&str>,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = chrono::Utc::now().to_rfc3339();
        let changed = conn.execute(
            "UPDATE projects SET status = ?1, file_count = ?2, line_count = ?3, error = ?4, updated_at = ?5 WHERE id = ?6",
            params![status, file_count, line_count, error, now, id],
        ).map_err(|e| e.to_string())?;
        if changed == 0 {
            return Err(format!("Project not found while updating status: {}", id));
        }
        Ok(())
    }

    pub fn update_project_progress(
        &self,
        id: &str,
        progress: f64,
        stage: &str,
        message: &str,
        files_discovered: i64,
        files_parsed: i64,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = chrono::Utc::now().to_rfc3339();
        let changed = conn.execute(
            "UPDATE projects SET progress = ?1, progress_stage = ?2, progress_message = ?3, files_discovered = ?4, files_parsed = ?5, updated_at = ?6 WHERE id = ?7",
            params![progress, stage, message, files_discovered, files_parsed, now, id],
        ).map_err(|e| e.to_string())?;
        if changed == 0 {
            return Err(format!("Project not found while updating progress: {}", id));
        }
        Ok(())
    }

    /// Updates the stored `repo_url` (e.g. when a local folder moved on disk) and returns the updated row.
    pub fn update_project_repo_url(
        &self,
        id: &str,
        repo_url: &str,
    ) -> Result<ProjectRecord, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let changed = conn
            .execute(
                "UPDATE projects SET repo_url = ?1 WHERE id = ?2",
                params![repo_url, id],
            )
            .map_err(|e| e.to_string())?;
        if changed == 0 {
            return Err(format!("Project not found: {}", id));
        }
        let mut stmt = conn
            .prepare(
                "SELECT id, name, repo_url, visibility, status, file_count, line_count, progress, progress_stage, progress_message, files_discovered, files_parsed, user_id, error, created_at, updated_at, respect_gitignore
                 FROM projects WHERE id = ?1",
            )
            .map_err(|e| e.to_string())?;
        stmt.query_row(params![id], Self::project_from_row)
            .map_err(|e| e.to_string())
    }

    /// Removes the project and everything stored for it (snapshots, parsed files,
    /// security scans and findings, through `ON DELETE CASCADE`).
    pub fn delete_project(&self, id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM projects WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Delete a project in favour of its newer version, which keeps what cannot be
    /// made again: the chats and the agents' steps. Steps sent by a hook are in no log,
    /// and older ones are past what a first read of a log takes in. The places reached
    /// in the logs move too, or every step in them would be stored twice.
    pub fn replace_project(&self, old_id: &str, new_id: &str) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute(
            "UPDATE openui_threads SET project_id = ?2 WHERE project_id = ?1",
            params![old_id, new_id],
        )
        .map_err(|e| e.to_string())?;
        // A session's id starts with its project's, so it changes along with the steps
        // that point to it: check those links at the commit, not in between.
        tx.pragma_update(None, "defer_foreign_keys", true)
            .map_err(|e| e.to_string())?;
        // The new project can already have some of the same sessions and logs: it is shown
        // once finished, a moment before this runs, and a page can open it earlier. Both
        // are merged; nothing is skipped, so any clash fails the whole replacement.
        for sql in [
            // A step the new project has again, from reading the same log again, goes.
            "DELETE FROM agent_events AS n
              WHERE n.session_id IN (SELECT id FROM agent_sessions WHERE project_id = ?2)
                AND EXISTS (SELECT 1 FROM agent_events AS o
                     WHERE o.session_id = ?1 || substr(n.session_id, length(?2) + 1)
                       AND o.ts_ms = n.ts_ms AND o.kind = n.kind AND o.tool_name = n.tool_name
                       AND o.file_path IS n.file_path AND o.summary IS n.summary)",
            // The new project's steps come after the old one's. They move past them through
            // negative numbers, so no two steps of a session meet on the way.
            "UPDATE agent_events SET seq = -(seq + (SELECT COALESCE(MAX(o.seq), 0) FROM agent_events AS o
                     WHERE o.session_id = ?1 || substr(agent_events.session_id, length(?2) + 1)))
              WHERE session_id IN (SELECT id FROM agent_sessions WHERE project_id = ?2)",
            "UPDATE agent_events SET seq = -seq
              WHERE seq < 0 AND session_id IN (SELECT id FROM agent_sessions WHERE project_id = ?2)",
            "UPDATE agent_events SET session_id = ?2 || substr(session_id, length(?1) + 1)
              WHERE session_id IN (SELECT id FROM agent_sessions WHERE project_id = ?1)",
            // A session both have keeps the new row, spanning both.
            "UPDATE agent_sessions AS n SET
                started_at_ms = CASE WHEN n.started_at_ms > 0 AND o.started_at_ms > 0
                    THEN MIN(n.started_at_ms, o.started_at_ms)
                    ELSE MAX(n.started_at_ms, o.started_at_ms) END,
                last_event_at_ms = MAX(n.last_event_at_ms, o.last_event_at_ms),
                source_path = COALESCE(n.source_path, o.source_path),
                parent_session_id = COALESCE(n.parent_session_id, CASE
                    WHEN instr(o.parent_session_id, ?1 || ':') = 1
                    THEN ?2 || substr(o.parent_session_id, length(?1) + 1)
                    ELSE o.parent_session_id END)
              FROM agent_sessions AS o
             WHERE o.project_id = ?1 AND n.id = ?2 || substr(o.id, length(?1) + 1)",
            "DELETE FROM agent_sessions
              WHERE project_id = ?1
                AND ?2 || substr(id, length(?1) + 1) IN (SELECT id FROM agent_sessions WHERE project_id = ?2)",
            "UPDATE agent_sessions SET
                id = ?2 || substr(id, length(?1) + 1),
                project_id = ?2,
                parent_session_id = CASE WHEN instr(parent_session_id, ?1 || ':') = 1
                    THEN ?2 || substr(parent_session_id, length(?1) + 1)
                    ELSE parent_session_id END
              WHERE project_id = ?1",
            // A log both have read: the new project read it last, so its place is the later one.
            "DELETE FROM agent_cursors
              WHERE project_id = ?1
                AND source_path IN (SELECT source_path FROM agent_cursors WHERE project_id = ?2)",
            "UPDATE agent_cursors SET project_id = ?2 WHERE project_id = ?1",
        ] {
            tx.execute(sql, params![old_id, new_id])
                .map_err(|e| e.to_string())?;
        }
        tx.execute("DELETE FROM projects WHERE id = ?1", params![old_id])
            .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn get_projects_by_user(&self, user_id: &str) -> Result<Vec<ProjectRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn.prepare(
            "SELECT id, name, repo_url, visibility, status, file_count, line_count, progress, progress_stage, progress_message, files_discovered, files_parsed, user_id, error, created_at, updated_at, respect_gitignore
             FROM projects WHERE user_id = ?1 ORDER BY updated_at DESC"
        ).map_err(|e| e.to_string())?;

        let records = stmt
            .query_map(params![user_id], Self::project_from_row)
            .map_err(|e| e.to_string())?
            .filter_map(|r| r.ok())
            .collect();

        Ok(records)
    }

    pub fn get_all_public_projects(&self) -> Result<Vec<ProjectRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn.prepare(
            "SELECT id, name, repo_url, visibility, status, file_count, line_count, progress, progress_stage, progress_message, files_discovered, files_parsed, user_id, error, created_at, updated_at, respect_gitignore
             FROM projects WHERE status = 'COMPLETED' AND visibility = 'PUBLIC'
             ORDER BY updated_at DESC LIMIT 50"
        ).map_err(|e| e.to_string())?;

        let records = stmt
            .query_map([], Self::project_from_row)
            .map_err(|e| e.to_string())?
            .filter_map(|r| r.ok())
            .collect();

        Ok(records)
    }

    pub fn find_duplicate(
        &self,
        repo_url: &str,
        user_id: &str,
    ) -> Result<Option<ProjectRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn.prepare(
            "SELECT id, name, repo_url, visibility, status, file_count, line_count, progress, progress_stage, progress_message, files_discovered, files_parsed, user_id, error, created_at, updated_at, respect_gitignore
             FROM projects WHERE repo_url = ?1 AND user_id = ?2
             ORDER BY updated_at DESC LIMIT 1"
        ).map_err(|e| e.to_string())?;

        let result = stmt.query_row(params![repo_url, user_id], Self::project_from_row);

        match result {
            Ok(record) => Ok(Some(record)),
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }

    /// Stores the city and its network apart, each as the JSON the window asks for,
    /// so opening a project only has to unzip it.
    pub fn save_snapshot(&self, project_id: &str, mut snapshot: CitySnapshot) -> Result<(), String> {
        let mut network = std::mem::take(&mut snapshot.network);
        network.keep_for_view();
        for file in &mut snapshot.files {
            file.calls = Vec::new();
        }
        // Compress before taking the lock: it can take a while on big repos.
        let (city, network) = rayon::join(|| gzip_json(&snapshot), || gzip_json(&network));
        let (city, network) = (city?, network?);

        let id = uuid::Uuid::new_v4().to_string();
        let now = chrono::Utc::now().to_rfc3339();
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        // One transaction, so a failed insert keeps the old snapshot.
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM snapshots WHERE project_id = ?1", params![project_id])
            .map_err(|e| e.to_string())?;
        tx.execute(
            "INSERT INTO snapshots (id, project_id, name, data_compressed, network_compressed, created_at)
             VALUES (?1, ?2, 'default', ?3, ?4, ?5)",
            params![id, project_id, city, network, now],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())
    }

    fn load_snapshot(&self, project_id: &str) -> Result<Option<StoredSnapshot>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT data_compressed, network_compressed FROM snapshots
             WHERE project_id = ?1 ORDER BY created_at DESC LIMIT 1",
            params![project_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn get_snapshot(&self, project_id: &str) -> Result<Option<CitySnapshot>, String> {
        let Some((city, network)) = self.load_snapshot(project_id)? else {
            return Ok(None);
        };
        let mut snapshot: CitySnapshot = parse_json(&gunzip(&city)?)?;
        snapshot.network = parse_json(&gunzip(&network)?)?;
        Ok(Some(snapshot))
    }

    /// The files of a city, without the network that `get_snapshot` also reads.
    pub fn get_snapshot_files(&self, project_id: &str) -> Result<Option<Vec<FileData>>, String> {
        #[derive(Deserialize)]
        struct City {
            files: Vec<FileData>,
        }
        let Some((city, _)) = self.load_snapshot(project_id)? else {
            return Ok(None);
        };
        parse_json::<City>(&gunzip(&city)?).map(|city| Some(city.files))
    }

    /// The city as JSON text, without its network, ready to hand to the window.
    pub fn get_snapshot_slim_json(&self, project_id: &str) -> Result<Option<String>, String> {
        let Some((city, _)) = self.load_snapshot(project_id)? else {
            return Ok(None);
        };
        String::from_utf8(gunzip(&city)?).map(Some).map_err(|e| e.to_string())
    }

    /// The network view's data as JSON text.
    pub fn get_snapshot_network_json(&self, project_id: &str) -> Result<Option<String>, String> {
        let Some((_, network)) = self.load_snapshot(project_id)? else {
            return Ok(None);
        };
        String::from_utf8(gunzip(&network)?).map(Some).map_err(|e| e.to_string())
    }

    pub fn get_snapshot_thumbnail(
        &self,
        project_id: &str,
        max_buildings: usize,
    ) -> Result<Option<ThumbnailData>, String> {
        let Some((city, _)) = self.load_snapshot(project_id)? else {
            return Ok(None);
        };
        let ThumbnailSource { districts, files } = parse_json(&gunzip(&city)?)?;
        let shown = files.len().min(max_buildings);
        // Evenly spread over the whole city.
        let files = (0..shown).map(|i| thumbnail_file(&files[i * files.len() / shown])).collect();
        Ok(Some(ThumbnailData { districts: districts.into_iter().map(map_district).collect(), files }))
    }

    /// The GitHub token lives in the OS keychain, never in the database file or the
    /// frontend. A token left in `settings` by an older version is moved on first read.
    pub fn github_token(&self) -> Option<String> {
        if let Some(token) = github_keychain_entry().and_then(|entry| entry.get_password().ok()) {
            return Some(token);
        }
        let legacy = self.get_setting(LEGACY_TOKEN_KEY).ok().flatten()?;
        if self.set_github_token(&legacy).is_ok() {
            let _ = self.delete_setting(LEGACY_TOKEN_KEY);
        }
        Some(legacy)
    }

    pub fn set_github_token(&self, token: &str) -> Result<(), String> {
        github_keychain_entry()
            .ok_or_else(|| "Keychain is unavailable".to_string())?
            .set_password(token)
            .map_err(|e| format!("Could not save the GitHub token to the keychain: {e}"))
    }

    pub fn clear_github_token(&self) -> Result<(), String> {
        if let Some(entry) = github_keychain_entry() {
            match entry.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => {}
                Err(e) => return Err(format!("Could not remove the GitHub token: {e}")),
            }
        }
        self.delete_setting(LEGACY_TOKEN_KEY)
    }

    /// Thesys OpenUI Gateway API key: stored in the OS keychain, or read from
    /// the `THESYS_API_KEY` environment variable. Never returned to the WebView.
    pub fn thesys_api_key(&self) -> Option<String> {
        if let Some(key) = thesys_keychain_entry()
            .and_then(|entry| entry.get_password().ok())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
        {
            return Some(key);
        }
        std::env::var("THESYS_API_KEY")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    }

    pub fn thesys_key_source(&self) -> &'static str {
        if thesys_keychain_entry()
            .and_then(|entry| entry.get_password().ok())
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false)
        {
            return "keychain";
        }
        if std::env::var("THESYS_API_KEY")
            .ok()
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false)
        {
            return "env";
        }
        "none"
    }

    pub fn set_thesys_api_key(&self, key: &str) -> Result<(), String> {
        let trimmed = key.trim();
        if trimmed.is_empty() {
            return Err("API key cannot be empty".to_string());
        }
        thesys_keychain_entry()
            .ok_or_else(|| "Keychain is unavailable".to_string())?
            .set_password(trimmed)
            .map_err(|e| format!("Could not save the OpenUI Gateway key to the keychain: {e}"))
    }

    pub fn clear_thesys_api_key(&self) -> Result<(), String> {
        if let Some(entry) = thesys_keychain_entry() {
            match entry.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => {}
                Err(e) => return Err(format!("Could not remove the OpenUI Gateway key: {e}")),
            }
        }
        Ok(())
    }

    /// Direct provider API key (Gemini / DashScope Qwen / custom OpenAI-compatible).
    /// Scoped strictly to the saved base URL's host or official provider host so
    /// keys are never exfiltrated to arbitrary URLs. Never returned to WebView.
    pub fn direct_api_key(&self, base_url: &str) -> Option<String> {
        let target_host = reqwest::Url::parse(base_url)
            .ok()
            .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))?;

        // Only return the saved keychain key if the requested host matches the saved base URL's host.
        let saved_host = self
            .get_setting("openui_base_url")
            .ok()
            .flatten()
            .and_then(|u| reqwest::Url::parse(&u).ok())
            .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()));
        if saved_host.as_deref() == Some(target_host.as_str()) {
            if let Some(key) = direct_keychain_entry()
                .and_then(|entry| entry.get_password().ok())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
            {
                return Some(key);
            }
        }

        // Only read environment keys for their exact official provider hosts.
        let env_candidates: &[&str] = if target_host == "generativelanguage.googleapis.com" {
            &["GEMINI_API_KEY", "GOOGLE_API_KEY"]
        } else if target_host == "dashscope-intl.aliyuncs.com"
            || target_host == "dashscope.aliyuncs.com"
        {
            &["DASHSCOPE_API_KEY", "QWEN_API_KEY"]
        } else {
            &[]
        };
        for var in env_candidates {
            if let Ok(val) = std::env::var(var) {
                let trimmed = val.trim();
                if !trimmed.is_empty() {
                    return Some(trimmed.to_string());
                }
            }
        }
        None
    }

    pub fn set_direct_api_key(&self, key: &str) -> Result<(), String> {
        let trimmed = key.trim();
        if trimmed.is_empty() {
            return self.clear_direct_api_key();
        }
        direct_keychain_entry()
            .ok_or_else(|| "Keychain is unavailable".to_string())?
            .set_password(trimmed)
            .map_err(|e| format!("Could not save API key to the keychain: {e}"))
    }

    /// The key of one provider behind the router. Never returned to WebView.
    pub fn router_api_key(&self, router: &str) -> Option<String> {
        let key = router_keychain_entry(router).ok()?.get_password().ok()?;
        Some(key.trim().to_string()).filter(|key| !key.is_empty())
    }

    pub fn set_router_api_key(&self, router: &str, key: &str) -> Result<(), String> {
        router_keychain_entry(router)?
            .set_password(key.trim())
            .map_err(|e| format!("Could not save API key to the keychain: {e}"))
    }

    pub fn clear_router_api_key(&self, router: &str) -> Result<(), String> {
        match router_keychain_entry(router)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(format!("Could not remove the API key: {e}")),
        }
    }

    pub fn clear_direct_api_key(&self) -> Result<(), String> {
        if let Some(entry) = direct_keychain_entry() {
            match entry.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => {}
                Err(e) => return Err(format!("Could not remove the API key: {e}")),
            }
        }
        Ok(())
    }

    pub fn list_openui_threads(&self, project_id: &str) -> Result<Vec<OpenUiThreadRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, project_id, title, created_at, updated_at
                 FROM openui_threads
                 WHERE project_id = ?1
                 ORDER BY updated_at DESC, created_at DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![project_id], |r| {
                Ok(OpenUiThreadRecord {
                    id: r.get(0)?,
                    project_id: r.get(1)?,
                    title: r.get(2)?,
                    created_at: r.get(3)?,
                    updated_at: r.get(4)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn create_openui_thread(
        &self,
        project_id: &str,
        title: &str,
    ) -> Result<OpenUiThreadRecord, String> {
        let id = uuid::Uuid::new_v4().to_string();
        let now = chrono::Utc::now().to_rfc3339();
        let clean_title = title.trim();
        let title_str = if clean_title.is_empty() {
            "New thread"
        } else {
            clean_title
        };
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO openui_threads (id, project_id, title, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?4)",
            params![id, project_id, title_str, now],
        )
        .map_err(|e| e.to_string())?;
        Ok(OpenUiThreadRecord {
            id,
            project_id: project_id.to_string(),
            title: title_str.to_string(),
            created_at: now.clone(),
            updated_at: now,
        })
    }

    pub fn update_openui_thread(
        &self,
        id: &str,
        title: &str,
    ) -> Result<OpenUiThreadRecord, String> {
        let now = chrono::Utc::now().to_rfc3339();
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE openui_threads SET title = ?2, updated_at = ?3 WHERE id = ?1",
            params![id, title.trim(), now],
        )
        .map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT id, project_id, title, created_at, updated_at FROM openui_threads WHERE id = ?1",
            params![id],
            |r| {
                Ok(OpenUiThreadRecord {
                    id: r.get(0)?,
                    project_id: r.get(1)?,
                    title: r.get(2)?,
                    created_at: r.get(3)?,
                    updated_at: r.get(4)?,
                })
            },
        )
        .map_err(|e| e.to_string())
    }

    pub fn delete_openui_thread(&self, id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM openui_threads WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_openui_messages(&self, thread_id: &str) -> Result<Vec<serde_json::Value>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT payload_json FROM openui_messages
                 WHERE thread_id = ?1
                 ORDER BY seq ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![thread_id], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            let raw = row.map_err(|e| e.to_string())?;
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                out.push(val);
            }
        }
        Ok(out)
    }

    pub fn append_openui_messages(
        &self,
        thread_id: &str,
        messages: &[serde_json::Value],
    ) -> Result<(), String> {
        if messages.is_empty() {
            return Ok(());
        }
        let now = chrono::Utc::now().to_rfc3339();
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        let next_seq: i64 = tx
            .query_row(
                "SELECT COALESCE(MAX(seq), 0) + 1 FROM openui_messages WHERE thread_id = ?1",
                params![thread_id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        for (idx, msg) in messages.iter().enumerate() {
            let id = uuid::Uuid::new_v4().to_string();
            let role = msg
                .get("role")
                .and_then(|v| v.as_str())
                .unwrap_or("assistant");
            let payload = serde_json::to_string(msg).map_err(|e| e.to_string())?;
            tx.execute(
                "INSERT INTO openui_messages (id, thread_id, seq, role, payload_json, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![id, thread_id, next_seq + idx as i64, role, payload, now],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.execute(
            "UPDATE openui_threads SET updated_at = ?2 WHERE id = ?1",
            params![thread_id, now],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_setting(&self, key: &str) -> Result<Option<String>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT value FROM settings WHERE key = ?1")
            .map_err(|e| e.to_string())?;
        let result = stmt.query_row(params![key], |row| row.get(0));
        match result {
            Ok(val) => Ok(Some(val)),
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }

    pub fn set_setting(&self, key: &str, value: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, datetime('now'))
             ON CONFLICT(key) DO UPDATE SET value = ?2, updated_at = datetime('now')",
            params![key, value],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_setting(&self, key: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM settings WHERE key = ?1", params![key])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn set_project_git_fingerprint(
        &self,
        project_id: &str,
        fp: &crate::analysis::pipeline::git_fingerprint::GitFingerprint,
    ) -> Result<(), String> {
        let json = serde_json::to_string(fp).map_err(|e| e.to_string())?;
        self.set_setting(&format!("project_git_fp:{project_id}"), &json)
    }

    pub fn get_project_git_fingerprint(
        &self,
        project_id: &str,
    ) -> Result<Option<crate::analysis::pipeline::git_fingerprint::GitFingerprint>, String> {
        let raw = self.get_setting(&format!("project_git_fp:{project_id}"))?;
        Ok(raw.and_then(|s| serde_json::from_str(&s).ok()))
    }

    // ---- security scans ----

    pub fn insert_security_scan(
        &self,
        id: &str,
        project_id: &str,
        ruleset: &str,
    ) -> Result<String, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO security_scans (id, project_id, ruleset, status)
             VALUES (?1, ?2, ?3, 'PENDING')",
            params![id, project_id, ruleset],
        )
        .map_err(|e| e.to_string())?;
        Ok(id.to_string())
    }

    pub fn update_security_scan_status(
        &self,
        scan_id: &str,
        status: &str,
        total_findings: Option<i64>,
        error: Option<&str>,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let finished = matches!(status, "COMPLETED" | "FAILED" | "CANCELLED");
        conn.execute(
            "UPDATE security_scans
                SET status = ?1,
                    total_findings = COALESCE(?2, total_findings),
                    error = COALESCE(?3, error),
                    finished_at = CASE WHEN ?4 THEN datetime('now') ELSE finished_at END
              WHERE id = ?5",
            params![status, total_findings, error, finished as i64, scan_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_latest_security_scan(
        &self,
        project_id: &str,
    ) -> Result<Option<SecurityScanRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, project_id, status, ruleset, total_findings, error, started_at, finished_at
                   FROM security_scans
                  WHERE project_id = ?1
                  ORDER BY started_at DESC
                  LIMIT 1",
            )
            .map_err(|e| e.to_string())?;
        stmt.query_row(params![project_id], row_to_scan)
            .optional()
            .map_err(|e| e.to_string())
    }

    pub fn get_security_scan_by_id(
        &self,
        scan_id: &str,
    ) -> Result<Option<SecurityScanRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, project_id, status, ruleset, total_findings, error, started_at, finished_at
                   FROM security_scans
                  WHERE id = ?1",
            )
            .map_err(|e| e.to_string())?;
        stmt.query_row(params![scan_id], row_to_scan)
            .optional()
            .map_err(|e| e.to_string())
    }

    pub fn bulk_insert_security_findings(&self, findings: &[NewFinding]) -> Result<(), String> {
        if findings.is_empty() {
            return Ok(());
        }
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        {
            let mut stmt = tx
                .prepare(
                    "INSERT INTO security_findings
                       (id, scan_id, project_id, severity, rule_id, file_path,
                        start_line, end_line, message, snippet)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                )
                .map_err(|e| e.to_string())?;
            for f in findings {
                stmt.execute(params![
                    f.id,
                    f.scan_id,
                    f.project_id,
                    f.severity,
                    f.rule_id,
                    f.file_path,
                    f.start_line,
                    f.end_line,
                    f.message,
                    f.snippet,
                ])
                .map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_security_findings_for_scan(
        &self,
        scan_id: &str,
    ) -> Result<Vec<FindingRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, scan_id, project_id, severity, rule_id, file_path,
                        start_line, end_line, message, snippet
                   FROM security_findings
                  WHERE scan_id = ?1
                  ORDER BY CASE severity
                             WHEN 'ERROR' THEN 0
                             WHEN 'WARNING' THEN 1
                             WHEN 'INFO' THEN 2
                             ELSE 3
                           END,
                           file_path,
                           start_line",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![scan_id], |r| {
                Ok(FindingRecord {
                    id: r.get(0)?,
                    scan_id: r.get(1)?,
                    project_id: r.get(2)?,
                    severity: r.get(3)?,
                    rule_id: r.get(4)?,
                    file_path: r.get(5)?,
                    start_line: r.get(6)?,
                    end_line: r.get(7)?,
                    message: r.get(8)?,
                    snippet: r.get(9)?,
                })
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(rows)
    }


    // ---- agent profiles & ingest settings (Phase B) ----

    pub fn list_agent_profiles(&self) -> Result<Vec<AgentProfileRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, name, color, icon, builtin, enabled, source_kind, config_json
                   FROM agent_profiles
                  ORDER BY builtin DESC, name ASC, id ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(AgentProfileRecord {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    color: r.get(2)?,
                    icon: r.get(3)?,
                    builtin: r.get::<_, i64>(4)? != 0,
                    enabled: r.get::<_, i64>(5)? != 0,
                    source_kind: r.get(6)?,
                    config_json: r.get(7)?,
                })
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(rows)
    }

    pub fn upsert_agent_profile(&self, profile: &AgentProfileRecord) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO agent_profiles
                (id, name, color, icon, builtin, enabled, source_kind, config_json, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, datetime('now'), datetime('now'))
             ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                color = excluded.color,
                icon = excluded.icon,
                builtin = excluded.builtin,
                enabled = excluded.enabled,
                source_kind = excluded.source_kind,
                config_json = excluded.config_json,
                updated_at = datetime('now')",
            params![
                profile.id,
                profile.name,
                profile.color,
                profile.icon,
                if profile.builtin { 1i64 } else { 0i64 },
                if profile.enabled { 1i64 } else { 0i64 },
                profile.source_kind,
                profile.config_json,
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_agent_profile(&self, id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let builtin_flag: Option<i64> = conn
            .query_row(
                "SELECT builtin FROM agent_profiles WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if builtin_flag == Some(1) {
            return Err(format!(
                "Cannot delete built-in agent profile '{id}'; disable it instead"
            ));
        }
        conn.execute("DELETE FROM agent_profiles WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_or_create_ingest_token(&self) -> Result<String, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let existing: Option<String> = conn
            .query_row(
                "SELECT value FROM settings WHERE key = ?1",
                params![INGEST_TOKEN_KEY],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if let Some(tok) = existing.filter(|s| !s.trim().is_empty()) {
            return Ok(tok);
        }
        let token = format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        conn.execute(
            "INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, datetime('now'))
             ON CONFLICT(key) DO UPDATE SET value = ?2, updated_at = datetime('now')",
            params![INGEST_TOKEN_KEY, token],
        )
        .map_err(|e| e.to_string())?;
        Ok(token)
    }

    pub fn get_ingest_config(&self) -> Result<IngestConfig, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let enabled_str: Option<String> = conn
            .query_row(
                "SELECT value FROM settings WHERE key = ?1",
                params![INGEST_ENABLED_KEY],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let port_str: Option<String> = conn
            .query_row(
                "SELECT value FROM settings WHERE key = ?1",
                params![INGEST_PORT_KEY],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        let enabled = enabled_str
            .as_deref()
            .map(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes"))
            .unwrap_or(true);
        let port = port_str
            .as_deref()
            .and_then(|v| v.trim().parse::<u16>().ok())
            .filter(|&p| p >= 1024)
            .unwrap_or(DEFAULT_INGEST_PORT);

        Ok(IngestConfig { enabled, port })
    }

    pub fn set_ingest_config(&self, enabled: bool, port: u16) -> Result<IngestConfig, String> {
        let effective_port = if port == 0 {
            DEFAULT_INGEST_PORT
        } else {
            port
        };
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        tx.execute(
            "INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, datetime('now'))
             ON CONFLICT(key) DO UPDATE SET value = ?2, updated_at = datetime('now')",
            params![INGEST_ENABLED_KEY, if enabled { "true" } else { "false" }],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, datetime('now'))
             ON CONFLICT(key) DO UPDATE SET value = ?2, updated_at = datetime('now')",
            params![INGEST_PORT_KEY, effective_port.to_string()],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(IngestConfig {
            enabled,
            port: effective_port,
        })
    }

    /// Runs SQL straight on the database, for tests that need a state no other call makes.
    #[cfg(test)]
    pub(crate) fn execute_batch_for_test(&self, sql: &str) {
        self.conn.lock().unwrap().execute_batch(sql).unwrap();
    }

    // ---- agent trails & cursors (Phase A) ----

    /// The project shown for a folder: its last finished one. A refresh that runs or has
    /// failed is a newer row of the same folder, and is not that yet.
    pub fn project_id_for_repo_url(&self, repo_url: &str) -> Result<Option<String>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT id FROM projects WHERE repo_url = ?1
              ORDER BY status = 'COMPLETED' DESC, updated_at DESC LIMIT 1",
            params![repo_url],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    /// Returns `(project_id, canonical_root)` for all analysed local projects, each folder
    /// once, with the project `project_id_for_repo_url` gives for it.
    /// Disk canonicalization runs off-lock so the SQLite mutex is never held during filesystem I/O.
    pub fn local_project_roots(&self) -> Result<Vec<(String, PathBuf)>, String> {
        let raw_rows: Vec<(String, String)> = {
            let conn = self.conn.lock().map_err(|e| e.to_string())?;
            let mut stmt = conn
                .prepare("SELECT id, repo_url FROM projects ORDER BY status = 'COMPLETED' DESC, updated_at DESC")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
                .map_err(|e| e.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?;
            rows
        };

        let mut roots: Vec<(String, PathBuf)> = Vec::new();
        for (id, repo_url) in raw_rows {
            let expanded = PathBuf::from(crate::expand_local_path(&repo_url));
            if !expanded.is_dir() {
                continue;
            }
            if let Ok(canonical) = dunce::canonicalize(&expanded) {
                let root = strip_verbatim_prefix_local(&canonical);
                if roots.iter().all(|(_, known)| *known != root) {
                    roots.push((id, root));
                }
            }
        }
        Ok(roots)
    }

    fn upsert_agent_session_tx(
        tx: &rusqlite::Transaction<'_>,
        session: &AgentSessionRecord,
    ) -> Result<(), String> {
        tx.execute(
            "INSERT INTO agent_sessions
                (id, project_id, agent_id, external_id, parent_session_id, source_path,
                 started_at_ms, last_event_at_ms, status)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
             ON CONFLICT(id) DO UPDATE SET
                parent_session_id = COALESCE(excluded.parent_session_id, agent_sessions.parent_session_id),
                source_path = COALESCE(excluded.source_path, agent_sessions.source_path),
                started_at_ms = CASE
                    WHEN agent_sessions.started_at_ms > 0 AND excluded.started_at_ms > 0
                        THEN MIN(agent_sessions.started_at_ms, excluded.started_at_ms)
                    WHEN excluded.started_at_ms > 0
                        THEN excluded.started_at_ms
                    ELSE agent_sessions.started_at_ms
                END,
                last_event_at_ms = MAX(agent_sessions.last_event_at_ms, excluded.last_event_at_ms),
                status = excluded.status",
            params![
                session.id,
                session.project_id,
                session.agent_id,
                session.external_id,
                session.parent_session_id,
                session.source_path,
                session.started_at_ms,
                session.last_event_at_ms,
                session.status,
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    fn insert_agent_events_tx(
        tx: &rusqlite::Transaction<'_>,
        session_id: &str,
        events: &[NewAgentEvent],
    ) -> Result<Vec<i64>, String> {
        if events.is_empty() {
            return Ok(Vec::new());
        }
        let next_seq: i64 = tx
            .query_row(
                "SELECT COALESCE(MAX(seq), 0) + 1 FROM agent_events WHERE session_id = ?1",
                params![session_id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;

        let mut assigned = Vec::with_capacity(events.len());
        let mut max_ts: i64 = 0;
        {
            let mut stmt = tx
                .prepare(
                    "INSERT INTO agent_events
                        (session_id, seq, ts_ms, kind, file_path, tool_name, summary, lines_added, lines_removed)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                )
                .map_err(|e| e.to_string())?;
            for (idx, ev) in events.iter().enumerate() {
                let seq = next_seq + idx as i64;
                stmt.execute(params![
                    session_id,
                    seq,
                    ev.ts_ms,
                    ev.kind,
                    ev.file_path,
                    ev.tool_name,
                    ev.summary,
                    ev.lines_added,
                    ev.lines_removed,
                ])
                .map_err(|e| e.to_string())?;
                assigned.push(seq);
                if ev.ts_ms > max_ts {
                    max_ts = ev.ts_ms;
                }
            }
        }
        if max_ts > 0 {
            tx.execute(
                "UPDATE agent_sessions SET last_event_at_ms = MAX(last_event_at_ms, ?2) WHERE id = ?1",
                params![session_id, max_ts],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(assigned)
    }

    fn save_agent_cursor_tx(
        tx: &rusqlite::Transaction<'_>,
        cursor: &AgentCursorRecord,
    ) -> Result<(), String> {
        tx.execute(
            "INSERT INTO agent_cursors
                (project_id, source_path, agent_id, byte_offset, last_rowid, file_size, file_id, mtime_ms, turn)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
             ON CONFLICT(project_id, source_path) DO UPDATE SET
                agent_id = excluded.agent_id,
                byte_offset = excluded.byte_offset,
                last_rowid = excluded.last_rowid,
                file_size = excluded.file_size,
                file_id = excluded.file_id,
                mtime_ms = excluded.mtime_ms,
                turn = excluded.turn",
            params![
                cursor.project_id,
                cursor.source_path,
                cursor.agent_id,
                cursor.byte_offset as i64,
                cursor.last_rowid,
                cursor.file_size as i64,
                cursor.file_id,
                cursor.mtime_ms,
                cursor.turn,
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn upsert_agent_session(&self, session: &AgentSessionRecord) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        Self::upsert_agent_session_tx(&tx, session)?;
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn insert_agent_events(
        &self,
        session_id: &str,
        events: &[NewAgentEvent],
    ) -> Result<Vec<i64>, String> {
        if events.is_empty() {
            return Ok(Vec::new());
        }
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        let assigned = Self::insert_agent_events_tx(&tx, session_id, events)?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(assigned)
    }

    pub fn reset_agent_session(&self, session_id: &str) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM agent_sessions WHERE id = ?1", params![session_id])
            .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn load_agent_cursor(
        &self,
        project_id: &str,
        source_path: &str,
    ) -> Result<Option<AgentCursorRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT project_id, source_path, agent_id, byte_offset, last_rowid, file_size, file_id, mtime_ms, turn
               FROM agent_cursors
              WHERE project_id = ?1 AND source_path = ?2",
            params![project_id, source_path],
            |r| {
                Ok(AgentCursorRecord {
                    project_id: r.get(0)?,
                    source_path: r.get(1)?,
                    agent_id: r.get(2)?,
                    byte_offset: r.get::<_, i64>(3)?.max(0) as u64,
                    last_rowid: r.get(4)?,
                    file_size: r.get::<_, i64>(5)?.max(0) as u64,
                    file_id: r.get(6)?,
                    mtime_ms: r.get(7)?,
                    turn: r.get(8)?,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn load_agent_cursors_for_project(
        &self,
        project_id: &str,
    ) -> Result<HashMap<String, AgentCursorRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT project_id, source_path, agent_id, byte_offset, last_rowid, file_size, file_id, mtime_ms, turn
                   FROM agent_cursors
                  WHERE project_id = ?1",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![project_id], |r| {
                Ok(AgentCursorRecord {
                    project_id: r.get(0)?,
                    source_path: r.get(1)?,
                    agent_id: r.get(2)?,
                    byte_offset: r.get::<_, i64>(3)?.max(0) as u64,
                    last_rowid: r.get(4)?,
                    file_size: r.get::<_, i64>(5)?.max(0) as u64,
                    file_id: r.get(6)?,
                    mtime_ms: r.get(7)?,
                    turn: r.get(8)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut map = HashMap::new();
        for row in rows {
            let cursor = row.map_err(|e| e.to_string())?;
            map.insert(cursor.source_path.clone(), cursor);
        }
        Ok(map)
    }

    pub fn save_agent_cursor(&self, cursor: &AgentCursorRecord) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        Self::save_agent_cursor_tx(&tx, cursor)?;
        tx.commit().map_err(|e| e.to_string())
    }

    /// Commits all resets, session upserts, new events, and cursor updates from one
    /// poll in a single short `BEGIN IMMEDIATE` transaction.
    pub fn commit_agent_poll_batch(&self, writes: &[AgentPollWrite]) -> Result<(), String> {
        if writes.is_empty() {
            return Ok(());
        }
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        for write in writes {
            for session_id in &write.reset_session_ids {
                tx.execute(
                    "DELETE FROM agent_sessions WHERE id = ?1",
                    params![session_id],
                )
                .map_err(|e| e.to_string())?;
            }
            for session in &write.sessions {
                Self::upsert_agent_session_tx(&tx, session)?;
            }
            for (session_id, events) in &write.new_events {
                Self::insert_agent_events_tx(&tx, session_id, events)?;
            }
            if let Some(ref cursor) = write.cursor {
                Self::save_agent_cursor_tx(&tx, cursor)?;
            }
        }
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn agent_sessions_for_project(
        &self,
        project_id: &str,
        min_last_event_at_ms: Option<i64>,
        limit: Option<usize>,
    ) -> Result<Vec<AgentSessionWithEvents>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let max_rows = limit.unwrap_or(200).clamp(1, 500) as i64;
        let sessions: Vec<AgentSessionRecord> = if let Some(min_ts) = min_last_event_at_ms {
            let mut stmt = conn
                .prepare(
                    "SELECT id, project_id, agent_id, external_id, parent_session_id,
                            source_path, started_at_ms, last_event_at_ms, status
                       FROM agent_sessions
                      WHERE project_id = ?1 AND last_event_at_ms >= ?2
                      ORDER BY last_event_at_ms DESC
                      LIMIT ?3",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![project_id, min_ts, max_rows], |r| {
                    Ok(AgentSessionRecord {
                        id: r.get(0)?,
                        project_id: r.get(1)?,
                        agent_id: r.get(2)?,
                        external_id: r.get(3)?,
                        parent_session_id: r.get(4)?,
                        source_path: r.get(5)?,
                        started_at_ms: r.get(6)?,
                        last_event_at_ms: r.get(7)?,
                        status: r.get(8)?,
                    })
                })
                .map_err(|e| e.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?;
            rows
        } else {
            let mut stmt = conn
                .prepare(
                    "SELECT id, project_id, agent_id, external_id, parent_session_id,
                            source_path, started_at_ms, last_event_at_ms, status
                       FROM agent_sessions
                      WHERE project_id = ?1
                      ORDER BY last_event_at_ms DESC
                      LIMIT ?2",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![project_id, max_rows], |r| {
                    Ok(AgentSessionRecord {
                        id: r.get(0)?,
                        project_id: r.get(1)?,
                        agent_id: r.get(2)?,
                        external_id: r.get(3)?,
                        parent_session_id: r.get(4)?,
                        source_path: r.get(5)?,
                        started_at_ms: r.get(6)?,
                        last_event_at_ms: r.get(7)?,
                        status: r.get(8)?,
                    })
                })
                .map_err(|e| e.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?;
            rows
        };

        let mut event_stmt = conn
            .prepare(
                "SELECT seq, ts_ms, kind, file_path, tool_name, summary, lines_added, lines_removed
                   FROM agent_events
                  WHERE session_id = ?1
                  ORDER BY seq ASC",
            )
            .map_err(|e| e.to_string())?;

        let mut turn_stmt = conn
            .prepare("SELECT turn FROM agent_cursors WHERE project_id = ?1 AND source_path = ?2")
            .map_err(|e| e.to_string())?;

        let mut out = Vec::with_capacity(sessions.len());
        for session in sessions {
            let turn = turn_stmt
                .query_row(params![session.project_id, session.source_path], |r| r.get(0))
                .optional()
                .map_err(|e| e.to_string())?
                .flatten();
            let events = event_stmt
                .query_map(params![&session.id], |r| {
                    Ok(AgentEventRecord {
                        seq: r.get(0)?,
                        ts_ms: r.get(1)?,
                        kind: r.get(2)?,
                        file_path: r.get(3)?,
                        tool_name: r.get(4)?,
                        summary: r.get(5)?,
                        lines_added: r.get(6)?,
                        lines_removed: r.get(7)?,
                    })
                })
                .map_err(|e| e.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?;
            out.push(AgentSessionWithEvents { session, turn, events });
        }
        Ok(out)
    }

    /// Startup retention pass: deletes sessions whose `last_event_at_ms` is older than
    /// 30 days (cascading to `agent_events`) and removes cursors for missing files.
    pub fn prune_agent_history(&self) -> Result<(usize, usize), String> {
        self.prune_agent_history_at(chrono::Utc::now().timestamp_millis())
    }

    pub fn prune_agent_history_at(&self, now_ms: i64) -> Result<(usize, usize), String> {
        let cutoff_ms = now_ms.saturating_sub(AGENT_RETENTION_MS);

        // Read cursor paths under lock, then check disk existence off-lock.
        let source_paths: Vec<String> = {
            let conn = self.conn.lock().map_err(|e| e.to_string())?;
            let mut stmt = conn
                .prepare("SELECT DISTINCT source_path FROM agent_cursors")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?;
            rows
        };

        let missing_paths: Vec<String> = source_paths
            .into_iter()
            .filter(|p| !Path::new(p).exists())
            .collect();

        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        let deleted_sessions = tx
            .execute(
                "DELETE FROM agent_sessions WHERE last_event_at_ms < ?1",
                params![cutoff_ms],
            )
            .map_err(|e| e.to_string())?;
        let mut deleted_cursors = 0usize;
        for missing in &missing_paths {
            deleted_cursors += tx
                .execute(
                    "DELETE FROM agent_cursors WHERE source_path = ?1",
                    params![missing],
                )
                .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok((deleted_sessions, deleted_cursors))
    }

    #[cfg(test)]
    pub fn new_in_memory() -> Result<Self, String> {
        let conn = Connection::open_in_memory().map_err(|e| e.to_string())?;
        configure(&conn).map_err(|e| e.to_string())?;
        let db = Self {
            conn: Arc::new(Mutex::new(conn)),
        };
        db.migrate().map_err(|e| e.to_string())?;
        Ok(db)
    }

    #[cfg(test)]
    pub fn has_table(&self, name: &str) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name = ?1",
                params![name],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        Ok(count == 1)
    }
}

#[cfg(test)]
mod security_schema_tests {
    use super::*;

    #[test]
    fn migration_creates_security_scans_and_findings_tables() {
        let db = Database::new_in_memory().expect("in-memory db");
        assert!(
            db.has_table("security_scans").unwrap(),
            "security_scans table missing"
        );
        assert!(
            db.has_table("security_findings").unwrap(),
            "security_findings table missing"
        );
    }
}

#[cfg(test)]
mod security_db_tests {
    use super::*;

    fn empty_snapshot() -> CitySnapshot {
        codecity_core::layout::create_snapshot(vec![], vec![])
    }

    fn seed_project(db: &Database) -> ProjectRecord {
        db.create_project("p", "local:/tmp", "PRIVATE", "COMPLETED", "local")
            .unwrap()
    }

    #[test]
    fn insert_then_get_latest_scan_round_trips() {
        let db = Database::new_in_memory().unwrap();
        let proj = seed_project(&db);
        let scan_id = db
            .insert_security_scan("scan1", &proj.id, "auto")
            .expect("insert");
        assert_eq!(scan_id, "scan1");
        let scan = db.get_latest_security_scan(&proj.id).unwrap().unwrap();
        assert_eq!(scan.id, "scan1");
        assert_eq!(scan.status, "PENDING");
        assert_eq!(scan.ruleset, "auto");
    }

    #[test]
    fn update_status_moves_to_completed_and_sets_total() {
        let db = Database::new_in_memory().unwrap();
        let proj = seed_project(&db);
        db.insert_security_scan("scan1", &proj.id, "auto").unwrap();
        db.update_security_scan_status("scan1", "COMPLETED", Some(7), None)
            .unwrap();
        let scan = db.get_latest_security_scan(&proj.id).unwrap().unwrap();
        assert_eq!(scan.status, "COMPLETED");
        assert_eq!(scan.total_findings, 7);
        assert!(scan.finished_at.is_some());
    }

    #[test]
    fn bulk_insert_findings_and_query_by_scan() {
        let db = Database::new_in_memory().unwrap();
        let proj = seed_project(&db);
        db.insert_security_scan("scan1", &proj.id, "auto").unwrap();
        let findings = vec![
            NewFinding {
                id: "f1".into(),
                scan_id: "scan1".into(),
                project_id: proj.id.clone(),
                severity: "ERROR".into(),
                rule_id: "rule.a".into(),
                file_path: "src/a.ts".into(),
                start_line: 12,
                end_line: 12,
                message: "boom".into(),
                snippet: Some("x".into()),
            },
            NewFinding {
                id: "f2".into(),
                scan_id: "scan1".into(),
                project_id: proj.id.clone(),
                severity: "WARNING".into(),
                rule_id: "rule.b".into(),
                file_path: "src/b.ts".into(),
                start_line: 30,
                end_line: 35,
                message: "meh".into(),
                snippet: None,
            },
        ];
        db.bulk_insert_security_findings(&findings).unwrap();
        let rows = db.get_security_findings_for_scan("scan1").unwrap();
        assert_eq!(rows.len(), 2);
        assert!(rows
            .iter()
            .any(|r| r.severity == "ERROR" && r.rule_id == "rule.a"));
    }

    #[test]
    fn delete_project_clears_scans_and_findings() {
        let db = Database::new_in_memory().unwrap();
        let proj = seed_project(&db);
        db.insert_security_scan("scan1", &proj.id, "auto").unwrap();
        db.bulk_insert_security_findings(&[NewFinding {
            id: "f1".into(),
            scan_id: "scan1".into(),
            project_id: proj.id.clone(),
            severity: "INFO".into(),
            rule_id: "rule.c".into(),
            file_path: "x".into(),
            start_line: 1,
            end_line: 1,
            message: "x".into(),
            snippet: None,
        }])
        .unwrap();
        db.delete_project(&proj.id).unwrap();
        assert!(db.get_latest_security_scan(&proj.id).unwrap().is_none());
        assert!(db
            .get_security_findings_for_scan("scan1")
            .unwrap()
            .is_empty());
    }

    #[test]
    fn delete_project_cascades_to_everything_stored_for_it() {
        let db = Database::new_in_memory().unwrap();
        let proj = seed_project(&db);
        db.save_snapshot(&proj.id, empty_snapshot()).unwrap();
        db.save_snapshot(&proj.id, empty_snapshot()).unwrap();
        db.insert_security_scan("scan1", &proj.id, "auto").unwrap();
        db.delete_project(&proj.id).unwrap();
        assert!(db.get_snapshot(&proj.id).unwrap().is_none());
        assert!(db.get_latest_security_scan(&proj.id).unwrap().is_none());
        // Foreign keys are enforced: nothing can be stored for a missing project.
        assert!(db.save_snapshot("missing", empty_snapshot()).is_err());
    }

    #[test]
    fn replacing_a_project_keeps_its_chats() {
        let db = Database::new_in_memory().unwrap();
        let old = seed_project(&db);
        let new = seed_project(&db);
        let thread = db.create_openui_thread(&old.id, "How does it start?").unwrap();
        db.append_openui_messages(&thread.id, &[serde_json::json!({ "role": "user" })])
            .unwrap();
        db.insert_security_scan("scan1", &old.id, "auto").unwrap();

        db.replace_project(&old.id, &new.id).unwrap();

        assert!(db.get_project(&old.id).unwrap().is_none());
        assert!(db.get_latest_security_scan(&new.id).unwrap().is_none());
        let threads = db.list_openui_threads(&new.id).unwrap();
        assert_eq!(threads.len(), 1);
        assert_eq!(threads[0].id, thread.id);
        assert_eq!(db.get_openui_messages(&thread.id).unwrap().len(), 1);
    }

    #[test]
    fn only_public_projects_are_listed_as_public() {
        let db = Database::new_in_memory().unwrap();
        seed_project(&db);
        db.create_project("q", "local:/q", "PUBLIC", "COMPLETED", "local")
            .unwrap();
        let public = db.get_all_public_projects().unwrap();
        assert_eq!(public.len(), 1);
        assert_eq!(public[0].name, "q");
    }
}

#[cfg(test)]
mod agents_db_tests {
    use super::*;

    fn seed_project(db: &Database, repo_url: &str) -> ProjectRecord {
        db.create_project("proj", repo_url, "PRIVATE", "COMPLETED", "local")
            .unwrap()
    }

    #[test]
    fn agents_migration_creates_all_agent_tables() {
        let db = Database::new_in_memory().unwrap();
        assert!(db.has_table("agent_profiles").unwrap());
        assert!(db.has_table("agent_sessions").unwrap());
        assert!(db.has_table("agent_events").unwrap());
        assert!(db.has_table("agent_cursors").unwrap());
    }

    #[test]
    fn agents_profiles_crud_and_builtin_delete_protection() {
        let db = Database::new_in_memory().unwrap();
        assert!(db.list_agent_profiles().unwrap().is_empty());

        let builtin = AgentProfileRecord {
            id: "claude".into(),
            name: "Claude Code".into(),
            color: "#d97757".into(),
            icon: "robot".into(),
            builtin: true,
            enabled: false,
            source_kind: "builtin".into(),
            config_json: "{}".into(),
        };
        let custom = AgentProfileRecord {
            id: "hermes".into(),
            name: "Hermes".into(),
            color: "#8b5cf6".into(),
            icon: "robot".into(),
            builtin: false,
            enabled: true,
            source_kind: "jsonl".into(),
            config_json: r#"{"path":"/tmp/hermes.jsonl"}"#.into(),
        };

        db.upsert_agent_profile(&builtin).unwrap();
        db.upsert_agent_profile(&custom).unwrap();

        let listed = db.list_agent_profiles().unwrap();
        assert_eq!(listed.len(), 2);
        assert_eq!(listed[0].id, "claude");
        assert!(!listed[0].enabled);
        assert_eq!(listed[1].id, "hermes");

        // Builtin delete must be refused
        assert!(db.delete_agent_profile("claude").is_err());
        // Custom delete succeeds
        db.delete_agent_profile("hermes").unwrap();
        assert_eq!(db.list_agent_profiles().unwrap().len(), 1);
    }

    #[test]
    fn agents_ingest_token_and_config_roundtrip() {
        let db = Database::new_in_memory().unwrap();
        let tok1 = db.get_or_create_ingest_token().unwrap();
        assert!(tok1.len() >= 32);
        let tok2 = db.get_or_create_ingest_token().unwrap();
        assert_eq!(tok1, tok2);

        let default_cfg = db.get_ingest_config().unwrap();
        assert_eq!(default_cfg.port, DEFAULT_INGEST_PORT);
        assert!(default_cfg.enabled);

        let saved = db.set_ingest_config(false, 4555).unwrap();
        assert!(!saved.enabled);
        assert_eq!(saved.port, 4555);

        let loaded = db.get_ingest_config().unwrap();
        assert_eq!(loaded, saved);
    }

    #[test]
    fn agents_retention_deletes_old_sessions_events_and_stale_cursors() {
        let db = Database::new_in_memory().unwrap();
        let proj = seed_project(&db, "/tmp/demo");
        let now_ms = 2_000_000_000_000i64;
        let old_ms = now_ms - (31 * 24 * 60 * 60 * 1000);
        let fresh_ms = now_ms - (2 * 24 * 60 * 60 * 1000);

        let old_sid = format!("{}:claude:old-s", proj.id);
        let fresh_sid = format!("{}:claude:fresh-s", proj.id);

        db.upsert_agent_session(&AgentSessionRecord {
            id: old_sid.clone(),
            project_id: proj.id.clone(),
            agent_id: "claude".into(),
            external_id: "old-s".into(),
            parent_session_id: None,
            source_path: Some("/nonexistent/old.jsonl".into()),
            started_at_ms: old_ms,
            last_event_at_ms: old_ms,
            status: "idle".into(),
        })
        .unwrap();
        db.insert_agent_events(
            &old_sid,
            &[NewAgentEvent {
                ts_ms: old_ms,
                kind: "read".into(),
                file_path: Some("src/a.rs".into()),
                tool_name: "Read".into(),
                summary: None,
                lines_added: None,
                lines_removed: None,
            }],
        )
        .unwrap();

        db.upsert_agent_session(&AgentSessionRecord {
            id: fresh_sid.clone(),
            project_id: proj.id.clone(),
            agent_id: "claude".into(),
            external_id: "fresh-s".into(),
            parent_session_id: None,
            source_path: Some("/tmp/fresh.jsonl".into()),
            started_at_ms: fresh_ms,
            last_event_at_ms: fresh_ms,
            status: "idle".into(),
        })
        .unwrap();
        db.insert_agent_events(
            &fresh_sid,
            &[NewAgentEvent {
                ts_ms: fresh_ms,
                kind: "edit".into(),
                file_path: Some("src/b.rs".into()),
                tool_name: "Edit".into(),
                summary: None,
                lines_added: Some(2),
                lines_removed: Some(1),
            }],
        )
        .unwrap();

        let existing_file = std::env::temp_dir().join(format!(
            "codecity-agent-keep-{}.jsonl",
            uuid::Uuid::new_v4()
        ));
        std::fs::write(&existing_file, "{}\n").unwrap();
        let missing_path = format!(
            "/tmp/codecity-agent-missing-{}.jsonl",
            uuid::Uuid::new_v4()
        );

        db.save_agent_cursor(&AgentCursorRecord {
            project_id: proj.id.clone(),
            source_path: existing_file.to_string_lossy().into_owned(),
            agent_id: "claude".into(),
            byte_offset: 3,
            last_rowid: 0,
            file_size: 3,
            file_id: None,
            mtime_ms: fresh_ms,
            turn: None,
        })
        .unwrap();
        db.save_agent_cursor(&AgentCursorRecord {
            project_id: proj.id.clone(),
            source_path: missing_path.clone(),
            agent_id: "claude".into(),
            byte_offset: 99,
            last_rowid: 0,
            file_size: 99,
            file_id: None,
            mtime_ms: old_ms,
            turn: None,
        })
        .unwrap();

        let (deleted_sessions, deleted_cursors) = db.prune_agent_history_at(now_ms).unwrap();
        assert_eq!(deleted_sessions, 1);
        assert_eq!(deleted_cursors, 1);

        let remaining = db.agent_sessions_for_project(&proj.id, None, None).unwrap();
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].session.id, fresh_sid);
        assert_eq!(remaining[0].events.len(), 1);

        // Old session events must be gone via cascade
        let conn = db.conn.lock().unwrap();
        let old_ev_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM agent_events WHERE session_id = ?1",
                params![old_sid],
                |r| r.get(0),
            )
            .unwrap();
        drop(conn);
        assert_eq!(old_ev_count, 0);

        assert!(db
            .load_agent_cursor(&proj.id, &missing_path)
            .unwrap()
            .is_none());
        assert!(db
            .load_agent_cursor(&proj.id, &existing_file.to_string_lossy())
            .unwrap()
            .is_some());

        let _ = std::fs::remove_file(&existing_file);
    }

    #[test]
    fn agents_replacing_a_project_keeps_sessions_events_and_cursors() {
        let db = Database::new_in_memory().unwrap();
        let old = seed_project(&db, "/tmp/replace-proj");
        let new = seed_project(&db, "/tmp/replace-proj");
        let session = |project: &str, external: &str, parent: Option<String>| AgentSessionRecord {
            id: format!("{project}:claude:{external}"),
            project_id: project.into(),
            agent_id: "claude".into(),
            external_id: external.into(),
            parent_session_id: parent,
            source_path: Some(format!("/tmp/{external}.jsonl")),
            started_at_ms: 1000,
            last_event_at_ms: 2000,
            status: "idle".into(),
        };
        let event = NewAgentEvent {
            ts_ms: 2000,
            kind: "edit".into(),
            file_path: Some("src/main.rs".into()),
            tool_name: "Edit".into(),
            summary: None,
            lines_added: Some(5),
            lines_removed: Some(2),
        };
        let parent = session(&old.id, "parent", None);
        let child = session(&old.id, "child", Some(parent.id.clone()));
        let outside = session(&old.id, "outside", Some("another-tool:7".into()));
        for s in [&parent, &child, &outside] {
            db.upsert_agent_session(s).unwrap();
            db.insert_agent_events(&s.id, std::slice::from_ref(&event)).unwrap();
        }
        // The new project already knows one of them: that must not stop the replacement.
        db.upsert_agent_session(&session(&new.id, "outside", None)).unwrap();
        db.save_agent_cursor(&AgentCursorRecord {
            project_id: old.id.clone(),
            source_path: "/tmp/parent.jsonl".into(),
            agent_id: "claude".into(),
            byte_offset: 128,
            last_rowid: 0,
            file_size: 128,
            file_id: Some("1:2".into()),
            mtime_ms: 2000,
            turn: None,
        })
        .unwrap();

        db.replace_project(&old.id, &new.id).unwrap();

        assert!(db.get_project(&old.id).unwrap().is_none());
        let mut sessions = db.agent_sessions_for_project(&new.id, None, None).unwrap();
        sessions.sort_by(|a, b| a.session.external_id.cmp(&b.session.external_id));
        assert_eq!(sessions.len(), 3);
        for s in &sessions {
            assert_eq!(s.session.id, format!("{}:claude:{}", new.id, s.session.external_id));
            assert_eq!(s.events.len(), 1);
        }
        assert_eq!(
            sessions[0].session.parent_session_id,
            Some(format!("{}:claude:parent", new.id))
        );
        // Without its place in the log, the next poll would store every step again.
        let cursor = db.load_agent_cursor(&new.id, "/tmp/parent.jsonl").unwrap().unwrap();
        assert_eq!(cursor.byte_offset, 128);
    }

    /// A refreshed project is shown as soon as it is finished, a moment before it
    /// replaces the old one, and a page can open it while it runs. A hook or a poll can
    /// then write to it: the same session, the same log, a step the old one already has.
    #[test]
    fn agents_replacing_a_project_merges_a_session_both_have() {
        let db = Database::new_in_memory().unwrap();
        let old = seed_project(&db, "/tmp/merge-proj");
        let new = seed_project(&db, "/tmp/merge-proj");
        let session = |project: &str, started: i64, last: i64| AgentSessionRecord {
            id: format!("{project}:claude:s1"),
            project_id: project.into(),
            agent_id: "claude".into(),
            external_id: "s1".into(),
            parent_session_id: None,
            source_path: Some("/tmp/s1.jsonl".into()),
            started_at_ms: started,
            last_event_at_ms: last,
            status: "idle".into(),
        };
        let step = |ts: i64, tool: &str| NewAgentEvent {
            ts_ms: ts,
            kind: "edit".into(),
            file_path: Some("src/main.rs".into()),
            tool_name: tool.into(),
            summary: None,
            lines_added: None,
            lines_removed: None,
        };
        let cursor = |project: &str, offset: u64, mtime: i64| AgentCursorRecord {
            project_id: project.into(),
            source_path: "/tmp/s1.jsonl".into(),
            agent_id: "claude".into(),
            byte_offset: offset,
            last_rowid: 0,
            file_size: offset,
            file_id: Some("1:2".into()),
            mtime_ms: mtime,
            turn: None,
        };
        let (old_s, new_s) = (session(&old.id, 1000, 2000), session(&new.id, 2000, 4000));
        db.upsert_agent_session(&old_s).unwrap();
        db.insert_agent_events(&old_s.id, &[step(1000, "Read"), step(2000, "Edit")]).unwrap();
        db.save_agent_cursor(&cursor(&old.id, 128, 2000)).unwrap();
        // The new project read the log from further back, so it has the Edit too.
        db.upsert_agent_session(&new_s).unwrap();
        db.insert_agent_events(&new_s.id, &[step(2000, "Edit"), step(3000, "Write"), step(4000, "Bash")])
            .unwrap();
        db.save_agent_cursor(&cursor(&new.id, 256, 4000)).unwrap();

        db.replace_project(&old.id, &new.id).unwrap();

        let sessions = db.agent_sessions_for_project(&new.id, None, None).unwrap();
        assert_eq!(sessions.len(), 1);
        let s = &sessions[0];
        let tools: Vec<&str> = s.events.iter().map(|e| e.tool_name.as_str()).collect();
        assert_eq!(tools, ["Read", "Edit", "Write", "Bash"], "each step once, in order");
        assert_eq!((s.session.started_at_ms, s.session.last_event_at_ms), (1000, 4000));
        // The new project's place is the later one: the old one would read 128..256 again.
        let kept = db.load_agent_cursor(&new.id, "/tmp/s1.jsonl").unwrap().unwrap();
        assert_eq!(kept.byte_offset, 256);
    }

    #[test]
    fn agents_a_folder_is_one_project_the_last_finished_one() {
        let db = Database::new_in_memory().unwrap();
        let dir = std::env::temp_dir().to_string_lossy().into_owned();
        let add = |status: &str| db.create_project("p", &dir, "PRIVATE", status, "local").unwrap().id;
        let both = || {
            let roots = db.local_project_roots().unwrap();
            assert_eq!(roots.len(), 1);
            let shown = db.project_id_for_repo_url(&dir).unwrap().unwrap();
            assert_eq!(roots[0].0, shown);
            shown
        };

        let first_try = add("PROCESSING");
        assert_eq!(both(), first_try);
        add("COMPLETED");
        let finished = add("COMPLETED");
        add("FAILED");
        add("PROCESSING");
        assert_eq!(both(), finished);
    }

    #[test]
    fn agents_deleting_project_cascades_to_sessions_events_and_cursors() {
        let db = Database::new_in_memory().unwrap();
        let proj = seed_project(&db, "/tmp/cascade-proj");
        let sid = format!("{}:claude:s1", proj.id);

        db.upsert_agent_session(&AgentSessionRecord {
            id: sid.clone(),
            project_id: proj.id.clone(),
            agent_id: "claude".into(),
            external_id: "s1".into(),
            parent_session_id: None,
            source_path: Some("/tmp/s1.jsonl".into()),
            started_at_ms: 1000,
            last_event_at_ms: 2000,
            status: "active".into(),
        })
        .unwrap();
        db.insert_agent_events(
            &sid,
            &[NewAgentEvent {
                ts_ms: 2000,
                kind: "edit".into(),
                file_path: Some("src/main.rs".into()),
                tool_name: "Edit".into(),
                summary: None,
                lines_added: Some(5),
                lines_removed: Some(2),
            }],
        )
        .unwrap();
        db.save_agent_cursor(&AgentCursorRecord {
            project_id: proj.id.clone(),
            source_path: "/tmp/s1.jsonl".into(),
            agent_id: "claude".into(),
            byte_offset: 128,
            last_rowid: 0,
            file_size: 128,
            file_id: Some("1:2".into()),
            mtime_ms: 2000,
            turn: None,
        })
        .unwrap();

        db.delete_project(&proj.id).unwrap();

        assert!(db
            .agent_sessions_for_project(&proj.id, None, None)
            .unwrap()
            .is_empty());
        assert!(db
            .load_agent_cursor(&proj.id, "/tmp/s1.jsonl")
            .unwrap()
            .is_none());

        let conn = db.conn.lock().unwrap();
        let ev_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM agent_events WHERE session_id = ?1",
                params![sid],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(ev_count, 0);
    }
}

#[cfg(test)]
mod snapshot_slim_tests {
    use super::*;
    use codecity_core::layout::{
        Bounds, CityStats, CommunitySummary, DistrictData, FileData, NetworkAnalysis, NetworkEdge,
        NetworkEdgeKind, NetworkNode, NetworkNodeKind, Position, SubDistrictData,
    };
    use codecity_core::parser::{CallSite, FileType, FunctionInfo};

    fn test_db() -> Database {
        Database::new_in_memory().expect("in-memory db")
    }

    fn store_blob(db: &Database, project_id: &str, blob: Vec<u8>) {
        db.conn
            .lock()
            .unwrap()
            .execute("INSERT INTO snapshots (id, project_id, data_compressed, network_compressed) VALUES ('bad', ?1, ?2, ?2)", params![project_id, blob])
            .unwrap();
    }

    fn sample_file(path: &str, lines: usize, width: Option<f32>, fn_count: usize, calls: usize) -> FileData {
        FileData {
            path: path.into(), lines, size_bytes: lines * 20, extension: "rs".into(), language: "Rust".into(),
            functions: (0..fn_count).map(|i| FunctionInfo { name: format!("fn_{i}"), exported: true, lines: 2, start_line: i + 1, end_line: i + 2 }).collect(),
            types: vec![], classes: vec![], imports: vec![], imported_by: vec![], external_imports: vec![], decorators: vec![],
            complexity: 1, frontend_frameworks: vec![], is_react_component: false, file_type: FileType::Rust,
            position: Position { x: 1.0, z: 2.0 }, width, district: "src".into(), sub_folder: None, in_degree: 0, out_degree: 0,
            community: 0, network_x: None, network_y: None,
            calls: (0..calls).map(|i| CallSite { caller: "main".into(), callee: format!("callee_{i}"), line: i + 1 }).collect(),
        }
    }

    fn sample_snapshot(file_count: usize) -> CitySnapshot {
        let edge = NetworkEdge { source: "src/f0.rs".into(), target: "src/f0.rs".into(), kind: NetworkEdgeKind::Calls };
        CitySnapshot {
            schema_version: 1,
            files: (0..file_count).map(|i| sample_file(&format!("src/f{i}.rs"), 10 + i, (i != 0).then_some(1.5), 3, 2)).collect(),
            districts: vec![DistrictData {
                name: "src".into(), color: "#0ea5e9".into(), files: vec!["src/f0.rs".into()],
                bounds: Bounds { x: 0.0, z: 0.0, width: 10.0, depth: 12.0 },
                sub_districts: Some(vec![SubDistrictData { name: "core".into(), color: "#38bdf8".into(), bounds: Bounds { x: 1.0, z: 1.0, width: 4.0, depth: 4.0 }, sub_districts: None }]),
            }],
            stats: CityStats { total_files: file_count, total_functions: file_count * 3, total_classes: 0, total_lines: file_count * 10, total_types: 0, total_imports: 0, external_imports: 0, total_complexity: file_count, average_complexity: 1.0, max_complexity: 1, languages: vec![] },
            source_tree: vec![], warnings: None,
            network: NetworkAnalysis {
                communities: vec![CommunitySummary { id: 0, rank: 0, size: 1, members: vec!["src/f0.rs".into()], hubs: vec!["src/f0.rs".into()] }],
                entry_points: vec![], hubs: vec![],
                nodes: vec![NetworkNode { id: "src/f0.rs".into(), label: "f0.rs".into(), kind: NetworkNodeKind::File, file_path: "src/f0.rs".into(), in_degree: 0, out_degree: 1, community: 0, network_x: None, network_y: None }],
                edges: vec![edge.clone()], file_edges: vec![edge],
            },
        }
    }

    #[test]
    fn snapshot_slim_strips_network_and_calls_preserving_city_data() {
        let db = test_db();
        let proj = db.create_project("slim", "/tmp/slim", "PRIVATE", "COMPLETED", "local").unwrap();
        db.save_snapshot(&proj.id, sample_snapshot(3)).unwrap();

        let json = db.get_snapshot_slim_json(&proj.id).unwrap().expect("slim json");
        let parsed: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(parsed["schemaVersion"], 1);
        assert_eq!(parsed["files"].as_array().unwrap().len(), 3);
        assert_eq!(parsed["districts"].as_array().unwrap().len(), 1);
        assert_eq!(parsed["stats"]["totalFiles"], 3);
        assert_eq!(parsed["network"]["nodes"].as_array().unwrap().len(), 0);
        assert_eq!(parsed["network"]["edges"].as_array().unwrap().len(), 0);
        assert_eq!(parsed["network"]["communities"].as_array().unwrap().len(), 0);
        assert_eq!(parsed["network"]["fileEdges"].as_array().unwrap().len(), 0);
        for file in parsed["files"].as_array().unwrap() {
            assert!(file.get("calls").is_none_or(|v| v.as_array().unwrap().is_empty()));
        }
    }

    #[test]
    fn snapshot_keeps_its_network_beside_the_city() {
        let db = test_db();
        assert!(db.get_snapshot_slim_json("missing").unwrap().is_none());
        assert!(db.get_snapshot_network_json("missing").unwrap().is_none());
        assert!(db.get_snapshot_thumbnail("missing", 10).unwrap().is_none());

        let proj = db.create_project("net", "/tmp/net", "PRIVATE", "COMPLETED", "local").unwrap();
        db.save_snapshot(&proj.id, sample_snapshot(2)).unwrap();
        let network: NetworkAnalysis = parse_json(db.get_snapshot_network_json(&proj.id).unwrap().unwrap().as_bytes()).unwrap();
        let full = db.get_snapshot(&proj.id).unwrap().expect("full snapshot");
        for network in [network, full.network] {
            assert_eq!(network.nodes.len(), 1);
            assert_eq!(network.edges.len(), 1);
            assert_eq!(network.communities.len(), 1);
        }
    }

    #[test]
    fn a_city_saved_by_an_older_version_is_cleared_at_startup() {
        let db = test_db();
        let old = db.create_project("old", "/tmp/old", "PRIVATE", "COMPLETED", "local").unwrap();
        let kept = db.create_project("kept", "/tmp/kept", "PRIVATE", "COMPLETED", "local").unwrap();
        db.save_snapshot(&kept.id, sample_snapshot(2)).unwrap();
        db.conn
            .lock()
            .unwrap()
            .execute("INSERT INTO snapshots (id, project_id, data_compressed) VALUES ('old', ?1, x'00')", params![old.id])
            .unwrap();

        db.migrate().unwrap();
        assert!(db.get_project(&old.id).unwrap().is_some());
        assert!(db.get_snapshot_slim_json(&old.id).unwrap().is_none());
        assert_eq!(db.get_snapshot_files(&kept.id).unwrap().unwrap().len(), 2);
        assert_eq!(db.get_snapshot(&kept.id).unwrap().unwrap().network.nodes.len(), 1);
    }

    #[test]
    fn snapshot_slim_thumbnail_subsamples_and_computes_width() {
        let db = test_db();
        let proj = db.create_project("thumb", "/tmp/thumb", "PRIVATE", "COMPLETED", "local").unwrap();
        db.save_snapshot(&proj.id, sample_snapshot(10)).unwrap();

        let empty = db.get_snapshot_thumbnail(&proj.id, 0).unwrap().expect("zero cap");
        assert!(empty.files.is_empty());
        assert_eq!(empty.districts.len(), 1);
        assert_eq!(empty.districts[0].sub_districts.len(), 1);

        let thumb = db.get_snapshot_thumbnail(&proj.id, 4).unwrap().expect("thumb");
        assert_eq!(thumb.files.len(), 4);
        // f0 has width=None and 3 functions -> (1.0 + 3 * 0.12) = 1.36
        assert!((thumb.files[0].width - 1.36).abs() < 1e-4);
        assert_eq!(thumb.files[0].district, "src");
        assert_eq!(thumb.files[0].lines, 10);
    }

    #[test]
    fn snapshot_slim_errors_on_corrupt_blob() {
        let db = test_db();
        let proj = db.create_project("bad", "/tmp/bad", "PRIVATE", "COMPLETED", "local").unwrap();
        store_blob(&db, &proj.id, b"not gzip data".to_vec());

        assert!(db.get_snapshot_slim_json(&proj.id).is_err());
        assert!(db.get_snapshot_network_json(&proj.id).is_err());
        assert!(db.get_snapshot_thumbnail(&proj.id, 10).is_err());
    }
}
