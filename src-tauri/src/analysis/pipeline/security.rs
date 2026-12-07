//! Security-scan implementation. Wraps the bundled opengrep binary, parses
//! its JSON output via `security_types`, and persists findings through
//! `Database`. A cancelled scan kills opengrep (polled every 250 ms) and marks
//! the row `CANCELLED`.

use std::path::Path;
use tokio::io::AsyncReadExt;
use uuid::Uuid;

use super::super::db::{Database, NewFinding};
use super::cancellation::is_cancelled;
use super::security_types::{OpengrepRun, RawFinding};

/// Upper bound on one opengrep run, so a stuck scan cannot stay "running" forever.
const SCAN_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10 * 60);
/// Largest JSON report we accept; past this the scan fails instead of eating memory.
const MAX_STDOUT_BYTES: u64 = 256 * 1024 * 1024;
/// Only the start of stderr is kept for error messages; the rest is drained.
const MAX_STDERR_BYTES: u64 = 64 * 1024;

/// Normalize an opengrep severity string into one of `ERROR | WARNING | INFO`.
/// Unknown / missing severities default to `INFO` so we never drop a finding.
fn normalize_severity(raw: Option<&str>) -> &'static str {
    match raw.map(|s| s.to_uppercase()).as_deref() {
        Some("ERROR") | Some("HIGH") | Some("CRITICAL") => "ERROR",
        Some("WARNING") | Some("MEDIUM") => "WARNING",
        _ => "INFO",
    }
}

/// Run opengrep to completion with capped stdout/stderr. Returns (stdout, stderr).
/// Dropping the future kills opengrep (`kill_on_drop`).
async fn run_opengrep(opengrep_bin: &Path, project_root: &Path) -> Result<(Vec<u8>, Vec<u8>), String> {
    let mut child = super::process::command(opengrep_bin)
        .args(["scan", "--config", "auto", "--json", "--"])
        .arg(project_root)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("Failed to spawn opengrep: {}", e))?;

    let mut stdout_pipe = child.stdout.take().ok_or("opengrep stdout unavailable")?;
    let mut stderr_pipe = child.stderr.take().ok_or("opengrep stderr unavailable")?;

    let read_stdout = async {
        let mut out = Vec::new();
        (&mut stdout_pipe)
            .take(MAX_STDOUT_BYTES + 1)
            .read_to_end(&mut out)
            .await
            .map_err(|e| format!("Failed to read opengrep output: {}", e))?;
        if out.len() as u64 > MAX_STDOUT_BYTES {
            return Err(format!(
                "opengrep output exceeded {} MB",
                MAX_STDOUT_BYTES / (1024 * 1024)
            ));
        }
        Ok(out)
    };
    let read_stderr = async {
        let mut err = Vec::new();
        let _ = (&mut stderr_pipe)
            .take(MAX_STDERR_BYTES)
            .read_to_end(&mut err)
            .await;
        // Keep draining so opengrep never blocks on a full stderr pipe.
        let _ = tokio::io::copy(&mut stderr_pipe, &mut tokio::io::sink()).await;
        err
    };
    // try_join stops at the first stdout error; returning drops `child` and kills it.
    let (stdout, stderr) = tokio::try_join!(read_stdout, async { Ok::<_, String>(read_stderr.await) })?;
    child
        .wait()
        .await
        .map_err(|e| format!("Failed to wait for opengrep: {}", e))?;
    Ok((stdout, stderr))
}

async fn wait_for_cancel(scan_id: &str) {
    while !is_cancelled(scan_id) {
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
    }
}

