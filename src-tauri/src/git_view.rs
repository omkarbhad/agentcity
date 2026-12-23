//! The Git sidebar of a local project: its repositories, their changes,
//! history and patches, and staging and committing.
//!
//! Reading runs `git` with the repository's hooks, file watcher and diff
//! programs switched off; content filters such as Git LFS still run. Only
//! `commit` runs hooks, because the person asked for that commit. Nothing here
//! discards work, rewrites history or talks to a remote.

use crate::analysis::pipeline::process;
use crate::{files, git_command};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;

const MAX_REPOS: usize = 24;
const MAX_REPO_DEPTH: usize = 3;
const MAX_CHANGES: usize = 2_000;
const MAX_BRANCHES: usize = 300;
const MAX_LOG_PAGE: usize = 500;
const MAX_PATCH_BYTES: u64 = 2 * 1024 * 1024;
const MAX_MESSAGE_BYTES: usize = 64 * 1024;

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    /// The checked-out branch; `None` when a commit is checked out directly.
    branch: Option<String>,
    /// The checked-out commit; `None` before the first one.
    head: Option<String>,
    upstream: Option<String>,
    ahead: u32,
    behind: u32,
    branches: Vec<Branch>,
    changes: Vec<Change>,
    /// Changes in total; `changes` stops at a limit.
    total_changes: usize,
    /// Differs whenever any branch or tag moves, so the history can be reloaded.
    refs_key: String,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Branch {
    /// Full name, such as `refs/heads/main`.
    id: String,
    name: String,
    remote: bool,
}

