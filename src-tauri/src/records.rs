//! Any line of a text file, or any row of a CSV, without loading the file.
//!
//! Opening a file scans it once and remembers where every 256th row starts, so a
//! row is one seek and a short read away however big the file is.

use std::fs::File;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::SystemTime;

use memchr::{memchr, memchr2};
use regex::bytes::{Regex, RegexBuilder};

use crate::turns::{Turns, SUPERSEDED};

const STRIDE: u64 = 256;
const BUFFER_BYTES: usize = 1024 * 1024;
const MAX_ROWS_PER_READ: usize = 1_000;
/// Longer rows are clipped; a row read on its own may be `MAX_SINGLE_ROW_BYTES`.
const MAX_ROW_BYTES: usize = 16 * 1024;
const MAX_SINGLE_ROW_BYTES: usize = 8 * 1024 * 1024;
const MAX_SEARCHED_ROW_BYTES: usize = 1024 * 1024;
const MAX_MATCHES: usize = 1_000_000;
const MAX_CACHED: usize = 4;

static LEVEL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i-u)\b(?:FATAL|CRITICAL|CRIT|PANIC|EMERG|ALERT|ERROR|ERR|WARNING|WARN|INFO|NOTICE|DEBUG|TRACE|VERBOSE)\b",
    )
    .expect("valid level pattern")
});

/// The first level word of a line decides its level, as in the log viewer. Its first letter says which.
fn level_of(line: &[u8]) -> Option<&'static str> {
    let word = LEVEL.find(line)?.as_bytes();
    Some(match word[0].to_ascii_uppercase() {
        b'W' => "warn",
        b'I' | b'N' => "info",
        b'D' | b'T' | b'V' => "debug",
        _ => "error",
    })
}

static CACHE: Mutex<Vec<Arc<Index>>> = Mutex::new(Vec::new());
static SEARCHES: Turns = Turns::new();

struct Index {
    path: PathBuf,
    quoted: bool,
    modified: Option<SystemTime>,
    size: u64,
    total: u64,
    /// Byte offset of rows 0, 256, 512, …
    offsets: Vec<u64>,
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Opened {
    pub total: u64,
    pub size: u64,
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    pub rows: Vec<u64>,
    pub truncated: bool,
}

/// Finds row ends. With `quoted`, a line break inside a quoted CSV cell does not end the row;
/// a quote only opens a cell at its start, so a stray `5"` stays plain text.
struct RowEnds {
    quoted: bool,
    in_quotes: bool,
    last_quote_closed: bool,
    prev: u8,
}

impl RowEnds {
    fn new(quoted: bool) -> Self {
        Self {
            quoted,
            in_quotes: false,
            last_quote_closed: false,
            prev: b'\n',
        }
    }

    /// Index of the line break that ends the current row, if it is in `buf`.
    fn next(&mut self, buf: &[u8]) -> Option<usize> {
        if !self.quoted {
            return memchr(b'\n', buf);
        }
        let mut from = 0;
        while let Some(at) = memchr2(b'\n', b'"', &buf[from..]).map(|i| i + from) {
            let before = if at > 0 { buf[at - 1] } else { self.prev };
            if buf[at] == b'\n' {
                if !self.in_quotes {
                    self.prev = b'\n';
                    self.last_quote_closed = false;
                    return Some(at);
                }
            } else if self.in_quotes {
                self.in_quotes = false;
                self.last_quote_closed = true;
            } else {
                let escaped = before == b'"' && self.last_quote_closed;
                self.in_quotes =
                    escaped || matches!(before, b',' | b'\t' | b';' | b'|' | b'\n' | b'\r');
                self.last_quote_closed = false;
            }
            from = at + 1;
        }
        if let Some(&last) = buf.last() {
            self.prev = last;
        }
        None
    }
}

struct Rows {
    reader: BufReader<File>,
    quoted: bool,
}

impl Rows {
    fn open(path: &Path, quoted: bool) -> Result<Self, String> {
        let file =
            File::open(path).map_err(|e| format!("Failed to read {}: {e}", path.display()))?;
        Ok(Self {
            reader: BufReader::with_capacity(BUFFER_BYTES, file),
            quoted,
        })
    }

    /// Goes to a row that started at `offset` when the file was indexed.
    fn seek(&mut self, offset: u64) -> Result<(), String> {
        self.reader
            .seek(SeekFrom::Start(offset.saturating_sub(1)))
            .map_err(|e| e.to_string())?;
        let mut before = [0];
        // Appending to a file keeps its rows in place; rewriting it does not.
        if offset > 0 && (self.reader.read_exact(&mut before).is_err() || before != *b"\n") {
            return Err("This file changed while it was open. Open it again to see it.".into());
        }
        Ok(())
    }

