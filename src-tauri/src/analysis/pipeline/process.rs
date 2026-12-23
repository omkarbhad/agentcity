//! Subprocess constructors that don't flash a console window on Windows.
//!
//! A GUI app that spawns `git`/`gh` without `CREATE_NO_WINDOW`
//! pops a terminal window for each call. Use these instead of
//! `Command::new` everywhere the app shells out.

use std::ffi::{OsStr, OsString};
use std::path::PathBuf;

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
