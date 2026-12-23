//! Drop-folder provider (`~/.agentcity/trails/<agent-id>/<session-id>.jsonl`).
//!
//! Any external script, hook, or custom agent can append JSONL `AgentEvent` lines
//! carrying a `cwd` or absolute `filePath`. Each line is matched to the local project
//! whose canonical root is the **longest prefix** of the path; unmatched lines are skipped.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::agents::providers::{
    canonicalize_best_effort, file_idle_duration, push_file_session_poll, read_incremental_lines,
    redact_and_cap_summary, relative_to_root, session_stem, ProviderPollOutput, SESSION_WINDOW,
};
use crate::agents::types::{
    color_for_agent_id, display_name_for_agent_id, is_builtin_agent_id, parse_ts_ms,
    AgentEventKind, AgentProfile, AgentSourceKind,
};
use crate::analysis::db::{AgentCursorRecord, NewAgentEvent};

pub fn default_trails_dir() -> Option<PathBuf> {
    if let Ok(dir) = std::env::var("AGENTCITY_TRAILS_DIR") {
        let trimmed = dir.trim();
        if !trimmed.is_empty() {
            return Some(PathBuf::from(trimmed));
        }
    }
    dirs::home_dir().map(|home| home.join(".agentcity").join("trails"))
}

/// Discovers non-built-in agent IDs present as directories under `~/.agentcity/trails/`.
pub fn discover_dropfolder_profiles(trails_dir: &Path) -> Vec<AgentProfile> {
    let Ok(entries) = fs::read_dir(trails_dir) else {
        return Vec::new();
    };
    let mut ids: Vec<String> = entries
        .flatten()
        .filter(|e| e.path().is_dir())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|id| !id.is_empty() && !id.starts_with('.') && !is_builtin_agent_id(id))
        .collect();
    ids.sort();
    ids.dedup();

    ids.into_iter()
        .map(|id| AgentProfile {
            name: display_name_for_agent_id(&id),
            color: color_for_agent_id(&id),
            icon: "robot".to_string(),
            builtin: false,
            enabled: true,
            source_kind: AgentSourceKind::Dropfolder,
            config: serde_json::json!({}),
            id,
        })
        .collect()
}

/// Picks the project in `projects` whose canonical root is the longest prefix of `target`.
pub fn match_project_longest_prefix<'a>(
    projects: &'a [(String, PathBuf)],
    target: &Path,
) -> Option<&'a (String, PathBuf)> {
    let canon_target = canonicalize_best_effort(target);
    projects
        .iter()
        .filter_map(|entry| {
            let canon_root = canonicalize_best_effort(&entry.1);
            if canon_target.starts_with(&canon_root) {
                let depth = canon_root.components().count();
                let len = canon_root.as_os_str().len();
                Some(((depth, len), entry))
            } else {
                None
            }
        })
        .max_by_key(|(rank, _)| *rank)
        .map(|(_, entry)| entry)
}

