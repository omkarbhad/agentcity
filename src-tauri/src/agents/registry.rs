//! Agent profile registry & PC auto-discovery (`agents.profiles.*`, `agents.discover`).

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use crate::agents::providers::{
    aider, amp, antigravity, claude, codex, copilot, cursor, custom, dropfolder, gemini_cli,
    goose, open_readonly_sqlite, opencode, paths_overlap, t3code, vscode_ext, zed,
};
use crate::agents::types::{
    builtin_profiles, is_builtin_agent_id, supports_hook_install, AgentProfile, AgentSourceKind,
    DiscoveredAgent,
};
use crate::analysis::Database;

/// Returns the merged agent profile list:
/// 1. All 14 built-in profiles (with `enabled`/display overrides from SQLite `agent_profiles`)
/// 2. User-defined custom profiles persisted in SQLite `agent_profiles`
/// 3. Any additional agent IDs found in the drop folder (`~/.agentcity/trails/<agent-id>/`)
pub fn merged_profiles(db: &Database) -> Vec<AgentProfile> {
    let saved: HashMap<String, AgentProfile> = db
        .list_agent_profiles()
        .unwrap_or_default()
        .into_iter()
        .map(AgentProfile::from_record)
        .map(|p| (p.id.clone(), p))
        .collect();

    let mut out = Vec::new();
    let mut seen = HashSet::new();

    // 1. Built-ins (preserving catalog order, applying persisted enabled/color/name overrides)
    for mut builtin in builtin_profiles() {
        if let Some(ov) = saved.get(&builtin.id) {
            builtin.enabled = ov.enabled;
            if !ov.name.trim().is_empty() {
                builtin.name = ov.name.clone();
            }
            if !ov.color.trim().is_empty() {
                builtin.color = ov.color.clone();
            }
            if !ov.icon.trim().is_empty() {
                builtin.icon = ov.icon.clone();
            }
            if ov.config.is_object() {
                builtin.config = ov.config.clone();
            }
        }
        seen.insert(builtin.id.clone());
        out.push(builtin);
    }

    // 2. Custom profiles from SQLite (sorted by id for determinism)
    let mut customs: Vec<AgentProfile> = saved
        .into_values()
        .filter(|p| !seen.contains(&p.id))
        .map(|mut p| {
            p.builtin = false;
            p
        })
        .collect();
    customs.sort_by(|a, b| a.name.cmp(&b.name).then_with(|| a.id.cmp(&b.id)));
    for p in customs {
        seen.insert(p.id.clone());
        out.push(p);
    }

    // 3. Auto-discovered drop-folder profiles
    if let Some(trails_dir) = dropfolder::default_trails_dir() {
        for dp in dropfolder::discover_dropfolder_profiles(&trails_dir) {
            if seen.insert(dp.id.clone()) {
                out.push(dp);
            }
        }
    }

    out
}

/// Validates and persists a built-in override or custom `AgentProfile`.
pub fn upsert_profile(db: &Database, mut profile: AgentProfile) -> Result<AgentProfile, String> {
    let id = profile.id.trim().to_string();
    if id.is_empty() || id.len() > 64 {
        return Err("Profile ID must be 1..=64 characters".to_string());
    }
    if !id
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(
            "Profile ID may only contain ASCII letters, digits, hyphens, and underscores"
                .to_string(),
        );
    }
    let name = profile.name.trim().to_string();
    if name.is_empty() {
        return Err("Profile name cannot be empty".to_string());
    }

    profile.id = id;
    profile.name = name;
    if profile.color.trim().is_empty() {
        profile.color = crate::agents::types::color_for_agent_id(&profile.id);
    }
    if profile.icon.trim().is_empty() {
        profile.icon = "robot".to_string();
    }

    if is_builtin_agent_id(&profile.id) {
        profile.builtin = true;
        profile.source_kind = AgentSourceKind::Builtin;
    } else {
        profile.builtin = false;
        match profile.source_kind {
            AgentSourceKind::Regex => {
                let pat = profile.config["pattern"].as_str().unwrap_or_default();
                if pat.trim().is_empty() {
                    return Err("Regex profile requires a non-empty 'pattern'".to_string());
                }
                regex::Regex::new(pat)
                    .map_err(|e| format!("Invalid regular expression in profile: {e}"))?;
            }
            AgentSourceKind::Sqlite => {
                let q = profile.config["query"].as_str().unwrap_or_default();
                if q.trim().is_empty() {
                    return Err("SQLite profile requires a non-empty 'query'".to_string());
                }
            }
            _ => {}
        }
    }

    db.upsert_agent_profile(&profile.to_record())?;
    Ok(profile)
}

