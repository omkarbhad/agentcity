//! Lets a newer request for a file stop an older one that is still reading it.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

/// The error an older request ends with. Expected, so it is not recorded.
pub const SUPERSEDED: &str = "Replaced by a newer request";

pub struct Turns(Mutex<BTreeMap<PathBuf, u64>>);

pub struct Turn {
    turns: &'static Turns,
    path: PathBuf,
    number: u64,
}

impl Turns {
    pub const fn new() -> Self {
        Self(Mutex::new(BTreeMap::new()))
    }

    pub fn take(&'static self, path: &Path) -> Turn {
        let mut latest = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let number = latest.entry(path.to_path_buf()).or_insert(0);
        *number += 1;
        Turn {
            turns: self,
            path: path.to_path_buf(),
            number: *number,
        }
    }
}

impl Turn {
    /// Whether someone has taken a turn on the same file since.
    pub fn is_over(&self) -> bool {
        let latest = self.turns.0.lock().unwrap_or_else(PoisonError::into_inner);
        latest.get(&self.path) != Some(&self.number)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_newer_turn_ends_only_older_ones_on_the_same_file() {
        static TURNS: Turns = Turns::new();
        let first = TURNS.take(Path::new("a"));
        let other = TURNS.take(Path::new("b"));
        assert!(!first.is_over());
        let second = TURNS.take(Path::new("a"));
        assert!(first.is_over() && !second.is_over() && !other.is_over());
    }
}
