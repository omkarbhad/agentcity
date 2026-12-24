//! Finds the files a question is about, for Cody. Every file of the snapshot is scored by how
//! well its path, its symbols and its text cover the words of the question, rare words first.

use std::cmp::Reverse;
use std::collections::BTreeMap;
use std::path::Path;

use agentcity_core::layout::FileData;
use agentcity_core::CitySnapshot;
use rayon::prelude::*;
use serde_json::{json, Value};

use crate::files;
use crate::openui::{is_noisy_file, is_sensitive_path};
use crate::search::{is_likely_binary_ext, path_quality_multiplier, STOP_WORDS};

const MAX_FILE_BYTES: usize = 512 * 1024;
const LINES_PER_FILE: usize = 3;
const SYMBOLS_PER_FILE: usize = 5;

/// The words of a question worth looking for, without their endings: `loading` also finds `load`.
/// A name such as `useCityStore` counts whole and in its parts.
fn terms(query: &str) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();
    for word in query.split(|c: char| !c.is_alphanumeric() && c != '_') {
        let mut parts = vec![word.to_lowercase()];
        let mut part = String::new();
        let mut before = '_';
        for c in word.chars().chain(['_']) {
            if c == '_' || (c.is_uppercase() && before.is_lowercase()) {
                parts.push(std::mem::take(&mut part));
            }
            if c != '_' {
                part.extend(c.to_lowercase());
            }
            before = c;
        }
        for part in parts {
            let stem = ["ing", "ed", "es", "s"]
                .iter()
                .find_map(|end| part.strip_suffix(end).filter(|stem| stem.len() >= 4 && stem.is_ascii()))
                .unwrap_or(&part);
            if part.chars().count() >= 2 && !STOP_WORDS.contains(&part.as_str()) && !found.iter().any(|t| t == stem) {
                found.push(stem.to_string());
            }
        }
    }
    found
}

fn symbols(file: &FileData) -> impl Iterator<Item = (&str, usize)> {
    file.functions
        .iter()
        .map(|f| (f.name.as_str(), f.start_line))
        .chain(file.classes.iter().map(|c| (c.name.as_str(), c.start_line)))
        .chain(file.types.iter().map(|t| (t.name.as_str(), t.start_line)))
}

fn text_of(file: &FileData, root: Option<&Path>) -> Option<String> {
    let path = Path::new(&file.path);
    if file.size_bytes > MAX_FILE_BYTES || is_likely_binary_ext(path) || is_noisy_file(&file.path) || file.path.ends_with(".svg") {
        return None;
    }
    std::fs::read_to_string(files::resolve_readable_in_root(root?, &file.path).ok()?).ok()
}

fn is_test(path: &str) -> bool {
    path.split('/').any(|part| matches!(part, "test" | "tests" | "__tests__") || part.starts_with("test_") || part.contains(".test.") || part.contains(".spec.") || part.contains("_test."))
}

/// How much one file says about each term.
struct Seen<'a> {
    file: &'a FileData,
    /// Its name counts for more than the folders it is in.
    path: Vec<f32>,
    symbol: Vec<bool>,
    text: Vec<usize>,
    /// The question names one of its symbols, or the file itself.
    named: bool,
}

