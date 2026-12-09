use rusqlite::Row;
use rusqlite::{params, Connection, OptionalExtension, Result as SqlResult};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Mutex;

use codecity_core::layout::CitySnapshot;
use codecity_core::parser::ParsedFile;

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
}

pub struct Database {
    conn: Mutex<Connection>,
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

/// Older versions stored the token here, in plain text.
const LEGACY_TOKEN_KEY: &str = "github_token";

fn github_keychain_entry() -> Option<keyring::Entry> {
    keyring::Entry::new("com.codecity.desktop", "github").ok()
}

fn thesys_keychain_entry() -> Option<keyring::Entry> {
    keyring::Entry::new("com.codecity.desktop", "thesys_api_key").ok()
}

fn direct_keychain_entry() -> Option<keyring::Entry> {
    keyring::Entry::new("com.codecity.desktop", "openui_direct_api_key").ok()
}

/// Connection settings that SQLite does not persist in the file.
/// `foreign_keys` makes the schema's `ON DELETE CASCADE` clauses take effect.
fn configure(conn: &Connection) -> SqlResult<()> {
    conn.busy_timeout(std::time::Duration::from_secs(5))?;
    conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;")
}

fn gzip_json<T: Serialize + ?Sized>(value: &T) -> Result<Vec<u8>, String> {
    let json = serde_json::to_vec(value).map_err(|e| e.to_string())?;
    let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
    std::io::Write::write_all(&mut encoder, &json).map_err(|e| e.to_string())?;
    encoder.finish().map_err(|e| e.to_string())
}

impl Database {
    pub fn new() -> Result<Self, String> {
        let db_path = Self::db_path()?;
        let conn = Connection::open(&db_path).map_err(|e| e.to_string())?;
        configure(&conn).map_err(|e| e.to_string())?;
        let db = Self {
            conn: Mutex::new(conn),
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
                "UPDATE projects SET status = 'FAILED', error = 'Interrupted: CodeCity was closed during analysis. Try again.' \
                 WHERE status IN ('PENDING', 'PROCESSING')",
                [],
            )
            .map_err(|e| e.to_string())?;
        tx.execute(
            "UPDATE security_scans SET status = 'FAILED', error = 'Interrupted: CodeCity was closed during the scan.' \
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
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            );

            CREATE TABLE IF NOT EXISTS parsed_files (
                id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                data_compressed BLOB NOT NULL,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            );

            CREATE INDEX IF NOT EXISTS idx_projects_user_id ON projects(user_id);
            CREATE INDEX IF NOT EXISTS idx_snapshots_project_id ON snapshots(project_id);
            CREATE INDEX IF NOT EXISTS idx_parsed_files_project_id ON parsed_files(project_id);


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
            ",
        )?;
        Self::add_column_if_missing(&conn, "projects", "progress", "REAL NOT NULL DEFAULT 0")?;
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
        // Rows left behind by deletes made before foreign keys were enforced.
        conn.execute_batch(
            "DELETE FROM security_findings WHERE scan_id NOT IN (SELECT id FROM security_scans)
                OR project_id NOT IN (SELECT id FROM projects);
             DELETE FROM security_scans WHERE project_id NOT IN (SELECT id FROM projects);
             DELETE FROM snapshots WHERE project_id NOT IN (SELECT id FROM projects);
             DELETE FROM parsed_files WHERE project_id NOT IN (SELECT id FROM projects);",
        )?;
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
        })
    }

    pub fn get_project(&self, id: &str) -> Result<Option<ProjectRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn.prepare(
            "SELECT id, name, repo_url, visibility, status, file_count, line_count, progress, progress_stage, progress_message, files_discovered, files_parsed, user_id, error, created_at, updated_at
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
                "SELECT id, name, repo_url, visibility, status, file_count, line_count, progress, progress_stage, progress_message, files_discovered, files_parsed, user_id, error, created_at, updated_at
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

    pub fn get_projects_by_user(&self, user_id: &str) -> Result<Vec<ProjectRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn.prepare(
            "SELECT id, name, repo_url, visibility, status, file_count, line_count, progress, progress_stage, progress_message, files_discovered, files_parsed, user_id, error, created_at, updated_at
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
            "SELECT id, name, repo_url, visibility, status, file_count, line_count, progress, progress_stage, progress_message, files_discovered, files_parsed, user_id, error, created_at, updated_at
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
            "SELECT id, name, repo_url, visibility, status, file_count, line_count, progress, progress_stage, progress_message, files_discovered, files_parsed, user_id, error, created_at, updated_at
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

    pub fn save_snapshot(&self, project_id: &str, snapshot: &CitySnapshot) -> Result<(), String> {
        // Serialize and compress before taking the lock: it can take a while on big repos.
        let compressed = gzip_json(snapshot)?;
        self.replace_blob(
            "DELETE FROM snapshots WHERE project_id = ?1",
            "INSERT INTO snapshots (id, project_id, name, data_compressed, created_at) VALUES (?1, ?2, 'default', ?3, ?4)",
            project_id,
            compressed,
        )
    }

    pub fn save_parsed_files(&self, project_id: &str, files: &[ParsedFile]) -> Result<(), String> {
        let compressed = gzip_json(files)?;
        self.replace_blob(
            "DELETE FROM parsed_files WHERE project_id = ?1",
            "INSERT INTO parsed_files (id, project_id, data_compressed, created_at) VALUES (?1, ?2, ?3, ?4)",
            project_id,
            compressed,
        )
    }

    /// Swap a project's stored blob in one transaction, so a failed insert keeps the old one.
    fn replace_blob(
        &self,
        delete_sql: &str,
        insert_sql: &str,
        project_id: &str,
        compressed: Vec<u8>,
    ) -> Result<(), String> {
        let id = uuid::Uuid::new_v4().to_string();
        let now = chrono::Utc::now().to_rfc3339();
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        tx.execute(delete_sql, params![project_id])
            .map_err(|e| e.to_string())?;
        tx.execute(insert_sql, params![id, project_id, compressed, now])
            .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn get_parsed_files(&self, project_id: &str) -> Result<Option<Vec<ParsedFile>>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn.prepare(
            "SELECT data_compressed FROM parsed_files WHERE project_id = ?1 ORDER BY created_at DESC LIMIT 1"
        ).map_err(|e| e.to_string())?;

        let result = stmt.query_row(params![project_id], |row| {
            let compressed: Vec<u8> = row.get(0)?;
            Ok(compressed)
        });

        match result {
            Ok(compressed) => {
                let mut decoder = flate2::read::GzDecoder::new(compressed.as_slice());
                let mut json = String::new();
                std::io::Read::read_to_string(&mut decoder, &mut json)
                    .map_err(|e| e.to_string())?;
                let files = serde_json::from_str(&json).map_err(|e| e.to_string())?;
                Ok(Some(files))
            }
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }

    pub fn get_snapshot(&self, project_id: &str) -> Result<Option<CitySnapshot>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn.prepare(
            "SELECT data_compressed FROM snapshots WHERE project_id = ?1 ORDER BY created_at DESC LIMIT 1"
        ).map_err(|e| e.to_string())?;

        let result = stmt.query_row(params![project_id], |row| {
            let compressed: Vec<u8> = row.get(0)?;
            Ok(compressed)
        });

        match result {
            Ok(compressed) => {
                let mut decoder = flate2::read::GzDecoder::new(compressed.as_slice());
                let mut json = String::new();
                std::io::Read::read_to_string(&mut decoder, &mut json)
                    .map_err(|e| e.to_string())?;
                let snapshot: CitySnapshot =
                    serde_json::from_str(&json).map_err(|e| e.to_string())?;
                Ok(Some(snapshot))
            }
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
            Err(e) => Err(e.to_string()),
        }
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

    /// Thesys OpenUI Gateway API key — stored in the OS keychain, or read from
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

    /// Findings go with their scans through `ON DELETE CASCADE`.
    pub fn delete_security_scans_for_project(&self, project_id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM security_scans WHERE project_id = ?1",
            params![project_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    #[cfg(test)]
    pub fn new_in_memory() -> Result<Self, String> {
        let conn = Connection::open_in_memory().map_err(|e| e.to_string())?;
        configure(&conn).map_err(|e| e.to_string())?;
        let db = Self {
            conn: Mutex::new(conn),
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
    fn delete_for_project_clears_scans_and_findings() {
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
        db.delete_security_scans_for_project(&proj.id).unwrap();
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
        db.save_parsed_files(&proj.id, &[]).unwrap();
        db.save_parsed_files(&proj.id, &[]).unwrap();
        db.insert_security_scan("scan1", &proj.id, "auto").unwrap();
        db.delete_project(&proj.id).unwrap();
        assert!(db.get_parsed_files(&proj.id).unwrap().is_none());
        assert!(db.get_latest_security_scan(&proj.id).unwrap().is_none());
        // Foreign keys are enforced: nothing can be stored for a missing project.
        assert!(db.save_parsed_files("missing", &[]).is_err());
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
