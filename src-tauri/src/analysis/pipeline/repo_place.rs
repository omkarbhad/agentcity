//! Where copies of GitHub repos are kept: the app's own folder, or one chosen in the settings.
//!
//! A chosen folder is the user's. A copy in it is only replaced while it is exactly what the app
//! put there, so a refresh never costs anybody their work.

use std::path::{Path, PathBuf};
use std::sync::RwLock;

use crate::analysis::Database;

const SETTING: &str = "github_folders";

/// Every folder chosen so far, the one in use first. Older ones are kept to find what is in them.
static CHOSEN: RwLock<Vec<PathBuf>> = RwLock::new(Vec::new());

fn app_folder() -> Result<PathBuf, String> {
    let data = dirs::data_dir().ok_or("Could not find data directory")?;
    Ok(data.join("codecity").join("repos"))
}

fn places() -> Result<Vec<PathBuf>, String> {
    let mut places = CHOSEN.read().unwrap_or_else(|e| e.into_inner()).clone();
    let own = app_folder()?;
    if !places.contains(&own) {
        places.push(own);
    }
    Ok(places)
}

pub fn load(db: &Database) {
    let saved = db.get_setting(SETTING).ok().flatten();
    let folders = saved.and_then(|json| serde_json::from_str(&json).ok()).unwrap_or_default();
    *CHOSEN.write().unwrap_or_else(|e| e.into_inner()) = folders;
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoFolder {
    pub path: PathBuf,
    pub is_default: bool,
}

pub fn current() -> Result<RepoFolder, String> {
    let path = places()?.swap_remove(0);
    Ok(RepoFolder { is_default: path == app_folder()?, path })
}

/// Saves new repos in `folder`, or in the app's own folder when there is none.
pub fn choose(db: &Database, folder: Option<PathBuf>) -> Result<RepoFolder, String> {
    let folder = match folder {
        Some(folder) if !folder.is_dir() => return Err(format!("{} is not a folder", folder.display())),
        Some(folder) => folder,
        None => app_folder()?,
    };
    let mut folders = places()?;
    folders.retain(|old| *old != folder);
    folders.insert(0, folder);
    db.set_setting(SETTING, &serde_json::to_string(&folders).map_err(|e| e.to_string())?)?;
    *CHOSEN.write().unwrap_or_else(|e| e.into_inner()) = folders;
    current()
}

/// The folder for a repo: where its copy is, or else where a new one goes. A copy in the app's own
/// folder is a cache, so a download (`for_download`) leaves it for the folder in use.
pub fn find(owner: &str, repo: &str, for_download: bool) -> Result<PathBuf, String> {
    let own = app_folder()?;
    let places = places()?;
    let copy = places.iter().filter(|place| !for_download || **place != own).find_map(|place| {
        let dir = place.join(owner).join(repo);
        let ours = if *place == own { dir.is_dir() } else { dir.is_dir() && note_of(&dir).is_file() };
        ours.then_some(dir)
    });
    Ok(copy.unwrap_or_else(|| places[0].join(owner).join(repo)))
}

/// Remembers what the app put in `dir`.
pub fn note(dir: &Path) -> Result<(), String> {
    if dir.starts_with(app_folder()?) {
        return Ok(());
    }
    std::fs::write(note_of(dir), contents(dir)?).map_err(|e| format!("Could not save to {}: {e}", dir.display()))
}

/// Deletes the app's own copy of a repo once a chosen folder has one.
pub fn drop_cached(owner: &str, repo: &str) {
    let (Ok(own), Ok(copy)) = (app_folder(), find(owner, repo, false)) else { return };
    if !copy.starts_with(&own) {
        let _ = std::fs::remove_dir_all(own.join(owner).join(repo));
    }
}

/// Whether the copy in `dir` may be replaced. The app's own folder holds nothing but copies.
pub fn check_replaceable(dir: &Path) -> Result<(), String> {
    if !dir.exists() || dir.starts_with(app_folder()?) {
        return Ok(());
    }
    let Ok(noted) = std::fs::read_to_string(note_of(dir)) else {
        return Err(format!(
            "{} was there before, so it was left alone. Move it, or choose another folder for GitHub repositories in Settings.",
            dir.display()
        ));
    };
    if noted != contents(dir)? {
        return Err(format!(
            "Files in {} were changed, so the copy was not replaced. Move or rename that folder to get a new copy.",
            dir.display()
        ));
    }
    Ok(())
}

/// Beside the copy, so it is not taken for one of the repo's files.
fn note_of(dir: &Path) -> PathBuf {
    let name = dir.file_name().unwrap_or_default().to_string_lossy();
    dir.with_file_name(format!(".{name}.agentcity"))
}

/// Changes whenever a file is added, removed, renamed or written.
fn contents(dir: &Path) -> Result<String, String> {
    fn walk(dir: &Path, root: &Path, files: &mut Vec<String>) -> std::io::Result<()> {
        for entry in std::fs::read_dir(dir)? {
            let entry = entry?;
            let name = entry.file_name();
            // Finder and git write these on their own.
            if name == ".DS_Store" || name == ".git" {
                continue;
            }
            let path = entry.path();
            if entry.file_type()?.is_dir() {
                walk(&path, root, files)?;
                continue;
            }
            let about = entry.metadata()?;
            let written = about.modified()?.duration_since(std::time::UNIX_EPOCH).unwrap_or_default();
            let relative = path.strip_prefix(root).unwrap_or(&path);
            files.push(format!("{}\n{}\n{}\n", relative.display(), about.len(), written.as_nanos()));
        }
        Ok(())
    }
    let mut files = Vec::new();
    walk(dir, dir, &mut files).map_err(|e| format!("Could not read {}: {e}", dir.display()))?;
    files.sort_unstable();
    // FNV-1a: the standard library's hash may change between versions of the app.
    let hash = files.iter().flat_map(|file| file.bytes()).fold(0xcbf2_9ce4_8422_2325_u64, |hash, byte| {
        (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3)
    });
    Ok(format!("{} files {hash:016x}\n", files.len()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_untouched_copy_is_replaced() {
        let place = std::env::temp_dir().join(format!("agentcity-place-{}", uuid::Uuid::new_v4()));
        let dir = place.join("owner").join("next.js");
        std::fs::create_dir_all(dir.join("src")).unwrap();
        std::fs::write(dir.join("src/a.ts"), "one").unwrap();
        assert!(check_replaceable(&dir).unwrap_err().contains("was there before"));

        note(&dir).unwrap();
        check_replaceable(&dir).unwrap();
        std::fs::write(dir.join(".DS_Store"), "x").unwrap();
        check_replaceable(&dir).unwrap();

        std::fs::write(dir.join("notes.md"), "mine").unwrap();
        assert!(check_replaceable(&dir).unwrap_err().contains("were changed"));
        std::fs::remove_file(dir.join("notes.md")).unwrap();
        check_replaceable(&dir).unwrap();
        std::fs::write(dir.join("src/a.ts"), "two").unwrap();
        // As long as before, so only its time tells, and some clocks stand still between two writes
        let file = std::fs::File::options().write(true).open(dir.join("src/a.ts")).unwrap();
        file.set_modified(std::time::SystemTime::now() + std::time::Duration::from_secs(1)).unwrap();
        assert!(check_replaceable(&dir).is_err());

        std::fs::remove_dir_all(&dir).unwrap();
        check_replaceable(&dir).unwrap();
        std::fs::remove_dir_all(place).unwrap();
    }

    #[test]
    fn the_chosen_folder_is_kept_and_can_be_undone() {
        let db = Database::new_in_memory().unwrap();
        let folder = std::env::temp_dir().canonicalize().unwrap();
        let chosen = choose(&db, Some(folder.clone())).unwrap();
        assert!(!chosen.is_default);
        load(&db);
        assert_eq!(current().unwrap().path, folder);
        assert!(choose(&db, Some(folder.join("not-there"))).is_err());
        assert!(choose(&db, None).unwrap().is_default);
        load(&Database::new_in_memory().unwrap());
    }
}