pub(crate) fn search(snap: &CitySnapshot, root: Option<&Path>, query: &str, limit: usize) -> Value {
    let terms = terms(query);
    if terms.is_empty() {
        return json!({ "error": "The query needs at least one word that says what to look for." });
    }
    let words: Vec<String> = query
        .split(|c: char| c.is_whitespace() || "`'\"(),?".contains(c))
        .filter(|word| word.len() >= 3 && !STOP_WORDS.contains(&word.to_lowercase().as_str()))
        .map(str::to_lowercase)
        .collect();

    let seen: Vec<Seen> = snap
        .files
        .par_iter()
        .filter(|file| !is_sensitive_path(&file.path))
        .filter_map(|file| {
            let path = file.path.to_lowercase();
            let names: Vec<String> = symbols(file).map(|(name, _)| name.to_lowercase()).collect();
            let text = text_of(file, root).unwrap_or_default().to_lowercase();
            let base = path.rsplit('/').next().unwrap_or(&path);
            let seen = Seen {
                file,
                path: terms.iter().map(|t| if base.contains(t.as_str()) { 2.0 } else { 0.7 * f32::from(path.contains(t.as_str())) }).collect(),
                symbol: terms.iter().map(|t| names.iter().any(|name| name.contains(t.as_str()))).collect(),
                text: terms.iter().map(|t| text.matches(t.as_str()).count()).collect(),
                named: words.iter().any(|w| w == base || *w == path || names.contains(w)),
            };
            (0..terms.len()).any(|i| seen.path[i] > 0.0 || seen.symbol[i] || seen.text[i] > 0).then_some(seen)
        })
        .collect();

    let total = snap.files.len() as f32;
    let rarity: Vec<f32> = (0..terms.len())
        .map(|i| {
            let having = seen.iter().filter(|s| s.path[i] > 0.0 || s.symbol[i] || s.text[i] > 0).count() as f32;
            (1.0 + total / (1.0 + having)).ln()
        })
        .collect();
    let score = |s: &Seen| -> f32 {
        let mut score = 0.0;
        let mut covered = 0.0;
        for (i, rare) in rarity.iter().enumerate() {
            let often = s.text[i] as f32;
            // A long file has more of every word, so it needs more of them to count as much
            let text = often / (often + 1.0 + s.file.lines as f32 / 300.0);
            let part = s.path[i] + 1.5 * f32::from(s.symbol[i]) + 1.5 * text;
            score += rare * part;
            covered += if part > 0.0 { *rare } else { 0.0 };
        }
        let path = s.file.path.to_lowercase();
        let quality = path_quality_multiplier(&path, path.rsplit('/').next().unwrap_or(&path)) * if is_test(&path) { 0.5 } else { 1.0 };
        let coverage = covered / rarity.iter().sum::<f32>();
        (score * coverage + if s.named { 12.0 } else { 0.0 }) * quality
    };

    let mut ranked: Vec<(f32, &Seen)> = seen.iter().map(|s| (score(s), s)).collect();
    ranked.sort_by(|a, b| b.0.total_cmp(&a.0).then_with(|| a.1.file.path.cmp(&b.1.file.path)));

    let worth = |text: &str| -> f32 {
        let text = text.to_lowercase();
        let found: f32 = terms.iter().zip(&rarity).filter(|(t, _)| text.contains(t.as_str())).map(|(_, rare)| rare).sum();
        if words.contains(&text) { found + 100.0 } else { found }
    };
    let matches: Vec<Value> = ranked
        .par_iter()
        .take(limit)
        .map(|(_, s)| {
            let mut names: Vec<(f32, &str, usize)> =
                symbols(s.file).map(|(name, line)| (worth(name), name, line)).filter(|(worth, ..)| *worth > 0.0).collect();
            names.sort_by(|a, b| b.0.total_cmp(&a.0));
            let text = text_of(s.file, root).unwrap_or_default();
            let mut lines: Vec<(f32, usize, &str)> =
                text.lines().enumerate().map(|(i, line)| (worth(line), i + 1, line.trim())).filter(|(worth, ..)| *worth > 0.0).collect();
            lines.sort_by(|a, b| b.0.total_cmp(&a.0));
            lines.truncate(LINES_PER_FILE);
            lines.sort_by_key(|(_, number, _)| *number);
            json!({
                "path": s.file.path,
                "lines": s.file.lines,
                "symbols": names.iter().take(SYMBOLS_PER_FILE).map(|(_, name, line)| format!("{name}:{line}")).collect::<Vec<_>>(),
                "text": lines.iter().map(|(_, number, line)| format!("{number}: {}", line.chars().take(160).collect::<String>())).collect::<Vec<_>>(),
            })
        })
        .collect();
    json!({ "query": query, "totalMatches": ranked.len(), "matches": matches })
}