/// Deletes a custom agent profile; refuses deleting any built-in agent.
pub fn delete_profile(db: &Database, id: &str) -> Result<(), String> {
    let trimmed = id.trim();
    if is_builtin_agent_id(trimmed) {
        return Err(format!(
            "Cannot delete built-in agent profile '{trimmed}'; disable it instead"
        ));
    }
    db.delete_agent_profile(trimmed)
}

// ── Lightweight PC Discovery Probes (no full transcript parsing) ───────────

fn discover_claude(root: Option<&Path>) -> (Vec<String>, usize, usize) {
    let mut detected = Vec::new();
    let mut total = 0usize;
    let mut project = 0usize;
    let root_folder = root.map(claude::claude_folder_name);

    if let Some(dir) = claude::default_projects_dir() {
        if dir.is_dir() {
            detected.push(dir.to_string_lossy().into_owned());
            if let Ok(entries) = fs::read_dir(&dir) {
                for entry in entries.flatten() {
                    let folder = entry.path();
                    if !folder.is_dir() {
                        continue;
                    }
                    let name = entry.file_name().to_string_lossy().into_owned();
                    let matches = root_folder
                        .as_deref()
                        .is_some_and(|rf| rf.starts_with(&name) || name.starts_with(rf));
                    if let Ok(files) = fs::read_dir(&folder) {
                        let count = files
                            .flatten()
                            .filter(|f| f.path().extension().is_some_and(|e| e == "jsonl"))
                            .count();
                        total += count;
                        if matches {
                            project += count;
                        }
                    }
                }
            }
        }
    }
    (detected, total, project)
}

fn discover_codex(root: Option<&Path>) -> (Vec<String>, usize, usize) {
    let mut detected = Vec::new();
    let mut total = 0usize;
    let mut project = 0usize;

    fn walk_count(dir: &Path, depth: usize, root: Option<&Path>, total: &mut usize, proj: &mut usize) {
        let Ok(entries) = fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            let p = entry.path();
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            if meta.is_dir() && depth > 0 {
                walk_count(&p, depth - 1, root, total, proj);
            } else if meta.is_file() && p.extension().is_some_and(|e| e == "jsonl") {
                *total += 1;
                if let (Some(r), Some(cwd)) = (root, codex::codex_cwd(&p)) {
                    if paths_overlap(&cwd, r) {
                        *proj += 1;
                    }
                }
            }
        }
    }

    if let Some(dir) = codex::default_sessions_dir() {
        if dir.is_dir() {
            detected.push(dir.to_string_lossy().into_owned());
            walk_count(&dir, 3, root, &mut total, &mut project);
        }
    }
    (detected, total, project)
}

