//! Subprocess constructors that don't flash a console window on Windows.
//!
//! A GUI app that spawns `git`/`opengrep`/`gh` without `CREATE_NO_WINDOW`
//! pops a terminal window for each call. Use these instead of
//! `Command::new` everywhere the app shells out.

use std::ffi::OsStr;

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