/// One changed file. A file with staged and unstaged edits appears twice.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    path: String,
    old_path: Option<String>,
    /// Git's letter: M, A, D, R, C, T, U (conflict) or ? (new).
    status: char,
    staged: bool,
    additions: Option<u32>,
    deletions: Option<u32>,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LogPage {
    commits: Vec<LogCommit>,
    more: bool,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LogCommit {
    sha: String,
    parents: Vec<String>,
    author: String,
    date: String,
    subject: String,
    refs: Vec<RefLabel>,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct RefLabel {
    kind: RefKind,
    name: String,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum RefKind {
    /// The branch that is checked out, or `HEAD` itself.
    Head,
    Branch,
    Remote,
    Tag,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CommitDetail {
    sha: String,
    parents: Vec<String>,
    author: String,
    date: String,
    message: String,
    files: Vec<Change>,
    total_files: usize,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Patch {
    text: String,
    /// The patch was longer than the limit and stops early.
    truncated: bool,
}

/// Which two versions a patch compares.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum PatchSource {
    Commit { sha: String },
    Staged,
    Unstaged,
}

/// Folders of a project that are git repositories, the project itself first,
/// as paths inside the project (`""` is the project folder).
pub fn repos(root: &Path) -> Vec<String> {
    let mut found = Vec::new();
    let mut level = vec![(root.to_path_buf(), String::new())];
    for _ in 0..=MAX_REPO_DEPTH {
        let mut next = Vec::new();
        for (dir, name) in level {
            if dir.join(".git").exists() {
                found.push(name.clone());
            }
            let Ok(entries) = std::fs::read_dir(&dir) else {
                continue;
            };
            for entry in entries.flatten() {
                let leaf = entry.file_name().to_string_lossy().into_owned();
                let is_dir = entry.file_type().is_ok_and(|kind| kind.is_dir());
                if !is_dir
                    || leaf.starts_with('.')
                    || crate::STATUS_SCAN_SKIP.contains(&leaf.as_str())
                {
                    continue;
                }
                let child = if name.is_empty() {
                    leaf
                } else {
                    format!("{name}/{leaf}")
                };
                next.push((entry.path(), child));
            }
        }
        next.sort_by(|a, b| a.1.cmp(&b.1));
        level = next;
    }
    found.truncate(MAX_REPOS);
    found
}

/// The repository at `dir` inside a project.
pub fn repo_dir(root: &Path, dir: &str) -> Result<PathBuf, String> {
    let path = if dir.is_empty() {
        root.to_path_buf()
    } else {
        files::resolve_in_root(root, dir)?
    };
    if path.join(".git").exists() {
        Ok(path)
    } else {
        Err("This folder is not a Git repository.".to_string())
    }
}

pub async fn overview(repo: &Path) -> Result<Overview, String> {
    let status = read(
        repo,
        &[
            "status",
            "--porcelain=v2",
            "--branch",
            "--untracked-files=all",
            "-z",
        ],
    );
    let refs = read(
        repo,
        &[
            "for-each-ref",
            "--sort=-committerdate",
            "--format=%(refname) %(objectname)",
        ],
    );
    let staged = read(
        repo,
        &[
            "diff",
            "--cached",
            "--numstat",
            "-M",
            "-z",
            "--no-ext-diff",
            "--no-textconv",
        ],
    );
    let unstaged = read(
        repo,
        &["diff", "--numstat", "-z", "--no-ext-diff", "--no-textconv"],
    );
    let (status, refs, staged, unstaged) = tokio::try_join!(status, refs, staged, unstaged)?;

    let mut overview = parse_status(&status);
    let counts = [parse_numstat(&unstaged), parse_numstat(&staged)];
    for change in &mut overview.changes {
        if let Some(&(additions, deletions)) = counts[usize::from(change.staged)].get(&change.path)
        {
            (change.additions, change.deletions) = (additions, deletions);
        }
    }

    let mut hasher = DefaultHasher::new();
    refs.hash(&mut hasher);
    overview.head.hash(&mut hasher);
    overview.refs_key = format!("{:x}", hasher.finish());
    overview.branches = String::from_utf8_lossy(&refs)
        .lines()
        .filter_map(|line| line.split(' ').next())
        .filter_map(|id| {
            let (name, remote) = match id.strip_prefix("refs/heads/") {
                Some(name) => (name, false),
                None => (id.strip_prefix("refs/remotes/")?, true),
            };
            (!name.ends_with("/HEAD")).then(|| Branch {
                id: id.to_string(),
                name: name.to_string(),
                remote,
            })
        })
        .take(MAX_BRANCHES)
        .collect();
    Ok(overview)
}

/// Commits, newest first and always before their parents. `reference` is a
/// full ref name; `None` means every branch and tag.
pub async fn log(
    repo: &Path,
    reference: Option<&str>,
    skip: usize,
    limit: usize,
) -> Result<LogPage, String> {
    let limit = limit.clamp(1, MAX_LOG_PAGE);
    let (count, skip) = (
        format!("--max-count={}", limit + 1),
        format!("--skip={skip}"),
    );
    let mut args = vec![
        "log",
        "--date-order",
        "--decorate=full",
        "--format=%H%x1f%P%x1f%an%x1f%aI%x1f%D%x1f%s",
        "-z",
        &count,
        &skip,
    ];
    match reference {
        Some(name) if is_full_ref(name) => args.push(name),
        Some(name) => return Err(format!("Unknown branch: {name}")),
        None => {
            args.extend(["--branches", "--remotes", "--tags"]);
            if read(repo, &["rev-parse", "--verify", "--quiet", "HEAD"])
                .await
                .is_ok()
            {
                args.push("HEAD");
            }
        }
    }
    args.push("--");

    let output = read(repo, &args).await?;
    let mut commits: Vec<LogCommit> = records(&output)
        .filter_map(|record| {
            let mut fields = record.splitn(6, '\x1f');
            Some(LogCommit {
                sha: fields.next()?.to_string(),
                parents: words(fields.next()?),
                author: fields.next()?.to_string(),
                date: fields.next()?.to_string(),
                refs: parse_refs(fields.next()?),
                subject: fields.next()?.to_string(),
            })
        })
        .collect();
    let more = commits.len() > limit;
    commits.truncate(limit);
    Ok(LogPage { commits, more })
}

pub async fn commit_detail(repo: &Path, sha: &str) -> Result<CommitDetail, String> {
    check_sha(sha)?;
    let output = read(
        repo,
        &[
            "show",
            "--no-patch",
            "--format=%H%x1f%P%x1f%an%x1f%aI%x1f%B",
            sha,
            "--",
        ],
    )
    .await?;
    let text = String::from_utf8_lossy(&output);
    let mut fields = text.splitn(5, '\x1f');
    let mut field = || fields.next().unwrap_or_default().trim().to_string();
    let (sha, parents, author, date, message) =
        (field(), words(&field()), field(), field(), field());

    let range = commit_range(&sha, &parents);
    let names = compare(repo, &range, &["--name-status", "-z"]);
    let counts = compare(repo, &range, &["--numstat", "-z"]);
    let (names, counts) = tokio::join!(names, counts);
    // Counting needs both versions of each file, which a partial clone may lack.
    let (mut files, counts) = (
        parse_name_status(&names?),
        parse_numstat(&counts.unwrap_or_default()),
    );
    let total_files = files.len();
    files.truncate(MAX_CHANGES);
    for file in &mut files {
        (file.additions, file.deletions) = counts.get(&file.path).copied().unwrap_or_default();
    }
    Ok(CommitDetail {
        sha,
        parents,
        author,
        date,
        message,
        files,
        total_files,
    })
}

/// A unified diff of one file, or of everything when `paths` is empty. A
/// renamed file needs both its names, or it reads as one new file.
pub async fn patch(repo: &Path, source: &PatchSource, paths: &[String]) -> Result<Patch, String> {
    check_paths(paths)?;
    let mut args: Vec<String> = match source {
        PatchSource::Commit { sha } => {
            check_sha(sha)?;
            let parents = read(repo, &["show", "--no-patch", "--format=%P", sha, "--"]).await?;
            let parents = words(&String::from_utf8_lossy(&parents));
            let mut args = vec!["diff-tree".to_string(), "-p".to_string()];
            args.extend(commit_range(sha, &parents));
            args
        }
        PatchSource::Staged => vec!["diff".into(), "--cached".into(), "-M".into()],
        // `--ours` only matters for a file with conflicts, which has no plain diff.
        PatchSource::Unstaged => vec!["diff".into(), "--ours".into()],
    };
    args.extend(["--no-color", "--no-ext-diff", "--no-textconv", "--"].map(String::from));
    args.extend(paths.iter().cloned());
    let patch = read_patch(repo, &args).await?;

    // Git leaves files it does not track out of a diff; show those as new.
    if let (true, PatchSource::Unstaged, [path]) = (patch.text.is_empty(), source, paths) {
        let untracked = read(
            repo,
            &[
                "ls-files",
                "--others",
                "--exclude-standard",
                "-z",
                "--",
                path,
            ],
        )
        .await?;
        if records(&untracked).any(|name| name == *path) {
            let args = [
                "diff",
                "--no-index",
                "--no-color",
                "--no-ext-diff",
                "--no-textconv",
                "--",
                "/dev/null",
                path,
            ];
            return read_patch(repo, &args.map(String::from)).await;
        }
    }
    Ok(patch)
}

/// Stage files. `None` stages everything except files with conflicts, because
/// staging one settles it, and repositories inside this one.
pub async fn stage(repo: &Path, paths: Option<&[String]>) -> Result<(), String> {
    // Without its filter a file would be staged as it is, not as the project wants it
    if let Some((key, _)) = process::own_filters(repo).first() {
        return Err(format!("This project changes files with a program of its own ({key}). Stage them in a terminal if you trust it."));
    }
    if paths.is_some() {
        return change_index(repo, &["add", "--all"], paths).await;
    }
    // `git add` settles conflicts even in files it is told to exclude, so name
    // each file to stage.
    let changed = read(
        repo,
        &[
            "ls-files",
            "--modified",
            "--deleted",
            "--others",
            "--exclude-standard",
            "-z",
        ],
    );
    let conflicts = read(repo, &["diff", "--name-only", "--diff-filter=U", "-z"]);
    let (changed, conflicts) = tokio::try_join!(changed, conflicts)?;
    let conflicts: HashSet<&[u8]> = conflicts.split(|byte| *byte == 0).collect();
    let mut files: Vec<&[u8]> = changed
        .split(|byte| *byte == 0)
        // A repository inside this one is listed as a folder.
        .filter(|path| !path.is_empty() && !path.ends_with(b"/") && !conflicts.contains(path))
        .collect();
    // Puts a deleted file before the files of a folder that took its place.
    files.sort_unstable();
    let mut command = git_command(repo);
    command.args([
        "update-index",
        "--add",
        "--remove",
        "--replace",
        "-z",
        "--stdin",
    ]);
    run(command, Some(&files.join(&0))).await.map(drop)
}

/// Take files out of the next commit, leaving them as they are on disk.
pub async fn unstage(repo: &Path, paths: Option<&[String]>) -> Result<(), String> {
    let has_commit = read(repo, &["rev-parse", "--verify", "--quiet", "HEAD"])
        .await
        .is_ok();
    let args: &[&str] = if has_commit {
        &["restore", "--staged"]
    } else {
        &["rm", "--cached", "-r", "--quiet"]
    };
    change_index(repo, args, paths).await
}

/// Commit what is staged, with the repository's own hooks.
pub async fn commit(repo: &Path, message: &str) -> Result<(), String> {
    let message = message.trim();
    if message.is_empty() {
        return Err("Write a commit message first.".to_string());
    }
    if message.len() > MAX_MESSAGE_BYTES {
        return Err("The commit message is too long.".to_string());
    }
    let mut command = process::command("git");
    command
        .current_dir(repo)
        // Hooks call the person's own tools, such as node.
        .env("PATH", process::tool_path())
        .args(["commit", "--quiet", "--file=-"])
        .env("GIT_EDITOR", "true")
        .env("GIT_TERMINAL_PROMPT", "0");
    run(command, Some(message.as_bytes())).await.map(drop)
}

async fn change_index(repo: &Path, args: &[&str], paths: Option<&[String]>) -> Result<(), String> {
    let mut command = git_command(repo);
    command.arg("--literal-pathspecs").args(args);
    let input = match paths {
        Some([]) => return Ok(()),
        Some(paths) => {
            check_paths(paths)?;
            command.args(["--pathspec-from-file=-", "--pathspec-file-nul"]);
            paths.join("\0")
        }
        None => {
            command.args(["--", "."]);
            String::new()
        }
    };
    run(command, Some(input.as_bytes())).await.map(drop)
}

/// Output of a `git` command that only reads. It takes no locks, so it never
/// gets in the way of an agent or a terminal using the same repository.
async fn read(repo: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    let mut command = reading(repo);
    command.args(args);
    run(command, None).await
}

fn reading(repo: &Path) -> Command {
    let mut command = git_command(repo);
    command.args([
        "--no-optional-locks",
        "--literal-pathspecs",
        "-c",
        "log.showSignature=false",
    ]);
    command
}

async fn compare(repo: &Path, range: &[String], format: &[&str]) -> Result<Vec<u8>, String> {
    let mut args = vec!["diff-tree"];
    args.extend(format);
    args.extend(range.iter().map(String::as_str));
    read(repo, &args).await
}

/// `diff-tree` arguments that compare a commit with its first parent.
fn commit_range(sha: &str, parents: &[String]) -> Vec<String> {
    let mut args = vec!["-r".to_string(), "-M".to_string()];
    match parents.first() {
        Some(parent) => args.push(parent.clone()),
        None => args.extend(["--root".to_string(), "--no-commit-id".to_string()]),
    }
    args.push(sha.to_string());
    args
}

async fn run(mut command: Command, input: Option<&[u8]>) -> Result<Vec<u8>, String> {
    command
        .stdin(if input.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let mut child = command
        .spawn()
        .map_err(|error| format!("Could not run git: {error}"))?;
    if let (Some(input), Some(mut stdin)) = (input, child.stdin.take()) {
        // Git may finish without reading it all; its own error says why.
        let _ = stdin.write_all(input).await;
    }
    let output = child
        .wait_with_output()
        .await
        .map_err(|error| format!("Could not run git: {error}"))?;
    if output.status.success() {
        return Ok(output.stdout);
    }
    let said =
        [output.stderr, output.stdout].map(|out| String::from_utf8_lossy(&out).trim().to_string());
    let message = said.into_iter().find(|text| !text.is_empty());
    Err(message.unwrap_or_else(|| "Git stopped without saying why.".to_string()))
}

async fn read_patch(repo: &Path, args: &[String]) -> Result<Patch, String> {
    let mut command = reading(repo);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let mut child = command
        .spawn()
        .map_err(|error| format!("Could not run git: {error}"))?;
    let mut bytes = Vec::new();
    if let Some(stdout) = child.stdout.take() {
        let read = stdout
            .take(MAX_PATCH_BYTES + 1)
            .read_to_end(&mut bytes)
            .await;
        read.map_err(|error| format!("Could not read the changes: {error}"))?;
    }
    let truncated = bytes.len() as u64 > MAX_PATCH_BYTES;
    if truncated {
        let _ = child.kill().await;
        let whole_lines = bytes
            .iter()
            .rposition(|byte| *byte == b'\n')
            .map_or(0, |end| end + 1);
        bytes.truncate(whole_lines);
    } else {
        // 1 only says that `--no-index` found a difference.
        let status = child
            .wait()
            .await
            .map_err(|error| format!("Could not run git: {error}"))?;
        if !matches!(status.code(), Some(0 | 1)) {
            return Err(
                "Git could not compare these versions. A partial clone may not have both."
                    .to_string(),
            );
        }
    }
    Ok(Patch {
        text: String::from_utf8_lossy(&bytes).into_owned(),
        truncated,
    })
}

/// The non-empty NUL-separated records of `-z` output.
fn records(bytes: &[u8]) -> impl Iterator<Item = String> + '_ {
    bytes
        .split(|byte| *byte == 0)
        .filter(|record| !record.is_empty())
        .map(|record| String::from_utf8_lossy(record).into_owned())
}

fn words(text: &str) -> Vec<String> {
    text.split_whitespace().map(ToString::to_string).collect()
}

fn parse_status(bytes: &[u8]) -> Overview {
    let mut overview = Overview {
        branch: None,
        head: None,
        upstream: None,
        ahead: 0,
        behind: 0,
        branches: Vec::new(),
        changes: Vec::new(),
        total_changes: 0,
        refs_key: String::new(),
    };
    let mut records = records(bytes);
    while let Some(record) = records.next() {
        let (kind, rest) = record.split_once(' ').unwrap_or((&record, ""));
        match kind {
            "#" => match rest.split_once(' ') {
                Some(("branch.oid", oid)) if oid != "(initial)" => {
                    overview.head = Some(oid.to_string())
                }
                Some(("branch.head", name)) if name != "(detached)" => {
                    overview.branch = Some(name.to_string())
                }
                Some(("branch.upstream", name)) => overview.upstream = Some(name.to_string()),
                Some(("branch.ab", counts)) => {
                    let mut counts = counts.split(' ').map(|n| n[1..].parse().unwrap_or(0));
                    overview.ahead = counts.next().unwrap_or(0);
                    overview.behind = counts.next().unwrap_or(0);
                }
                _ => {}
            },
            "?" => push_change(&mut overview, rest, None, '?', false),
            // Each kind has a fixed number of fields before the path.
            "1" | "2" | "u" => {
                let before_path = match kind {
                    "1" => 7,
                    "2" => 8,
                    _ => 9,
                };
                let Some(path) = rest.splitn(before_path + 1, ' ').nth(before_path) else {
                    continue;
                };
                let old_path = if kind == "2" { records.next() } else { None };
                if kind == "u" {
                    push_change(&mut overview, path, None, 'U', false);
                    continue;
                }
                let mut letters = rest.chars();
                for staged in [true, false] {
                    let letter = letters.next().unwrap_or('.');
                    if letter != '.' {
                        let old_path = old_path.clone().filter(|_| matches!(letter, 'R' | 'C'));
                        push_change(&mut overview, path, old_path, letter, staged);
                    }
                }
            }
            _ => {}
        }
    }
    overview
}

fn push_change(
    overview: &mut Overview,
    path: &str,
    old_path: Option<String>,
    status: char,
    staged: bool,
) {
    overview.total_changes += 1;
    if overview.changes.len() < MAX_CHANGES {
        overview
            .changes
            .push(change(path, old_path, status, staged));
    }
}

fn change(path: &str, old_path: Option<String>, status: char, staged: bool) -> Change {
    Change {
        path: path.to_string(),
        old_path,
        status,
        staged,
        additions: None,
        deletions: None,
    }
}

type LineCounts = (Option<u32>, Option<u32>);

/// Added and removed lines per file; binary files have none.
fn parse_numstat(bytes: &[u8]) -> HashMap<String, LineCounts> {
    let mut counts = HashMap::new();
    let mut records = records(bytes);
    while let Some(record) = records.next() {
        let mut fields = record.splitn(3, '\t');
        let (additions, deletions) = (fields.next(), fields.next());
        // A rename leaves the path empty and puts the old and new names in their own records.
        let path = match fields.next() {
            Some("") => records.nth(1),
            path => path.map(ToString::to_string),
        };
        if let Some(path) = path {
            let number = |field: Option<&str>| field.and_then(|text| text.parse().ok());
            counts.insert(path, (number(additions), number(deletions)));
        }
    }
    counts
}

fn parse_name_status(bytes: &[u8]) -> Vec<Change> {
    let mut files = Vec::new();
    let mut records = records(bytes);
    while let (Some(status), Some(path)) = (records.next(), records.next()) {
        let letter = status.chars().next().unwrap_or('M');
        if matches!(letter, 'R' | 'C') {
            let Some(new_path) = records.next() else {
                break;
            };
            files.push(change(&new_path, Some(path), letter, false));
        } else {
            files.push(change(&path, None, letter, false));
        }
    }
    files
}

fn parse_refs(text: &str) -> Vec<RefLabel> {
    text.split(", ")
        .filter_map(|label| {
            let label = label.strip_prefix("tag: ").unwrap_or(label);
            let (kind, name) = if let Some(name) = label.strip_prefix("HEAD -> refs/heads/") {
                (RefKind::Head, name)
            } else if label == "HEAD" {
                (RefKind::Head, label)
            } else if let Some(name) = label.strip_prefix("refs/heads/") {
                (RefKind::Branch, name)
            } else if let Some(name) = label.strip_prefix("refs/tags/") {
                (RefKind::Tag, name)
            } else {
                (RefKind::Remote, label.strip_prefix("refs/remotes/")?)
            };
            (!name.ends_with("/HEAD")).then(|| RefLabel {
                kind,
                name: name.to_string(),
            })
        })
        .collect()
}

/// Hex only, so it can never be read as an option.
fn check_sha(sha: &str) -> Result<(), String> {
    let valid = (4..=64).contains(&sha.len()) && sha.chars().all(|c| c.is_ascii_hexdigit());
    if valid {
        Ok(())
    } else {
        Err(format!("Invalid commit id: {sha}"))
    }
}

/// A complete branch or tag name, and none of git's ways to write a range.
fn is_full_ref(name: &str) -> bool {
    ["refs/heads/", "refs/remotes/", "refs/tags/"]
        .iter()
        .any(|prefix| name.starts_with(prefix))
        && !name.contains("..")
        && !name.contains("@{")
        && !name
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || "~^:?*[\\".contains(c))
}

fn check_paths(paths: &[String]) -> Result<(), String> {
    let inside = |path: &String| {
        !path.is_empty()
            && !path.contains('\0')
            && Path::new(path)
                .components()
                .all(|part| matches!(part, std::path::Component::Normal(_)))
    };
    match paths.iter().find(|path| !inside(path)) {
        Some(path) => Err(format!("Invalid file path: {path}")),
        None => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    /// A throwaway folder, removed when the test ends.
    struct TempDir(PathBuf);

    impl TempDir {
        fn new(tag: &str) -> Self {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .subsec_nanos();
            let dir = std::env::temp_dir().join(format!(
                "agentcity_git_{tag}_{}_{nanos}",
                std::process::id()
            ));
            fs::create_dir_all(&dir).unwrap();
            Self(dunce::canonicalize(&dir).unwrap())
        }

        /// A repository with one commit of `a.txt`.
        fn repo(tag: &str) -> Self {
            let dir = Self::new(tag);
            dir.init("");
            dir.write("a.txt", "one\ntwo\n");
            dir.git(&["add", "a.txt"]);
            dir.git(&["commit", "-q", "-m", "First commit"]);
            dir
        }

        /// A repository in the middle of a merge that `a.txt` has a conflict in.
        fn conflict(tag: &str) -> Self {
            let dir = Self::repo(tag);
            dir.git(&["switch", "-qc", "side"]);
            dir.write("a.txt", "one\nside\n");
            dir.git(&["commit", "-qam", "side"]);
            dir.git(&["switch", "-q", "main"]);
            dir.write("a.txt", "one\nmain\n");
            dir.git(&["commit", "-qam", "main"]);
            let merge = std::process::Command::new("git")
                .args(["merge", "side"])
                .current_dir(&dir.0)
                .output()
                .unwrap();
            assert!(!merge.status.success());
            dir
        }

        fn init(&self, sub: &str) {
            fs::create_dir_all(self.0.join(sub)).unwrap();
            let at = self.0.join(sub);
            run_git(&at, &["init", "-q", "-b", "main"]);
            run_git(&at, &["config", "user.email", "t@t.local"]);
            run_git(&at, &["config", "user.name", "Test"]);
            run_git(&at, &["config", "commit.gpgsign", "false"]);
        }

        fn write(&self, path: &str, text: &str) {
            let path = self.0.join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        }

        fn git(&self, args: &[&str]) -> String {
            run_git(&self.0, args)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn run_git(dir: &Path, args: &[&str]) -> String {
        let output = std::process::Command::new("git")
            .args(args)
            .current_dir(dir)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "git {args:?}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_string()
    }

    fn summary(changes: &[Change]) -> Vec<(char, bool, &str)> {
        changes
            .iter()
            .map(|c| (c.status, c.staged, c.path.as_str()))
            .collect()
    }

    fn paths(list: &[&str]) -> Vec<String> {
        list.iter().map(ToString::to_string).collect()
    }

    #[test]
    fn finds_the_project_and_nested_repositories() {
        let dir = TempDir::new("nested");
        for sub in ["", "app", "libs/core", "node_modules/dep", "a/b/c/too-deep"] {
            dir.init(sub);
        }
        assert_eq!(repos(&dir.0), ["", "app", "libs/core"]);
        assert!(repo_dir(&dir.0, "app").is_ok());
        assert!(
            repo_dir(&dir.0, "libs").is_err(),
            "a plain folder is not a repository"
        );
        assert!(repo_dir(&dir.0, "../elsewhere").is_err());
    }

    #[tokio::test]
    async fn overview_separates_staged_from_unstaged_edits() {
        let dir = TempDir::repo("overview");
        dir.write("a.txt", "one\nstaged\n");
        dir.git(&["add", "a.txt"]);
        dir.write("a.txt", "one\nstaged\nlater\n");
        dir.write("new file.txt", "x\n");

        let view = overview(&dir.0).await.unwrap();
        assert_eq!(view.branch.as_deref(), Some("main"));
        assert_eq!(view.total_changes, 3);
        assert_eq!(
            summary(&view.changes),
            [
                ('M', true, "a.txt"),
                ('M', false, "a.txt"),
                ('?', false, "new file.txt")
            ]
        );
        assert_eq!(
            (view.changes[0].additions, view.changes[0].deletions),
            (Some(1), Some(1))
        );
        assert_eq!(
            (view.changes[1].additions, view.changes[1].deletions),
            (Some(1), Some(0))
        );
    }

    #[tokio::test]
    async fn overview_of_a_repository_without_commits() {
        let dir = TempDir::new("unborn");
        dir.init("");
        dir.write("a.txt", "x\n");
        let view = overview(&dir.0).await.unwrap();
        assert_eq!((view.branch.as_deref(), view.head), (Some("main"), None));
        assert!(log(&dir.0, None, 0, 10).await.unwrap().commits.is_empty());

        stage(&dir.0, None).await.unwrap();
        assert_eq!(
            summary(&overview(&dir.0).await.unwrap().changes),
            [('A', true, "a.txt")]
        );
        unstage(&dir.0, Some(&paths(&["a.txt"]))).await.unwrap();
        assert_eq!(
            summary(&overview(&dir.0).await.unwrap().changes),
            [('?', false, "a.txt")]
        );
        assert!(dir.0.join("a.txt").exists(), "unstaging keeps the file");
    }

    #[tokio::test]
    async fn overview_counts_commits_against_the_upstream() {
        let dir = TempDir::repo("upstream");
        dir.git(&["branch", "origin-main"]);
        dir.git(&["branch", "--set-upstream-to=origin-main"]);
        dir.git(&["commit", "-q", "--allow-empty", "-m", "ahead"]);
        let before = overview(&dir.0).await.unwrap();
        assert_eq!(
            (before.upstream.as_deref(), before.ahead, before.behind),
            (Some("origin-main"), 1, 0)
        );

        dir.git(&["tag", "v1"]);
        assert_ne!(overview(&dir.0).await.unwrap().refs_key, before.refs_key);
    }

    #[tokio::test]
    async fn log_lists_every_branch_with_parents_and_labels() {
        let dir = TempDir::repo("log");
        dir.git(&["tag", "v1.0"]);
        dir.git(&["switch", "-qc", "side"]);
        dir.git(&["commit", "-q", "--allow-empty", "-m", "On the side"]);
        dir.git(&["switch", "-q", "main"]);
        dir.git(&["commit", "-q", "--allow-empty", "-m", "On main"]);
        dir.git(&["merge", "-q", "--no-ff", "-m", "Merge side", "side"]);

        let page = log(&dir.0, None, 0, 10).await.unwrap();
        assert!(!page.more);
        assert_eq!(page.commits.len(), 4);
        assert_eq!(
            (
                page.commits[0].subject.as_str(),
                page.commits[0].parents.len()
            ),
            ("Merge side", 2)
        );
        assert_eq!(
            page.commits[0].refs,
            [RefLabel {
                kind: RefKind::Head,
                name: "main".into()
            }]
        );
        assert_eq!(
            page.commits[3].refs,
            [RefLabel {
                kind: RefKind::Tag,
                name: "v1.0".into()
            }]
        );

        let side = log(&dir.0, Some("refs/heads/side"), 0, 1).await.unwrap();
        assert_eq!(
            (side.commits[0].subject.as_str(), side.more),
            ("On the side", true)
        );
        let rest = log(&dir.0, Some("refs/heads/side"), 1, 5).await.unwrap();
        assert_eq!(
            (rest.commits[0].subject.as_str(), rest.more),
            ("First commit", false)
        );
    }

    #[tokio::test]
    async fn log_refuses_anything_but_a_full_ref_name() {
        let dir = TempDir::repo("refs");
        for bad in [
            "--output=/tmp/x",
            "main",
            "refs/heads/a..b",
            "refs/heads/a b",
            "refs/heads/x@{1}",
            "refs/heads/x^",
        ] {
            assert!(log(&dir.0, Some(bad), 0, 5).await.is_err(), "{bad}");
        }
    }

    #[tokio::test]
    async fn commit_detail_has_the_whole_message_and_each_file() {
        let dir = TempDir::repo("detail");
        let first = commit_detail(&dir.0, &dir.git(&["rev-parse", "HEAD"]))
            .await
            .unwrap();
        assert_eq!(
            summary(&first.files),
            [('A', false, "a.txt")],
            "the first commit has no parent"
        );

        dir.git(&["mv", "a.txt", "b.txt"]);
        dir.write("img.bin", "\0\0");
        dir.git(&["add", "."]);
        dir.git(&["commit", "-q", "-m", "Rename\n\nWhy it moved."]);
        let detail = commit_detail(&dir.0, &dir.git(&["rev-parse", "HEAD"]))
            .await
            .unwrap();
        assert_eq!(detail.message, "Rename\n\nWhy it moved.");
        assert_eq!(detail.parents, [first.sha]);
        assert_eq!(
            summary(&detail.files),
            [('R', false, "b.txt"), ('A', false, "img.bin")]
        );
        assert_eq!(detail.files[0].old_path.as_deref(), Some("a.txt"));
        assert_eq!(detail.files[0].additions, Some(0));
        assert_eq!(
            detail.files[1].additions, None,
            "binary files have no line counts"
        );
        assert!(commit_detail(&dir.0, "--all").await.is_err());
    }

    #[tokio::test]
    async fn patches_cover_commits_staged_unstaged_and_new_files() {
        let dir = TempDir::repo("patch");
        let sha = dir.git(&["rev-parse", "HEAD"]);
        let commit = PatchSource::Commit { sha };
        assert!(patch(&dir.0, &commit, &[])
            .await
            .unwrap()
            .text
            .contains("+two"));

        dir.write("a.txt", "one\nstaged\n");
        dir.git(&["add", "a.txt"]);
        dir.write("a.txt", "one\nlater\n");
        // A colon means something to Git, but Windows allows none in a name.
        let odd = if cfg!(windows) { "[n]ew.txt" } else { "n:ew.txt" };
        dir.write(odd, "fresh\n");
        let a = paths(&["a.txt"]);
        assert!(patch(&dir.0, &PatchSource::Staged, &a)
            .await
            .unwrap()
            .text
            .contains("+staged"));
        assert!(patch(&dir.0, &PatchSource::Unstaged, &a)
            .await
            .unwrap()
            .text
            .contains("+later"));
        let fresh = patch(&dir.0, &PatchSource::Unstaged, &paths(&[odd]))
            .await
            .unwrap();
        assert!(
            fresh.text.contains("new file mode") && fresh.text.contains("+fresh"),
            "{}",
            fresh.text
        );
        assert!(patch(&dir.0, &PatchSource::Unstaged, &paths(&["../a.txt"]))
            .await
            .is_err());
        assert!(
            patch(&dir.0, &PatchSource::Unstaged, &paths(&["/etc/hosts"]))
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn a_huge_patch_stops_at_the_limit_on_a_whole_line() {
        let dir = TempDir::repo("huge");
        dir.write("big.txt", &"some text on a line\n".repeat(200_000));
        let patch = patch(&dir.0, &PatchSource::Unstaged, &paths(&["big.txt"]))
            .await
            .unwrap();
        assert!(patch.truncated);
        assert!(patch.text.len() as u64 <= MAX_PATCH_BYTES && patch.text.ends_with('\n'));
    }

    #[tokio::test]
    async fn a_conflict_shows_as_one_change_with_a_readable_patch() {
        let dir = TempDir::conflict("conflict");

        assert_eq!(
            summary(&overview(&dir.0).await.unwrap().changes),
            [('U', false, "a.txt")]
        );
        let patch = patch(&dir.0, &PatchSource::Unstaged, &paths(&["a.txt"]))
            .await
            .unwrap();
        assert!(
            patch.text.contains("\n@@ ") && patch.text.contains("+side"),
            "{}",
            patch.text
        );
    }

    #[tokio::test]
    async fn staging_everything_leaves_conflicts_and_nested_repositories() {
        let dir = TempDir::conflict("stage-all");
        dir.init("nested");
        dir.write("nested/inner.txt", "x\n");
        dir.write("[new].txt", "x\n");
        stage(&dir.0, None).await.unwrap();
        assert_eq!(
            summary(&overview(&dir.0).await.unwrap().changes),
            [
                ('A', true, "[new].txt"),
                ('U', false, "a.txt"),
                ('?', false, "nested/")
            ]
        );

        stage(&dir.0, Some(&paths(&["a.txt"]))).await.unwrap();
        let after = overview(&dir.0).await.unwrap();
        assert!(
            after.changes.iter().all(|change| change.status != 'U'),
            "naming the file settles its conflict"
        );
    }

    #[tokio::test]
    async fn staging_everything_follows_a_file_that_became_a_folder() {
        let dir = TempDir::repo("folder");
        fs::remove_file(dir.0.join("a.txt")).unwrap();
        dir.write("a.txt/inner.txt", "x\n");
        stage(&dir.0, None).await.unwrap();
        assert_eq!(
            summary(&overview(&dir.0).await.unwrap().changes),
            [('D', true, "a.txt"), ('A', true, "a.txt/inner.txt")]
        );
    }

    #[tokio::test]
    async fn a_partial_clone_is_read_without_fetching_the_rest() {
        let dir = TempDir::repo("partial");
        dir.write("a.txt", "one\n");
        dir.git(&["commit", "-qam", "Second"]);
        dir.write("a.txt", "");
        dir.git(&["commit", "-qam", "Third"]);
        dir.git(&["config", "uploadpack.allowFilter", "true"]);
        let clone = TempDir::new("partial-clone");
        let url = format!("file:///{}", crate::files::to_posix(&dir.0).trim_start_matches('/'));
        run_git(&clone.0, &["clone", "-q", "--filter=blob:none", &url, "."]);

        let sha = dir.git(&["rev-parse", "HEAD~1"]);
        let detail = commit_detail(&clone.0, &sha).await.unwrap();
        assert_eq!(summary(&detail.files), [('M', false, "a.txt")]);
        assert_eq!(detail.files[0].additions, None, "the old text is not here");
        let commit = PatchSource::Commit { sha };
        assert!(patch(&clone.0, &commit, &[]).await.is_err());
    }

    #[test]
    fn git_finds_the_tools_it_calls_when_the_app_starts_from_the_dock() {
        let command = git_command(Path::new("."));
        let path = command
            .as_std()
            .get_envs()
            .find_map(|(key, value)| (key == "PATH").then_some(value?))
            .expect("PATH is set");
        assert!(std::env::split_paths(path).any(|dir| dir == Path::new("/usr/local/bin")));
    }

    #[tokio::test]
    async fn staging_touches_only_the_named_files() {
        let dir = TempDir::repo("stage");
        dir.write("a.txt", "one\n");
        // To Git an unescaped `[a].txt` means `a.txt`.
        dir.write("[a].txt", "a file with brackets in its name\n");
        stage(&dir.0, Some(&paths(&["[a].txt"]))).await.unwrap();
        assert_eq!(
            summary(&overview(&dir.0).await.unwrap().changes),
            [('A', true, "[a].txt"), ('M', false, "a.txt")]
        );

        fs::remove_file(dir.0.join("a.txt")).unwrap();
        stage(&dir.0, None).await.unwrap();
        assert_eq!(
            summary(&overview(&dir.0).await.unwrap().changes),
            [('A', true, "[a].txt"), ('D', true, "a.txt")]
        );

        unstage(&dir.0, None).await.unwrap();
        assert_eq!(
            summary(&overview(&dir.0).await.unwrap().changes),
            [('D', false, "a.txt"), ('?', false, "[a].txt")]
        );
        stage(&dir.0, Some(&[])).await.unwrap();
        assert_eq!(
            overview(&dir.0).await.unwrap().total_changes,
            2,
            "no files means no files, not every file"
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn committing_runs_the_hooks_and_reports_their_refusal() {
        use std::os::unix::fs::PermissionsExt;
        let dir = TempDir::repo("commit");
        dir.write("a.txt", "changed\n");
        stage(&dir.0, None).await.unwrap();
        assert!(commit(&dir.0, "  \n").await.is_err(), "an empty message");

        let hook = dir.0.join(".git/hooks/pre-commit");
        dir.write(
            ".git/hooks/pre-commit",
            "#!/bin/sh\necho 'lint failed' >&2\nexit 1\n",
        );
        fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(
            commit(&dir.0, "Change a").await,
            Err("lint failed".to_string())
        );

        fs::remove_file(&hook).unwrap();
        commit(&dir.0, "Change a\n\nWith a reason.").await.unwrap();
        assert_eq!(
            dir.git(&["log", "-1", "--format=%B"]),
            "Change a\n\nWith a reason."
        );
        assert!(overview(&dir.0).await.unwrap().changes.is_empty());
        assert!(commit(&dir.0, "Nothing")
            .await
            .unwrap_err()
            .contains("nothing to commit"));
    }
}
