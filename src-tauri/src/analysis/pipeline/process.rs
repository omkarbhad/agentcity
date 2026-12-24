//! Subprocess constructors that don't flash a console window on Windows.
//!
//! A GUI app that spawns `git`/`gh` without `CREATE_NO_WINDOW`
//! pops a terminal window for each call. Use these instead of
//! `Command::new` everywhere the app shells out.

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// `tokio::process::Command::new(program)` with no console window on Windows.
pub(crate) fn command(program: impl AsRef<OsStr>) -> tokio::process::Command {
    #[allow(unused_mut)]
    let mut cmd = tokio::process::Command::new(program);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

/// `std::process::Command::new(program)` with no console window on Windows.
pub(crate) fn std_command(program: impl AsRef<OsStr>) -> std::process::Command {
    #[allow(unused_mut)]
    let mut cmd = std::process::Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// `git` in a folder that may come from someone else. A folder can bring its own `.git/config`,
/// and Git runs programs named there, so hooks, the file watcher and the folder's own content
/// filters are off. Filters of the person's own Git configuration still run, and so does Git LFS,
/// which writes its known commands into the folder. No password prompts, and no fetching of what
/// a partial clone left out.
pub(crate) fn git(dir: &Path) -> std::process::Command {
    let mut command = git_without_content(dir);
    for (key, _) in own_filters(dir) {
        command.args(["-c", &format!("{key}=")]);
        if let Some((filter, _)) = key.rsplit_once('.') {
            command.args(["-c", &format!("{filter}.required=false")]);
        }
    }
    command
}

/// [`git`] for commands that never read a file's content, such as `rev-parse`: no filter can run,
/// so the folder's own are not looked up. That saves a process, which is slow to start on Windows.
pub(crate) fn git_without_content(dir: &Path) -> std::process::Command {
    let mut command = std_command("git");
    command.current_dir(dir).args([
        "-c",
        "core.quotepath=off",
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.hooksPath=/dev/null",
    ]);
    command
        .env("PATH", tool_path())
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_NO_LAZY_FETCH", "1");
    command
}

/// The content filters that the folder's own Git configuration sets, as `(key, program)`, without
/// those of Git LFS.
pub(crate) fn own_filters(dir: &Path) -> Vec<(String, String)> {
    const GIT_LFS: [&str; 5] = [
        "git-lfs clean -- %f",
        "git-lfs smudge -- %f",
        "git-lfs smudge --skip -- %f",
        "git-lfs filter-process",
        "git-lfs filter-process --skip",
    ];
    let output = std_command("git")
        .current_dir(dir)
        .args(["config", "--includes", "--show-scope", "-z", "--get-regexp", r"^filter\..*\.(clean|smudge|process)$"])
        .output();
    let Ok(output) = output else { return Vec::new() };
    let text = String::from_utf8_lossy(&output.stdout);
    let mut parts = text.split('\0');
    let mut found = Vec::new();
    while let (Some(scope), Some(entry)) = (parts.next(), parts.next()) {
        let (key, program) = entry.split_once('\n').unwrap_or((entry, ""));
        if matches!(scope, "local" | "worktree") && !program.is_empty() && !GIT_LFS.contains(&program) {
            found.push((key.to_string(), program.to_string()));
        }
    }
    found
}

/// Folders to look for command-line tools in. Apps opened from Finder or the
/// Dock get a minimal PATH (/usr/bin:/bin:…), which misses Homebrew and other
/// install locations.
pub(crate) fn tool_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|path| std::env::split_paths(&path).collect())
        .unwrap_or_default();
    for dir in ["/opt/homebrew/bin", "/usr/local/bin", "/home/linuxbrew/.linuxbrew/bin", "/snap/bin"] {
        dirs.push(dir.into());
    }
    if let Some(home) = dirs::home_dir() {
        dirs.push(home.join(".local/bin"));
        dirs.push(home.join("bin"));
    }
    dirs
}

/// `tool_dirs` as a PATH, for a program that calls other tools itself.
pub(crate) fn tool_path() -> OsString {
    std::env::join_paths(tool_dirs())
        .unwrap_or_else(|_| std::env::var_os("PATH").unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::{git, own_filters, std_command};

    /// A folder whose own Git configuration runs programs must not run them.
    #[test]
    fn a_folder_cannot_run_programs_through_its_git_configuration() {
        let dir = std::env::temp_dir().join(format!("agentcity-git-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let ran = dir.join("ran");
        let plain = |args: &[&str]| assert!(std_command("git").current_dir(&dir).args(args).status().unwrap().success(), "{args:?}");
        plain(&["init", "-q"]);
        std::fs::write(dir.join("a.txt"), "one\n").unwrap();
        std::fs::write(dir.join(".gitattributes"), "*.txt filter=own\n").unwrap();
        plain(&["add", "."]);
        plain(&["-c", "user.name=t", "-c", "user.email=t@t.local", "commit", "-qm", "one"]);
        for key in ["filter.own.clean", "filter.own.process", "core.fsmonitor"] {
            plain(&["config", key, &format!("echo {key} >> '{}'; cat", ran.display())]);
        }
        plain(&["config", "filter.own.required", "true"]);
        plain(&["config", "filter.lfs.clean", "git-lfs clean -- %f"]);
        std::fs::write(dir.join("a.txt"), "two\n").unwrap();

        let status = git(&dir).args(["status", "--porcelain=v1"]).output().unwrap();
        assert!(status.status.success());
        assert!(String::from_utf8_lossy(&status.stdout).contains(" M a.txt"));
        assert!(git(&dir).args(["diff", "--no-ext-diff", "--no-textconv"]).status().unwrap().success());
        assert!(!ran.exists(), "ran: {:?}", std::fs::read_to_string(&ran));
        let keys: Vec<String> = own_filters(&dir).into_iter().map(|(key, _)| key).collect();
        assert_eq!(keys, ["filter.own.clean", "filter.own.process"]);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