/// Run opengrep against `project_root` and persist results for `scan_id`.
///
/// Status transitions:
///   RUNNING → COMPLETED (findings saved)
///   RUNNING → CANCELLED  (cancelled before or during the run)
///   RUNNING → FAILED     (binary error, timeout or parse failure)
///
/// The scan row must already exist in the database before this is called.
pub async fn run_security_scan(
    db: &Database,
    scan_id: &str,
    project_id: &str,
    project_root: &Path,
    opengrep_bin: &Path,
) {
    if is_cancelled(scan_id) {
        if let Err(e) = db.update_security_scan_status(scan_id, "CANCELLED", None, None) {
            log::error!("Failed to mark scan {} cancelled: {}", scan_id, e);
        }
        return;
    }

    log::info!(
        "Starting security scan {} on {}",
        scan_id,
        project_root.display()
    );

    // Shown as live in the UI while opengrep runs.
    let _ = db.update_security_scan_status(scan_id, "RUNNING", None, None);

    let run = tokio::time::timeout(SCAN_TIMEOUT, run_opengrep(opengrep_bin, project_root));
    let output = tokio::select! {
        result = run => result,
        _ = wait_for_cancel(scan_id) => {
            let _ = db.update_security_scan_status(scan_id, "CANCELLED", None, None);
            return;
        }
    };
    let output = match output {
        Ok(result) => result,
        Err(_) => {
            let msg = format!("Security scan timed out after {} minutes", SCAN_TIMEOUT.as_secs() / 60);
            log::error!("{}", msg);
            let _ = db.update_security_scan_status(scan_id, "FAILED", None, Some(&msg));
            return;
        }
    };

    let (stdout, stderr) = match output {
        Ok(o) => o,
        Err(msg) => {
            log::error!("{}", msg);
            let _ = db.update_security_scan_status(scan_id, "FAILED", None, Some(&msg));
            return;
        }
    };

    if is_cancelled(scan_id) {
        let _ = db.update_security_scan_status(scan_id, "CANCELLED", None, None);
        return;
    }

    // opengrep exits non-zero when findings are present — that is expected.
    // Only treat it as an error when stdout is empty (no JSON produced).
    let stdout = String::from_utf8_lossy(&stdout);
    if stdout.trim().is_empty() {
        let stderr = String::from_utf8_lossy(&stderr);
        let msg = format!("opengrep produced no output: {}", stderr.trim());
        log::error!("{}", msg);
        let _ = db.update_security_scan_status(scan_id, "FAILED", None, Some(&msg));
        return;
    }

    let run: OpengrepRun = match serde_json::from_str(&stdout) {
        Ok(r) => r,
        Err(e) => {
            let msg = format!("Failed to parse opengrep JSON: {}", e);
            log::error!("{}", msg);
            let _ = db.update_security_scan_status(scan_id, "FAILED", None, Some(&msg));
            return;
        }
    };

    if !run.errors.is_empty() {
        for err in &run.errors {
            log::warn!("opengrep error: {}", err.message);
        }
    }

    let findings = map_findings(scan_id, project_id, &run);
    let finding_count = findings.len() as i64;

    if let Err(e) = db.bulk_insert_security_findings(&findings) {
        let msg = format!("Failed to save findings: {}", e);
        log::error!("{}", msg);
        let _ = db.update_security_scan_status(scan_id, "FAILED", None, Some(&msg));
        return;
    }

    if let Err(e) =
        db.update_security_scan_status(scan_id, "COMPLETED", Some(finding_count), None)
    {
        log::error!("Failed to mark scan {} complete: {}", scan_id, e);
    }

    log::info!(
        "Security scan {} completed: {} findings",
        scan_id,
        finding_count
    );
}

pub fn map_findings(scan_id: &str, project_id: &str, run: &OpengrepRun) -> Vec<NewFinding> {
    run.results
        .iter()
        .map(|f: &RawFinding| NewFinding {
            id: Uuid::new_v4().to_string(),
            scan_id: scan_id.to_string(),
            project_id: project_id.to_string(),
            severity: normalize_severity(f.extra.severity.as_deref()).to_string(),
            rule_id: f.check_id.clone(),
            file_path: f.path.clone(),
            start_line: f.start.line,
            end_line: f.end.line,
            message: f.extra.message.clone(),
            snippet: f.extra.lines.clone(),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run_with_one(severity: Option<&str>) -> OpengrepRun {
        let json = format!(
            r#"{{
              "results": [{{
                "check_id": "r.x",
                "path": "p.ts",
                "start": {{ "line": 1, "col": 1 }},
                "end":   {{ "line": 2, "col": 1 }},
                "extra": {{ "message": "m", "severity": {}, "lines": "L" }}
              }}],
              "errors": []
            }}"#,
            severity
                .map(|s| format!(r#""{s}""#))
                .unwrap_or_else(|| "null".into())
        );
        serde_json::from_str(&json).unwrap()
    }

    #[test]
    fn maps_one_finding() {
        let run = run_with_one(Some("ERROR"));
        let rows = map_findings("scan1", "p1", &run);
        assert_eq!(rows.len(), 1);
        let r = &rows[0];
        assert_eq!(r.scan_id, "scan1");
        assert_eq!(r.project_id, "p1");
        assert_eq!(r.severity, "ERROR");
        assert_eq!(r.rule_id, "r.x");
        assert_eq!(r.start_line, 1);
        assert_eq!(r.end_line, 2);
        assert_eq!(r.snippet.as_deref(), Some("L"));
    }

    #[test]
    fn unknown_severity_defaults_to_info() {
        let run = run_with_one(Some("nonsense"));
        let rows = map_findings("s", "p", &run);
        assert_eq!(rows[0].severity, "INFO");
    }

    #[test]
    fn missing_severity_defaults_to_info() {
        let run = run_with_one(None);
        let rows = map_findings("s", "p", &run);
        assert_eq!(rows[0].severity, "INFO");
    }
}