fn parse_dropfolder_line(
    line: &str,
    current_project_id: &str,
    all_projects: &[(String, PathBuf)],
    fallback_ts_ms: i64,
) -> Option<(NewAgentEvent, Option<String>)> {
    let record = serde_json::from_str::<Value>(line).ok()?;

    let raw_file_path = record["filePath"]
        .as_str()
        .or_else(|| record["file_path"].as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let raw_cwd = record["cwd"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let target_path: PathBuf = match (raw_file_path, raw_cwd) {
        (Some(fp), Some(cwd)) => {
            let p = Path::new(fp);
            if p.is_absolute() {
                p.to_path_buf()
            } else {
                Path::new(cwd).join(p)
            }
        }
        (Some(fp), None) => {
            let p = Path::new(fp);
            if p.is_absolute() {
                p.to_path_buf()
            } else {
                return None;
            }
        }
        (None, Some(cwd)) => {
            let p = Path::new(cwd);
            if p.is_absolute() {
                p.to_path_buf()
            } else {
                return None;
            }
        }
        (None, None) => return None,
    };

    let (matched_pid, matched_root) = match_project_longest_prefix(all_projects, &target_path)?;
    if matched_pid != current_project_id {
        return None;
    }

    let rel_file_path = raw_file_path.and_then(|fp| {
        relative_to_root(matched_root, fp, raw_cwd.map(Path::new))
    });

    let ts_ms = record["tsMs"]
        .as_i64()
        .or_else(|| record["ts_ms"].as_i64())
        .or_else(|| record["at"].as_str().and_then(parse_ts_ms))
        .or_else(|| record["timestamp"].as_str().and_then(parse_ts_ms))
        .unwrap_or(fallback_ts_ms);

    let kind = record["kind"]
        .as_str()
        .map(AgentEventKind::from_str_lossy)
        .unwrap_or(AgentEventKind::Read);

    let tool_name = record["toolName"]
        .as_str()
        .or_else(|| record["tool_name"].as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("custom")
        .to_string();

    let summary = record["summary"]
        .as_str()
        .map(redact_and_cap_summary)
        .filter(|s| !s.is_empty());

    let lines_added = record["linesAdded"]
        .as_i64()
        .or_else(|| record["lines_added"].as_i64());
    let lines_removed = record["linesRemoved"]
        .as_i64()
        .or_else(|| record["lines_removed"].as_i64());

    let parent_ext = record["parentSessionId"]
        .as_str()
        .or_else(|| record["parent_session_id"].as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    Some((
        NewAgentEvent {
            ts_ms,
            kind: kind.as_str().to_string(),
            file_path: rel_file_path,
            tool_name,
            summary,
            lines_added,
            lines_removed,
        },
        parent_ext,
    ))
}

pub fn poll_dropfolder_dir(
    trails_dir: &Path,
    project_id: Option<&str>,
    root: &Path,
    all_projects: &[(String, PathBuf)],
    cursors: &HashMap<String, AgentCursorRecord>,
    now_ms: i64,
    enforce_window: bool,
) -> ProviderPollOutput {
    let mut output = ProviderPollOutput::default();
    let Ok(agent_dirs) = fs::read_dir(trails_dir) else {
        return output;
    };

    let current_pid = project_id.unwrap_or("ephemeral");
    let mut projects_list: Vec<(String, PathBuf)> = all_projects.to_vec();
    if !projects_list.iter().any(|(pid, _)| pid == current_pid) {
        projects_list.push((current_pid.to_string(), canonicalize_best_effort(root)));
    }

    for agent_entry in agent_dirs.flatten() {
        let agent_dir = agent_entry.path();
        if !agent_dir.is_dir() {
            continue;
        }
        let agent_id = agent_entry.file_name().to_string_lossy().into_owned();
        if agent_id.is_empty() || agent_id.starts_with('.') {
            continue;
        }

        let Ok(files) = fs::read_dir(&agent_dir) else {
            continue;
        };
        for file_entry in files.flatten() {
            let path = file_entry.path();
            let Ok(meta) = file_entry.metadata() else {
                continue;
            };
            if !meta.is_file() || !path.extension().is_some_and(|e| e == "jsonl") {
                continue;
            }
            if enforce_window && file_idle_duration(&meta) > SESSION_WINDOW {
                continue;
            }

            let key = path.to_string_lossy().into_owned();
            let Some(read) = read_incremental_lines(&path, cursors.get(&key)) else {
                continue;
            };
            if !read.reset && read.lines.is_empty() && !read.cursor_dirty {
                continue;
            }

            let mut events = Vec::new();
            let mut parent_ext: Option<String> = None;
            for line in &read.lines {
                if let Some((ev, parent)) =
                    parse_dropfolder_line(line, current_pid, &projects_list, read.mtime_ms)
                {
                    if parent_ext.is_none() {
                        parent_ext = parent;
                    }
                    events.push(ev);
                }
            }

            if events.is_empty() && !read.reset {
                // Still save cursor for this project if the file has complete lines so we don't rescan them.
                if let Some(pid) = project_id {
                    if read.cursor_dirty {
                        output.writes.push(crate::analysis::db::AgentPollWrite {
                            reset_session_ids: Vec::new(),
                            sessions: Vec::new(),
                            new_events: Vec::new(),
                            cursor: Some(AgentCursorRecord {
                                project_id: pid.to_string(),
                                source_path: key,
                                agent_id: agent_id.clone(),
                                byte_offset: read.new_offset,
                                last_rowid: 0,
                                file_size: read.file_size,
                                file_id: read.file_id.clone(),
                                mtime_ms: read.mtime_ms,
                                turn: None,
                            }),
                        });
                    }
                }
                continue;
            }

            push_file_session_poll(
                &mut output,
                project_id,
                &agent_id,
                &session_stem(&path),
                parent_ext.as_deref(),
                &path,
                &read,
                events,
                now_ms,
            );
        }
    }

    output
}

pub fn poll_default(
    project_id: Option<&str>,
    root: &Path,
    all_projects: &[(String, PathBuf)],
    cursors: &HashMap<String, AgentCursorRecord>,
    now_ms: i64,
) -> ProviderPollOutput {
    let Some(dir) = default_trails_dir() else {
        return ProviderPollOutput::default();
    };
    poll_dropfolder_dir(&dir, project_id, root, all_projects, cursors, now_ms, true)
}