    /// Consumes one row, keeping at most `keep` bytes of it in `row`. Returns the bytes
    /// consumed; 0 at the end of the file.
    fn next(&mut self, row: &mut Vec<u8>, keep: usize) -> Result<u64, String> {
        row.clear();
        let mut ends = RowEnds::new(self.quoted);
        let mut consumed = 0u64;
        loop {
            let buf = self.reader.fill_buf().map_err(|e| e.to_string())?;
            if buf.is_empty() {
                return Ok(consumed);
            }
            let end = ends.next(buf);
            let bytes = &buf[..end.unwrap_or(buf.len())];
            row.extend_from_slice(&bytes[..bytes.len().min(keep.saturating_sub(row.len()))]);
            let used = end.map_or(buf.len(), |at| at + 1);
            consumed += used as u64;
            self.reader.consume(used);
            if end.is_some() {
                return Ok(consumed);
            }
        }
    }
}

fn build(path: &Path, quoted: bool) -> Result<Index, String> {
    let meta =
        std::fs::metadata(path).map_err(|e| format!("Failed to read {}: {e}", path.display()))?;
    if !meta.is_file() {
        return Err(format!("Not a file: {}", path.display()));
    }
    let mut rows = Rows::open(path, quoted)?;
    let mut index = Index {
        path: path.to_path_buf(),
        quoted,
        modified: meta.modified().ok(),
        size: meta.len(),
        total: 0,
        offsets: Vec::new(),
    };
    let mut skipped = Vec::new();
    let mut offset = 0;
    // Stop at the size seen above, so a log that grows while it is read has a fixed length.
    while offset < index.size {
        let used = rows.next(&mut skipped, 0)?;
        if used == 0 {
            break;
        }
        if index.total.is_multiple_of(STRIDE) {
            index.offsets.push(offset);
        }
        index.total += 1;
        offset += used;
    }
    Ok(index)
}

fn cached(path: &Path, quoted: bool) -> Option<Arc<Index>> {
    let cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    cache
        .iter()
        .find(|index| index.path == path && index.quoted == quoted)
        .cloned()
}

fn build_and_cache(path: &Path, quoted: bool) -> Result<Arc<Index>, String> {
    let index = Arc::new(build(path, quoted)?);
    let mut cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    cache.retain(|old| old.path != path || old.quoted != quoted);
    cache.insert(0, Arc::clone(&index));
    cache.truncate(MAX_CACHED);
    Ok(index)
}

/// Row count of the file as it is now. Later reads keep using this index until the next `open`.
pub fn open(path: &Path, quoted: bool) -> Result<Opened, String> {
    let meta =
        std::fs::metadata(path).map_err(|e| format!("Failed to read {}: {e}", path.display()))?;
    let index = match cached(path, quoted) {
        Some(index) if index.size == meta.len() && index.modified == meta.modified().ok() => index,
        _ => build_and_cache(path, quoted)?,
    };
    Ok(Opened {
        total: index.total,
        size: index.size,
    })
}

/// The text of the given rows, in the order asked. Rows past the end come back empty.
pub fn read(path: &Path, quoted: bool, wanted: &[u64]) -> Result<Vec<String>, String> {
    if wanted.len() > MAX_ROWS_PER_READ {
        return Err(format!(
            "At most {MAX_ROWS_PER_READ} rows can be read at once"
        ));
    }
    let index = match cached(path, quoted) {
        Some(index) => index,
        None => build_and_cache(path, quoted)?,
    };
    let keep = if wanted.len() == 1 {
        MAX_SINGLE_ROW_BYTES
    } else {
        MAX_ROW_BYTES
    };
    let mut rows = Rows::open(path, quoted)?;
    let mut position = 0;
    let mut bytes = Vec::new();
    let mut out = Vec::with_capacity(wanted.len());
    for &row in wanted {
        if row >= index.total {
            out.push(String::new());
            continue;
        }
        if row < position || row - position >= STRIDE {
            let anchor = row / STRIDE;
            rows.seek(index.offsets[anchor as usize])?;
            position = anchor * STRIDE;
        }
        while position < row {
            rows.next(&mut bytes, 0)?;
            position += 1;
        }
        // One byte more than is shown tells a clipped row from one that just fits.
        rows.next(&mut bytes, keep + 1)?;
        position += 1;
        out.push(row_text(&bytes, row == 0, keep));
    }
    Ok(out)
}

fn row_text(bytes: &[u8], first: bool, keep: usize) -> String {
    let bytes = if first {
        bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes)
    } else {
        bytes
    };
    if bytes.len() > keep {
        let mut text = String::from_utf8_lossy(&bytes[..keep]).into_owned();
        text.push('…');
        return text;
    }
    String::from_utf8_lossy(bytes.strip_suffix(b"\r").unwrap_or(bytes)).into_owned()
}