/// The folders of the project, each with its number of files and the files the rest leans on
/// most, so that a model knows where to look before its first step.
pub(crate) fn project_map(snap: &CitySnapshot) -> String {
    const DEPTH: usize = 3;
    const FOLDERS: usize = 48;
    let mut folders: BTreeMap<&str, (usize, Vec<&FileData>)> = BTreeMap::new();
    for file in &snap.files {
        let ends: Vec<usize> = file.path.match_indices('/').map(|(at, _)| at).collect();
        for end in ends.iter().take(DEPTH) {
            folders.entry(&file.path[..*end]).or_default().0 += 1;
        }
        if let Some(end) = ends.get(ends.len().min(DEPTH).wrapping_sub(1)) {
            if symbols(file).next().is_some() && !is_test(&file.path) && !is_noisy_file(&file.path) {
                folders.entry(&file.path[..*end]).or_default().1.push(file);
            }
        }
    }
    // Folders full of pictures and data say little: those with the most code stay
    let mut kept: Vec<(&str, usize, Vec<&FileData>)> =
        folders.into_iter().filter(|(_, (_, code))| !code.is_empty()).map(|(path, (count, code))| (path, count, code)).collect();
    kept.sort_by_key(|(_, _, code)| Reverse(code.iter().map(|f| f.lines).sum::<usize>()));
    kept.truncate(FOLDERS);
    kept.sort_by_key(|(path, ..)| *path);
    kept.into_iter()
        .map(|(path, count, mut code)| {
            code.sort_by_key(|f| Reverse((f.imported_by.len(), f.lines)));
            let main: Vec<&str> = code.iter().take(5).map(|f| f.path[path.len() + 1..].as_ref()).collect();
            format!("{path}/ ({count}): {}", main.join(", "))
        })
        .collect::<Vec<_>>()
        .join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn city(files: &[(&str, &str)]) -> CitySnapshot {
        let files: Vec<(String, String)> = files.iter().map(|(path, text)| (path.to_string(), text.to_string())).collect();
        agentcity_core::layout::create_snapshot(agentcity_core::parser::parse_file_batch(&files), Vec::new())
    }

    fn sample() -> CitySnapshot {
        city(&[
            ("src/auth/session.py", "def create_session(user):\n    return user\n\ndef expire_session(token):\n    return None\n"),
            ("src/auth/password.py", "def hash_password(text):\n    return text\n"),
            ("src/ui/button.py", "def render_button(label):\n    return label\n"),
        ])
    }

    fn paths(found: &Value) -> Vec<&str> {
        found["matches"].as_array().unwrap().iter().filter_map(|m| m["path"].as_str()).collect()
    }

    #[test]
    fn splits_a_question_into_the_words_that_matter() {
        assert_eq!(terms("How does the loading work?"), ["load", "work"]);
        assert_eq!(terms("useCityStore"), ["usecitystore", "use", "city", "store"]);
        assert_eq!(terms("run_tool"), ["run_tool", "run", "tool"]);
        assert!(terms("what is this").is_empty());
    }

    #[test]
    fn a_question_in_plain_words_finds_the_file_and_the_line() {
        let found = search(&sample(), None, "Where are sessions expired?", 5);
        assert_eq!(paths(&found)[0], "src/auth/session.py");
        assert_eq!(found["matches"][0]["symbols"][0], "expire_session:4");
    }

    #[test]
    fn the_exact_name_of_a_function_or_file_comes_first() {
        assert_eq!(paths(&search(&sample(), None, "hash_password", 5))[0], "src/auth/password.py");
        assert_eq!(paths(&search(&sample(), None, "button.py", 5))[0], "src/ui/button.py");
        assert!(search(&sample(), None, "???", 5)["error"].is_string());
    }

    #[test]
    fn the_map_names_each_folder_with_its_main_files() {
        let map = project_map(&sample());
        assert!(map.contains("src/auth/ (2): "), "{map}");
        assert!(map.contains("src/ui/ (1): button.py"), "{map}");
    }
}