fn discover_opencode(root: Option<&Path>) -> (Vec<String>, usize, usize) {
    let mut detected = Vec::new();
    let mut total = 0usize;
    let mut project = 0usize;

    for db_path in opencode::default_db_paths() {
        if !db_path.is_file() {
            continue;
        }
        detected.push(db_path.to_string_lossy().into_owned());
        if let Some(conn) = open_readonly_sqlite(&db_path) {
            if let Ok(mut stmt) = conn.prepare(
                "SELECT COALESCE(NULLIF(s.directory, ''), p.worktree, '')
                   FROM session s
              LEFT JOIN project p ON s.project_id = p.id",
            ) {
                if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
                    for dir_str in rows.flatten() {
                        total += 1;
                        if let Some(r) = root {
                            if !dir_str.is_empty() && paths_overlap(Path::new(&dir_str), r) {
                                project += 1;
                            }
                        }
                    }
                }
            }
        }
        break;
    }
    (detected, total, project)
}

fn discover_antigravity(root: Option<&Path>) -> (Vec<String>, usize, usize) {
    let mut detected = Vec::new();
    let mut total = 0usize;
    let mut project = 0usize;
    let root_str = root.map(|r| r.to_string_lossy().into_owned());

    if let Some(dir) = antigravity::default_brain_dir() {
        if dir.is_dir() {
            detected.push(dir.to_string_lossy().into_owned());
            if let Ok(entries) = fs::read_dir(&dir) {
                for entry in entries.flatten() {
                    let transcript = entry
                        .path()
                        .join(".system_generated")
                        .join("logs")
                        .join("transcript.jsonl");
                    if !transcript.is_file() {
                        continue;
                    }
                    total += 1;
                    if let Some(ref rs) = root_str {
                        // Light header check (first 8 KiB) without reading full transcript.
                        if let Ok(mut f) = fs::File::open(&transcript) {
                            use std::io::Read;
                            let mut buf = vec![0u8; 8192];
                            if let Ok(n) = f.read(&mut buf) {
                                if String::from_utf8_lossy(&buf[..n]).contains(rs.as_str()) {
                                    project += 1;
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    (detected, total, project)
}

fn discover_gemini_cli(root: Option<&Path>) -> (Vec<String>, usize, usize) {
    let mut detected = Vec::new();
    let mut total = 0usize;
    let mut project = 0usize;

    if let Some(dir) = gemini_cli::default_tmp_dir() {
        if dir.is_dir() {
            detected.push(dir.to_string_lossy().into_owned());
            if let Ok(workspaces) = fs::read_dir(&dir) {
                for ws in workspaces.flatten() {
                    let ws_dir = ws.path();
                    if !ws_dir.is_dir() {
                        continue;
                    }
                    let ws_cwd = fs::read_to_string(ws_dir.join(".project_root"))
                        .ok()
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty())
                        .map(PathBuf::from);
                    let matches = match (root, ws_cwd.as_deref()) {
                        (Some(r), Some(c)) => paths_overlap(c, r),
                        _ => false,
                    };
                    let chats_dir = ws_dir.join("chats");
                    let scan_dir = if chats_dir.is_dir() { chats_dir } else { ws_dir };
                    if let Ok(files) = fs::read_dir(&scan_dir) {
                        let count = files
                            .flatten()
                            .filter(|f| {
                                f.path()
                                    .extension()
                                    .is_some_and(|e| e == "json" || e == "jsonl")
                            })
                            .count();
                        total += count;
                        if matches {
                            project += count;
                        }
                    }
                }
            }
        }
    }
    (detected, total, project)
}

/// Probes the built-in PC coding agents without parsing full transcripts.
pub fn discover_pc_agents(db: &Database, root: Option<&Path>) -> Vec<DiscoveredAgent> {
    let profiles: HashMap<String, AgentProfile> = merged_profiles(db)
        .into_iter()
        .map(|p| (p.id.clone(), p))
        .collect();

    let mut results = Vec::new();
    for builtin in builtin_profiles() {
        let (detected_paths, total_sessions, project_sessions) = match builtin.id.as_str() {
            "claude" => discover_claude(root),
            "codex" => discover_codex(root),
            "cursor" => cursor::discover(root),
            "opencode" => discover_opencode(root),
            "antigravity" => discover_antigravity(root),
            "gemini-cli" => discover_gemini_cli(root),
            "cline" => vscode_ext::discover_cline(root),
            "roo-code" => vscode_ext::discover_roo(root),
            "windsurf" => vscode_ext::discover_windsurf(root),
            "copilot" => copilot::discover(root),
            "aider" => aider::discover(root),
            "goose" => goose::discover(root),
            "amp" => amp::discover(root),
            "zed" => zed::discover(root),
            t3code::APP_ID => t3code::discover(root),
            _ => (Vec::new(), 0, 0),
        };

        let enabled = profiles
            .get(&builtin.id)
            .map(|p| p.enabled)
            .unwrap_or(true);

        results.push(DiscoveredAgent {
            detected: !detected_paths.is_empty(),
            enabled,
            detected_paths,
            total_sessions,
            project_sessions,
            supports_hook_install: supports_hook_install(&builtin.id),
            id: builtin.id,
            name: builtin.name,
        });
    }

    results
}

/// Collects existing filesystem directories to watch for enabled built-ins, drop folder, and custom profiles.
pub fn watchable_provider_roots(db: &Database) -> Vec<PathBuf> {
    let profiles = merged_profiles(db);
    let mut dirs_out = Vec::new();
    let mut push_existing = |p: PathBuf| {
        let target = if p.is_dir() {
            Some(p)
        } else if p.is_file() {
            p.parent().filter(|d| d.is_dir()).map(Path::to_path_buf)
        } else {
            None
        };
        if let Some(dir) = target {
            if !dirs_out.contains(&dir) {
                dirs_out.push(dir);
            }
        }
    };

    for profile in &profiles {
        if !profile.enabled {
            continue;
        }
        if profile.builtin {
            match profile.id.as_str() {
                "claude" => {
                    if let Some(d) = claude::default_projects_dir() {
                        push_existing(d);
                    }
                }
                "codex" => {
                    if let Some(d) = codex::default_sessions_dir() {
                        push_existing(d);
                    }
                }
                "cursor" => {
                    if let Some(d) = cursor::default_projects_dir() {
                        push_existing(d);
                    }
                    for dbp in cursor::default_state_db_paths() {
                        if dbp.is_file() {
                            push_existing(dbp);
                            break;
                        }
                    }
                }
                "opencode" => {
                    for dbp in opencode::default_db_paths() {
                        if dbp.is_file() {
                            push_existing(dbp);
                            break;
                        }
                    }
                }
                "antigravity" => {
                    if let Some(d) = antigravity::default_brain_dir() {
                        push_existing(d);
                    }
                }
                "gemini-cli" => {
                    if let Some(d) = gemini_cli::default_tmp_dir() {
                        push_existing(d);
                    }
                }
                "cline" => {
                    for d in vscode_ext::default_cline_tasks_dirs() {
                        push_existing(d);
                    }
                }
                "roo-code" => {
                    for d in vscode_ext::default_roo_tasks_dirs() {
                        push_existing(d);
                    }
                }
                "windsurf" => {
                    for d in vscode_ext::default_windsurf_storage_dirs() {
                        push_existing(d);
                    }
                }
                "copilot" => {
                    if let Some(d) = copilot::default_session_state_dir() {
                        push_existing(d);
                    }
                }
                "goose" => {
                    for dbp in goose::default_db_paths() {
                        if dbp.is_file() {
                            push_existing(dbp);
                            break;
                        }
                    }
                }
                "amp" => {
                    if let Some(d) = amp::default_threads_dir() {
                        push_existing(d);
                    }
                }
                "zed" => {
                    for dbp in zed::default_db_paths() {
                        if dbp.is_file() {
                            push_existing(dbp);
                            break;
                        }
                    }
                }
                _ => {}
            }
        } else if let Some(d) = custom::watch_root_for_profile(profile) {
            push_existing(d);
        }
    }

    if let Some(trails) = dropfolder::default_trails_dir() {
        push_existing(trails);
    }

    dirs_out
}