/// Rows from `skip` on that contain `query` (any case) and, when given, are of log `level`.
/// A newer search of the same file stops an older one that is still running.
pub fn find(
    path: &Path,
    quoted: bool,
    query: &str,
    level: Option<&str>,
    skip: u64,
) -> Result<Found, String> {
    let turn = SEARCHES.take(path);
    let needle = RegexBuilder::new(&regex::escape(query))
        .case_insensitive(true)
        .build()
        .map_err(|e| e.to_string())?;
    let total = match cached(path, quoted) {
        Some(index) => index.total,
        None => build_and_cache(path, quoted)?.total,
    };
    let mut rows = Rows::open(path, quoted)?;
    let mut bytes = Vec::new();
    let mut found = Found {
        rows: Vec::new(),
        truncated: false,
    };
    for row in 0..total {
        if row.is_multiple_of(4_096) && turn.is_over() {
            return Err(SUPERSEDED.into());
        }
        if rows.next(&mut bytes, MAX_SEARCHED_ROW_BYTES)? == 0 {
            break;
        }
        if row < skip || !needle.is_match(&bytes) || (level.is_some() && level_of(&bytes) != level)
        {
            continue;
        }
        if found.rows.len() == MAX_MATCHES {
            found.truncated = true;
            break;
        }
        found.rows.push(row);
    }
    Ok(found)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_file(name: &str, content: &[u8]) -> PathBuf {
        let path =
            std::env::temp_dir().join(format!("agentcity_records_{}_{name}", std::process::id()));
        std::fs::write(&path, content).unwrap();
        path
    }

    #[test]
    fn reads_any_row_of_a_long_file() {
        let text: String = (0..10_000).map(|i| format!("line {i}\r\n")).collect();
        let path = temp_file("long.log", text.as_bytes());
        assert_eq!(open(&path, false).unwrap().total, 10_000);
        let rows = read(&path, false, &[0, 1, 255, 256, 9_999, 5_000, 10_000]).unwrap();
        assert_eq!(
            rows,
            [
                "line 0",
                "line 1",
                "line 255",
                "line 256",
                "line 9999",
                "line 5000",
                ""
            ]
        );
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn last_row_counts_with_or_without_a_line_break() {
        for (name, text, total) in [
            ("a", "", 0),
            ("b", "x", 1),
            ("c", "x\n", 1),
            ("d", "x\n\ny", 3),
        ] {
            let path = temp_file(name, text.as_bytes());
            assert_eq!(open(&path, false).unwrap().total, total, "{text:?}");
            std::fs::remove_file(path).unwrap();
        }
    }

    #[test]
    fn quoted_cells_may_hold_line_breaks_and_quotes() {
        let csv = "id,note\n1,\"two\nlines\"\n2,\"says \"\"hi\"\"\n\"\n3,5\" pipe\n4,\"\"\n";
        let path = temp_file("cells.csv", csv.as_bytes());
        assert_eq!(open(&path, true).unwrap().total, 5);
        let rows = read(&path, true, &[1, 2, 3, 4]).unwrap();
        assert_eq!(
            rows,
            [
                "1,\"two\nlines\"",
                "2,\"says \"\"hi\"\"\n\"",
                "3,5\" pipe",
                "4,\"\""
            ]
        );
        assert_eq!(find(&path, true, "LINES", None, 1).unwrap().rows, [1]);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn quotes_split_across_read_buffers_still_close() {
        let mut ends = RowEnds::new(true);
        assert_eq!(ends.next(b"a,\"x\""), None);
        assert_eq!(
            ends.next(b"\"y\n"),
            None,
            "an escaped quote keeps the cell open"
        );
        assert_eq!(ends.next(b"z\"\n"), Some(2));
    }

    #[test]
    fn a_rewritten_file_is_noticed_and_a_longer_one_still_reads() {
        let rows = |n: usize| (0..n).map(|i| format!("line {i}\n")).collect::<String>();
        let path = temp_file("rewritten.log", rows(1_000).as_bytes());
        open(&path, false).unwrap();
        std::fs::write(&path, rows(2_000)).unwrap();
        assert_eq!(read(&path, false, &[600]).unwrap(), ["line 600"]);
        for text in ["short\n".to_string(), "x".repeat(100_000)] {
            std::fs::write(&path, text).unwrap();
            assert!(read(&path, false, &[600]).unwrap_err().contains("changed"));
        }
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn finds_by_text_and_by_first_level_word() {
        let log = "INFO no ERROR here\nERROR disk full\nwarning: low disk\nplain\n";
        let path = temp_file("levels.log", log.as_bytes());
        assert_eq!(find(&path, false, "", Some("error"), 0).unwrap().rows, [1]);
        assert_eq!(find(&path, false, "DISK", None, 0).unwrap().rows, [1, 2]);
        assert_eq!(
            find(&path, false, "disk", Some("warn"), 0).unwrap().rows,
            [2]
        );
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn clips_long_rows_unless_read_alone() {
        let path = temp_file(
            "wide.txt",
            format!("{}\nshort\n", "é".repeat(20_000)).as_bytes(),
        );
        let both = read(&path, false, &[0, 1]).unwrap();
        assert!(both[0].ends_with('…') && both[0].len() < 20_000);
        assert_eq!(both[1], "short");
        assert_eq!(read(&path, false, &[0]).unwrap()[0].chars().count(), 20_000);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn open_notices_a_changed_file() {
        let path = temp_file("grows.log", b"a\n");
        assert_eq!(open(&path, false).unwrap().total, 1);
        std::fs::write(&path, b"a\nb\nc\n").unwrap();
        assert_eq!(open(&path, false).unwrap().total, 3);
        std::fs::remove_file(path).unwrap();
    }
}
