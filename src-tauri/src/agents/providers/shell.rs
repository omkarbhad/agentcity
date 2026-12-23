//! What a shell command is about: the words for the trail and the file it works on.

use std::path::{Path, PathBuf};

use once_cell::sync::Lazy;
use regex::Regex;

use crate::agents::providers::{path_matches_root, redact_and_cap_summary, relative_to_root};
use crate::agents::types::AgentEventKind;
use crate::analysis::db::NewAgentEvent;

/// How much of a command is searched for a file. Scripts can be very long.
const SEARCHED_CHARS: usize = 4000;
const MAX_CANDIDATES: usize = 24;

const VALUE: &str = r#"(?:"[^"]*"|'[^']*'|\$\([^)]*\)|[^\s;&|"']+)*"#;

/// What comes before the command that matters: comments, variables, `cd`, headings.
static PREPARATION: Lazy<Regex> = Lazy::new(|| {
    let end = r"\s*(?:;|&&|\n)\s*";
    Regex::new(&format!(
        r"^\s*(?:#[^\n]*\n\s*|(?:export\s+)?\w+={VALUE}(?:{end}|\s+)|(?:cd|set|source|\.|echo|sleep|mkdir)\b(?:[ \t]+{VALUE})*{end})"
    ))
    .expect("valid preparation regex")
});

static CHANGE_FOLDER: Lazy<Regex> =
    Lazy::new(|| Regex::new(&format!(r"(?:^|[;&\n]\s*)cd[ \t]+({VALUE})")).expect("valid cd regex"));

/// The first line of a command that says what it does.
fn first_step(command: &str) -> &str {
    let mut rest = command.trim();
    while let Some(found) = PREPARATION.find(rest) {
        if found.end() == rest.len() {
            break;
        }
        rest = &rest[found.end()..];
    }
    rest.lines().next().unwrap_or(rest).trim()
}

/// A word without the drive a Windows path starts with, as in `C:\work`.
fn without_drive(word: &str) -> &str {
    match word.as_bytes() {
        [letter, b':', b'/' | b'\\', ..] if letter.is_ascii_alphabetic() => &word[2..],
        _ => word,
    }
}

/// The first existing project file a command names.
fn file_in(command: &str, root: &Path, cwd: Option<&Path>) -> Option<String> {
    let head: String = command.chars().take(SEARCHED_CHARS).collect();
    let unquoted = |raw: &str| raw.trim_matches(['"', '\'']).to_string();
    let cwd: Option<PathBuf> = match CHANGE_FOLDER.captures(&head) {
        // A folder in a variable is not known.
        Some(found) if found[1].contains('$') => None,
        Some(found) => {
            let folder = PathBuf::from(unquoted(&found[1]));
            if folder.has_root() { Some(folder) } else { cwd.map(|cwd| cwd.join(folder)) }
        }
        None => cwd.map(Path::to_path_buf),
    };
    head.split(|c: char| c.is_whitespace() || matches!(c, ';' | '|' | '&' | '(' | ')' | '<' | '>' | '"' | '\'' | ',' | '='))
        .filter(|word| word.contains(['/', '.']) && !word.starts_with('-') && !without_drive(word).contains(['$', '*', ':', '{']))
        .take(MAX_CANDIDATES)
        .find_map(|word| {
            let rel = relative_to_root(root, word, cwd.as_deref())?;
            root.join(&rel).is_file().then_some(rel)
        })
}

pub struct ShellCall<'a> {
    pub tool_name: &'a str,
    pub command: &'a str,
    /// What the agent itself says the command is for.
    pub purpose: Option<&'a str>,
    pub failed: bool,
}

/// The trail step of a command, or `None` when it has nothing to do with this project.
pub fn command_event(call: ShellCall<'_>, ts_ms: i64, root: &Path, cwd: Option<&Path>, session_in_root: bool) -> Option<NewAgentEvent> {
    let file_path = file_in(call.command, root, cwd);
    if file_path.is_none() && !session_in_root && !cwd.is_some_and(|cwd| path_matches_root(root, cwd)) {
        return None;
    }
    let words = call.purpose.map(str::trim).filter(|purpose| !purpose.is_empty());
    let summary = redact_and_cap_summary(words.unwrap_or_else(|| first_step(call.command)));
    let kind = if call.failed { AgentEventKind::Error } else { AgentEventKind::Command };
    Some(NewAgentEvent {
        ts_ms,
        kind: kind.as_str().to_string(),
        file_path,
        tool_name: call.tool_name.to_string(),
        summary: (!summary.is_empty()).then_some(summary),
        lines_added: None,
        lines_removed: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_the_part_that_says_what_the_command_does() {
        assert_eq!(first_step("cd \"/my work\" && CI=1 NODE_ENV=test pnpm test\necho done"), "pnpm test");
        assert_eq!(first_step("S=/private/tmp/a; cd $S && git clone -q x"), "git clone -q x");
        assert_eq!(first_step("# look\necho \"=== paths\"\nset -e; git log"), "git log");
        assert_eq!(first_step("N=$(git rev-list main)\nwc -l a"), "wc -l a");
        assert_eq!(first_step("cd src"), "cd src");
        assert_eq!(first_step("echo hi"), "echo hi");
        assert_eq!(first_step("git log --format=%h"), "git log --format=%h");
        assert_eq!(first_step("settle now"), "settle now");
    }

    #[test]
    fn a_drive_is_no_reason_to_skip_a_path() {
        assert_eq!(without_drive(r"C:\work\a.ts"), r"\work\a.ts");
        assert_eq!(without_drive("d:/work/a.ts"), "/work/a.ts");
        assert_eq!(without_drive("main:src/a.ts"), "main:src/a.ts");
        assert_eq!(without_drive("https://a.b/c"), "https://a.b/c");
    }

    #[test]
    fn finds_the_project_file_a_command_works_on() {
        let root = std::env::temp_dir().join(format!("agentcity-shell-{}", std::process::id()));
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::write(root.join("src/a.ts"), "").unwrap();
        let find = |command: &str| file_in(command, &root, Some(&root));
        assert_eq!(find("sed -n 1,5p src/a.ts").as_deref(), Some("src/a.ts"));
        assert_eq!(find("cd src && cat 'a.ts' | head").as_deref(), Some("src/a.ts"));
        assert_eq!(find(&format!("cat {}/src/a.ts", root.display())).as_deref(), Some("src/a.ts"));
        assert_eq!(find("cd $S && cat src/a.ts"), None, "the folder is not known");
        assert_eq!(find("cat src/gone.ts /etc/hosts"), None);

        let call = |command| ShellCall { tool_name: "Bash", command, purpose: Some("Look around"), failed: false };
        let event = command_event(call("ls"), 1, &root, Some(&root), true).unwrap();
        assert_eq!((event.summary.as_deref(), event.file_path), (Some("Look around"), None));
        assert!(command_event(call("ls"), 1, &root, Some(Path::new("/")), false).is_none());
        let _ = std::fs::remove_dir_all(&root);
    }
}
