//! What the app did, line by line: the story around an entry in the error list.
//!
//! An installed app has no terminal, so without this file every `log::info!`
//! and `log::warn!` is lost. Like the error list it stays on this computer.

use std::fs::{File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use crate::errors::tidy;

/// The file starts over at this size; the one before it is kept as `.log.old`.
const MAX_BYTES: u64 = 2 * 1024 * 1024;
/// Our own progress, and only trouble from the libraries.
const FILTER: &str = "warn,agentcity=info";

/// A logger that writes to `path`, without secrets or the home folder's name.
pub fn open(path: &Path) -> io::Result<env_logger::Logger> {
    let file = LogFile::open(path)?;
    Ok(env_logger::Builder::new()
        .parse_filters(FILTER)
        .target(env_logger::Target::Pipe(Box::new(file)))
        .format(|out, line| {
            // Indented, so text from outside cannot pass for a line of its own.
            let text = tidy(&line.args().to_string()).replace('\n', "\n    ");
            let time = out.timestamp_millis();
            writeln!(out, "{time} {:<5} {}: {text}", line.level(), line.target())
        })
        .build())
}

struct LogFile {
    path: PathBuf,
    file: File,
    size: u64,
}

impl LogFile {
    fn open(path: &Path) -> io::Result<Self> {
        if let Some(folder) = path.parent() {
            std::fs::create_dir_all(folder)?;
        }
        let file = OpenOptions::new().create(true).append(true).open(path)?;
        let size = file.metadata()?.len();
        Ok(Self { path: path.to_path_buf(), file, size })
    }
}

/// `env_logger` hands over one whole line at a time.
impl Write for LogFile {
    fn write(&mut self, line: &[u8]) -> io::Result<usize> {
        if self.size >= MAX_BYTES {
            std::fs::rename(&self.path, self.path.with_extension("log.old"))?;
            *self = Self::open(&self.path)?;
        }
        self.file.write_all(line)?;
        self.size += line.len() as u64;
        Ok(line.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        self.file.flush()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use log::{Level, Log, Record};

    fn write(logger: &env_logger::Logger, level: Level, target: &str, text: &str) {
        logger.log(&Record::builder().level(level).target(target).args(format_args!("{text}")).build());
    }

    #[test]
    fn keeps_our_progress_and_library_trouble_without_secrets() {
        let folder = std::env::temp_dir().join(format!("log-file-{}", uuid::Uuid::new_v4()));
        let path = folder.join("app.log");
        let logger = open(&path).unwrap();
        let ours = module_path!();
        write(&logger, Level::Info, ours, "cloned https://me:hunter2@example.com/a.git\nERROR forged");
        write(&logger, Level::Debug, ours, "too detailed");
        write(&logger, Level::Info, "hyper", "library chatter");
        write(&logger, Level::Warn, "hyper", "library trouble");

        let text = std::fs::read_to_string(&path).unwrap();
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(lines.len(), 3, "{text}");
        assert!(lines[0].contains("INFO") && lines[0].contains("cloned") && !text.contains("hunter2"), "{text}");
        assert_eq!(lines[1], "    ERROR forged");
        assert!(lines[2].ends_with("WARN  hyper: library trouble"), "{text}");
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_full_file_starts_over_and_keeps_the_one_before() {
        let folder = std::env::temp_dir().join(format!("log-file-{}", uuid::Uuid::new_v4()));
        let path = folder.join("app.log");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(&path, vec![b'x'; MAX_BYTES as usize]).unwrap();
        let mut file = LogFile::open(&path).unwrap();
        file.write_all(b"first\n").unwrap();
        file.write_all(b"second\n").unwrap();

        assert_eq!(std::fs::read_to_string(&path).unwrap(), "first\nsecond\n");
        assert_eq!(std::fs::metadata(folder.join("app.log.old")).unwrap().len(), MAX_BYTES);
        std::fs::remove_dir_all(folder).unwrap();
    }
}
