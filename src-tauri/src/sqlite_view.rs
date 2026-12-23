//! Browsing SQLite files of any size, strictly read-only.
//!
//! Opening a table works out how to reach its rows by position; after that any
//! page is a few index lookups, so the last row of a huge table loads as fast as
//! the first. Search and sort cover the whole table, not just the visible rows.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use rusqlite::types::ValueRef;
use rusqlite::{Connection, OpenFlags, Row};
use serde_json::Value;

use crate::turns::{Turns, SUPERSEDED};

/// Tables with gaps in their row ids keep one id out of this many.
const STRIDE: usize = 256;
const MAX_ROWS_PER_READ: usize = 1_000;
const MAX_CELL_BYTES: usize = 1_000;
/// Searching or sorting keeps one id per row, so stop well before that gets big.
const MAX_ORDERED_ROWS: usize = 5_000_000;
/// Up to here the ids of a whole table are sorted in memory, which takes 8 bytes each for a moment.
const MAX_SORTED_ROWS: u64 = 20_000_000;
const MAX_CACHED: usize = 4;
/// Row counts beside the table list are a nicety; give up on slow ones.
const COUNT_TIME_LIMIT: Duration = Duration::from_secs(2);
/// Largest whole number a JavaScript number holds exactly.
const MAX_JS_INTEGER: u64 = 1 << 53;

static VIEWS: Mutex<Vec<Arc<View>>> = Mutex::new(Vec::new());
static OPENING: Turns = Turns::new();

#[derive(Debug, serde::Serialize)]
pub struct TableInfo {
    pub name: String,
    pub kind: String,
    pub sql: Option<String>,
}

#[derive(Debug, Clone, PartialEq, serde::Deserialize)]
pub struct Sort {
    pub column: String,
    #[serde(default)]
    pub descending: bool,
}

/// Which rows of which table, in what order.
#[derive(Debug, Clone, PartialEq, serde::Deserialize)]
pub struct Selection {
    pub table: String,
    #[serde(default)]
    pub query: String,
    pub sort: Option<Sort>,
}

#[derive(Debug, serde::Serialize)]
pub struct Opened {
    pub total: u64,
    pub truncated: bool,
}

#[derive(Debug, serde::Serialize)]
pub struct Page {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<Value>>,
}

struct View {
    path: PathBuf,
    selection: Selection,
    order: Order,
}

enum Order {
    /// Row ids without gaps: row `n` has id `first + n`.
    Dense { first: i64 },
    /// The id of every `STRIDE`th row.
    Sparse(Vec<i64>),
    /// Searched or sorted: the id of every row.
    Ids(Vec<i64>),
    /// Views and WITHOUT ROWID tables have no ids to seek to.
    Counted,
}

fn connect(path: &Path) -> Result<Connection, String> {
    if !path.is_file() {
        return Err("Not a regular file".into());
    }
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = Connection::open_with_flags(path, flags)
        .map_err(|e| format!("Not a valid SQLite database: {e}"))?;
    let _ = conn.busy_timeout(Duration::from_secs(2));
    Ok(conn)
}

fn quote(ident: &str) -> String {
    format!("\"{}\"", ident.replace('"', "\"\""))
}

pub fn tables(path: &Path) -> Result<Vec<TableInfo>, String> {
    let conn = connect(path)?;
    let mut stmt = conn
        .prepare(
            "SELECT name, type, sql FROM sqlite_master \
             WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' \
             ORDER BY type, name",
        )
        .map_err(|e| format!("Failed to list tables: {e}"))?;
    let tables = stmt
        .query_map([], |row| {
            Ok(TableInfo {
                name: row.get(0)?,
                kind: row.get(1)?,
                sql: row.get(2)?,
            })
        })
        .and_then(Iterator::collect::<Result<Vec<_>, _>>)
        .map_err(|e| format!("Failed to list tables: {e}"))?;
    Ok(tables)
}

/// Rows in a table, or `None` when counting takes too long.
pub fn count(path: &Path, table: &str) -> Result<Option<u64>, String> {
    let mut conn = connect(path)?;
    let deadline = Instant::now() + COUNT_TIME_LIMIT;
    conn.progress_handler(10_000, Some(move || Instant::now() >= deadline)).map_err(|e| e.to_string())?;
    let sql = format!("SELECT COUNT(*) FROM {}", quote(table));
    Ok(conn
        .query_row(&sql, [], |row| row.get::<_, i64>(0))
        .ok()
        .map(|n| n as u64))
}

/// Tests a cell for a piece of text, in any case.
struct Matcher {
    text: regex::bytes::Regex,
    /// Whether a number could contain it.
    numeric: bool,
}

impl Matcher {
    fn new(needle: &str) -> Self {
        let text = regex::bytes::RegexBuilder::new(&regex::escape(needle))
            .case_insensitive(true)
            .build()
            .expect("an escaped pattern is valid");
        Self {
            text,
            numeric: needle.bytes().all(|b| b"0123456789.-".contains(&b)),
        }
    }

    fn matches(&self, value: ValueRef) -> bool {
        match value {
            ValueRef::Text(bytes) => self.text.is_match(bytes),
            ValueRef::Integer(n) if self.numeric => self.text.is_match(n.to_string().as_bytes()),
            ValueRef::Real(f) if self.numeric => self.text.is_match(f.to_string().as_bytes()),
            _ => false,
        }
    }
}

/// The pieces of SQL a selection turns into.
struct Query {
    table: String,
    needle: String,
    columns: Vec<String>,
    from: String,
    filter: String,
    order_by: String,
    /// The name rows can be looked up by, if the table has row ids.
    rowid: Option<&'static str>,
    pattern: Option<String>,
}

impl Query {
    fn new(conn: &Connection, selection: &Selection) -> Result<Self, String> {
        let from = quote(&selection.table);
        let columns: Vec<String> = conn
            .prepare(&format!("SELECT * FROM {from} LIMIT 0"))
            .map_err(|e| format!("Failed to read table {}: {e}", selection.table))?
            .column_names()
            .map(String::from)
            .collect();
        let is_view = conn
            .query_row(
                "SELECT type = 'view' FROM sqlite_master WHERE name = ?1",
                [&selection.table],
                |r| r.get(0),
            )
            .unwrap_or(true);
        let rowid = ["_rowid_", "rowid", "oid"].into_iter().find(|name| {
            !is_view
                && !columns.iter().any(|c| c.eq_ignore_ascii_case(name))
                && conn
                    .prepare(&format!("SELECT {name} FROM {from} LIMIT 0"))
                    .is_ok()
        });

        let needle = selection.query.trim();
        let (filter, pattern) = if needle.is_empty() {
            (String::new(), None)
        } else {
            let escaped = needle
                .replace('\\', "\\\\")
                .replace('%', "\\%")
                .replace('_', "\\_");
            let matches: Vec<String> = columns
                .iter()
                .map(|c| quote(c))
                .map(|c| format!("(typeof({c}) <> 'blob' AND {c} LIKE ?1 ESCAPE '\\')"))
                .collect();
            (
                format!(" WHERE ({})", matches.join(" OR ")),
                Some(format!("%{escaped}%")),
            )
        };
        let mut order = Vec::new();
        if let Some(sort) = &selection.sort {
            if !columns.contains(&sort.column) {
                return Err(format!("No column named {}", sort.column));
            }
            order.push(format!(
                "{}{}",
                quote(&sort.column),
                if sort.descending { " DESC" } else { "" }
            ));
        }
        order.extend(rowid.map(String::from));
        let order_by = if order.is_empty() {
            String::new()
        } else {
            format!(" ORDER BY {}", order.join(", "))
        };
        Ok(Self {
            table: selection.table.clone(),
            needle: needle.to_string(),
            columns,
            from,
            filter,
            order_by,
            rowid,
            pattern,
        })
    }

    fn params(&self) -> Vec<&dyn rusqlite::ToSql> {
        self.pattern
            .iter()
            .map(|p| p as &dyn rusqlite::ToSql)
            .collect()
    }

    fn count(&self, conn: &Connection) -> rusqlite::Result<u64> {
        let sql = format!("SELECT COUNT(*) FROM {}{}", self.from, self.filter);
        conn.query_row(&sql, &*self.params(), |row| row.get::<_, i64>(0))
            .map(|n| n as u64)
    }

    /// Every selected row id in order, passed to `each` until it returns false.
    fn each_id(
        &self,
        conn: &Connection,
        rowid: &str,
        mut each: impl FnMut(i64) -> bool,
    ) -> rusqlite::Result<()> {
        // Comparing here takes half the time of LIKE on every column, and knows letters beyond ASCII.
        let searched = if self.needle.is_empty() {
            Vec::new()
        } else {
            self.searched_columns(conn)?
        };
        let matcher = Matcher::new(&self.needle);
        let columns: String = searched
            .iter()
            .map(|column| format!(", {column}"))
            .collect();
        let mut stmt = conn.prepare(&format!(
            "SELECT {rowid}{columns} FROM {}{}",
            self.from, self.order_by
        ))?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let matches = searched.is_empty()
                || (1..=searched.len())
                    .any(|i| row.get_ref(i).is_ok_and(|value| matcher.matches(value)));
            if matches && !each(row.get(0)?) {
                break;
            }
        }
        Ok(())
    }

    /// The columns to read for a search. Ones that may hold blobs are read only when they do not,
    /// so searching a table of pictures does not load the pictures.
    fn searched_columns(&self, conn: &Connection) -> rusqlite::Result<Vec<String>> {
        let mut stmt = conn.prepare("SELECT name, type FROM pragma_table_xinfo(?1)")?;
        let types: HashMap<String, String> = stmt
            .query_map([&self.table], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<Result<_, _>>()?;
        Ok(self
            .columns
            .iter()
            .map(|name| {
                let column = quote(name);
                let declared = types
                    .get(name)
                    .map(|t| t.to_ascii_uppercase())
                    .unwrap_or_default();
                if declared.is_empty() || declared.contains("BLOB") {
                    format!("CASE typeof({column}) WHEN 'blob' THEN NULL ELSE {column} END")
                } else {
                    column
                }
            })
            .collect())
    }

    fn order(&self, conn: &Connection, selected: bool) -> rusqlite::Result<(Order, Opened)> {
        let Some(rowid) = self.rowid else {
            return Ok((
                Order::Counted,
                Opened {
                    total: self.count(conn)?,
                    truncated: false,
                },
            ));
        };
        if selected {
            let mut ids = Vec::new();
            let mut truncated = false;
            self.each_id(conn, rowid, |id| {
                truncated = ids.len() == MAX_ORDERED_ROWS;
                if !truncated {
                    ids.push(id);
                }
                !truncated
            })?;
            let total = ids.len() as u64;
            return Ok((Order::Ids(ids), Opened { total, truncated }));
        }
        let total = self.count(conn)?;
        let edge = |f: &str| {
            conn.query_row(
                &format!("SELECT {f}({rowid}) FROM {}", self.from),
                [],
                |r| r.get::<_, Option<i64>>(0),
            )
        };
        if let (Some(first), Some(last)) = (edge("MIN")?, edge("MAX")?) {
            if last.checked_sub(first) == Some(total as i64 - 1) {
                return Ok((
                    Order::Dense { first },
                    Opened {
                        total,
                        truncated: false,
                    },
                ));
            }
        }
        if total <= MAX_SORTED_ROWS {
            // Without an order SQLite takes the ids from an index when there is one. In order it
            // reads the whole table, which for long texts is gigabytes instead of megabytes.
            let mut ids = conn
                .prepare(&format!("SELECT {rowid} FROM {}", self.from))?
                .query_map([], |row| row.get(0))?
                .collect::<rusqlite::Result<Vec<i64>>>()?;
            ids.sort_unstable();
            let total = ids.len() as u64;
            let ids = ids.into_iter().step_by(STRIDE).collect();
            return Ok((Order::Sparse(ids), Opened { total, truncated: false }));
        }
        let mut ids = Vec::new();
        let mut total = 0;
        self.each_id(conn, rowid, |id| {
            if usize::is_multiple_of(total, STRIDE) {
                ids.push(id);
            }
            total += 1;
            true
        })?;
        Ok((
            Order::Sparse(ids),
            Opened {
                total: total as u64,
                truncated: false,
            },
        ))
    }
}

/// Counts and orders the selected rows as the table is now. Later pages use this order until
/// the next `open`. A newer `open` on the same file stops an older one that is still running.
pub fn open(path: &Path, selection: &Selection) -> Result<Opened, String> {
    let turn = OPENING.take(path);
    let mut conn = connect(path)?;
    conn.progress_handler(100_000, Some(move || turn.is_over())).map_err(|e| e.to_string())?;
    let query = Query::new(&conn, selection)?;
    Ok(view(&conn, &query, path, selection)?.1)
}

fn view(
    conn: &Connection,
    query: &Query,
    path: &Path,
    selection: &Selection,
) -> Result<(Arc<View>, Opened), String> {
    let selected = query.pattern.is_some() || selection.sort.is_some();
    let (order, opened) =
        query
            .order(conn, selected)
            .map_err(|e| match e.sqlite_error_code() {
                Some(rusqlite::ErrorCode::OperationInterrupted) => SUPERSEDED.to_string(),
                _ => format!("Failed to read table {}: {e}", selection.table),
            })?;

    let view = Arc::new(View {
        path: path.to_path_buf(),
        selection: selection.clone(),
        order,
    });
    let mut views = VIEWS.lock().unwrap_or_else(|e| e.into_inner());
    views.retain(|old| old.path != view.path || old.selection != view.selection);
    views.insert(0, Arc::clone(&view));
    views.truncate(MAX_CACHED);
    Ok((view, opened))
}

/// The rows from position `offset` on. Works before `open` is done, only slower far into the table.
pub fn page(path: &Path, selection: &Selection, offset: u64, limit: usize) -> Result<Page, String> {
    let limit = limit.clamp(1, MAX_ROWS_PER_READ);
    let conn = connect(path)?;
    let query = Query::new(&conn, selection)?;
    let known = {
        let views = VIEWS.lock().unwrap_or_else(|e| e.into_inner());
        views
            .iter()
            .find(|v| v.path == path && v.selection == *selection)
            .cloned()
    };
    let view = match known {
        // LIKE only ignores case in ASCII, so a search that is no longer cached runs again.
        None if query.pattern.is_some() && query.rowid.is_some() => {
            Some(view(&conn, &query, path, selection)?.0)
        }
        known => known,
    };
    let rows = query
        .page(&conn, view.as_deref().map(|v| &v.order), offset, limit)
        .map_err(|e| format!("Failed to read rows from {}: {e}", selection.table))?;
    Ok(Page {
        columns: query.columns,
        rows,
    })
}

impl Query {
    fn page(
        &self,
        conn: &Connection,
        order: Option<&Order>,
        offset: u64,
        limit: usize,
    ) -> rusqlite::Result<Vec<Vec<Value>>> {
        let from = &self.from;
        let seek = |id: i64, skip: u64, rowid: &str| {
            let sql = format!(
                "SELECT * FROM {from} WHERE {rowid} >= ?1 ORDER BY {rowid} LIMIT ?2 OFFSET ?3"
            );
            self.collect(conn, &sql, &[&id, &(limit as i64), &(skip as i64)])
        };
        match (order, self.rowid) {
            (Some(Order::Dense { first }), Some(rowid)) => {
                seek(first.saturating_add_unsigned(offset), 0, rowid)
            }
            (Some(Order::Sparse(ids)), Some(rowid)) => match ids.get(offset as usize / STRIDE) {
                Some(&id) => seek(id, offset % STRIDE as u64, rowid),
                None => Ok(Vec::new()),
            },
            (Some(Order::Ids(ids)), Some(rowid)) => {
                let start = ids.len().min(offset as usize);
                let end = ids.len().min(start + limit);
                let mut stmt = conn.prepare(&format!("SELECT * FROM {from} WHERE {rowid} = ?1"))?;
                let mut rows = Vec::with_capacity(end - start);
                for id in &ids[start..end] {
                    let mut found = stmt.query([id])?;
                    // A row deleted since the table was opened keeps its place, empty.
                    rows.push(match found.next()? {
                        Some(row) => self.cells(row),
                        None => vec![Value::Null; self.columns.len()],
                    });
                }
                Ok(rows)
            }
            _ => {
                let sql = format!(
                    "SELECT * FROM {from}{}{} LIMIT {limit} OFFSET {}",
                    self.filter, self.order_by, offset
                );
                self.collect(conn, &sql, &self.params())
            }
        }
    }

    fn collect(
        &self,
        conn: &Connection,
        sql: &str,
        params: &[&dyn rusqlite::ToSql],
    ) -> rusqlite::Result<Vec<Vec<Value>>> {
        let mut stmt = conn.prepare(sql)?;
        let rows = stmt.query_map(params, |row| Ok(self.cells(row)))?;
        rows.collect()
    }

    fn cells(&self, row: &Row) -> Vec<Value> {
        (0..self.columns.len())
            .map(|i| row.get_ref(i).map_or(Value::Null, cell))
            .collect()
    }
}

fn cell(value: ValueRef) -> Value {
    match value {
        ValueRef::Null => Value::Null,
        // Sent as text when a JavaScript number would silently change the digits.
        ValueRef::Integer(n) if n.unsigned_abs() > MAX_JS_INTEGER => Value::String(n.to_string()),
        ValueRef::Integer(n) => n.into(),
        ValueRef::Real(f) if f.is_finite() => f.into(),
        ValueRef::Real(f) => Value::String(f.to_string()),
        ValueRef::Blob(bytes) => Value::String(format!("<BLOB {} bytes>", bytes.len())),
        ValueRef::Text(bytes) if bytes.len() > MAX_CELL_BYTES => Value::String(format!(
            "{}…",
            String::from_utf8_lossy(&bytes[..MAX_CELL_BYTES])
        )),
        ValueRef::Text(bytes) => Value::String(String::from_utf8_lossy(bytes).into_owned()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn database(name: &str, sql: &str) -> PathBuf {
        let path =
            std::env::temp_dir().join(format!("agentcity_sqlite_{}_{name}.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        Connection::open(&path).unwrap().execute_batch(sql).unwrap();
        path
    }

    fn all(table: &str) -> Selection {
        Selection {
            table: table.into(),
            query: String::new(),
            sort: None,
        }
    }

    fn numbers(rows: u32) -> String {
        format!(
            "CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT);
             WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < {rows})
             INSERT INTO t SELECT i, 'row ' || i FROM n;"
        )
    }

    #[test]
    fn reaches_rows_past_a_hundred_thousand() {
        let path = database("deep", &numbers(150_000));
        assert_eq!(open(&path, &all("t")).unwrap().total, 150_000);
        let page = page(&path, &all("t"), 149_998, 200).unwrap();
        assert_eq!(page.columns, ["id", "name"]);
        assert_eq!(
            page.rows,
            [
                [json!(149_999), json!("row 149999")],
                [json!(150_000), json!("row 150000")]
            ]
        );
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn positions_stay_right_when_row_ids_have_gaps() {
        let path = database(
            "gaps",
            &format!("{} DELETE FROM t WHERE id % 3 = 0;", numbers(3_000)),
        );
        let before_open = page(&path, &all("t"), 700, 2).unwrap().rows;
        assert_eq!(open(&path, &all("t")).unwrap().total, 2_000);
        assert_eq!(page(&path, &all("t"), 700, 2).unwrap().rows, before_open);
        assert_eq!(before_open[0][0], json!(1_051));
        assert!(page(&path, &all("t"), 5_000, 2).unwrap().rows.is_empty());
        std::fs::remove_file(path).unwrap();
    }

    /// `AGENTCITY_DB=file AGENTCITY_TABLE=name cargo test -- --ignored --nocapture opens_a_real`
    #[test]
    #[ignore = "needs a database"]
    fn opens_a_real_table() {
        let path = PathBuf::from(std::env::var("AGENTCITY_DB").unwrap());
        let selection = all(&std::env::var("AGENTCITY_TABLE").unwrap());
        let started = Instant::now();
        let opened = open(&path, &selection).unwrap();
        println!("{} rows opened in {:?}", opened.total, started.elapsed());
        let started = Instant::now();
        let last = page(&path, &selection, opened.total - 3, 200).unwrap();
        println!("the last rows in {:?}", started.elapsed());
        assert_eq!(last.rows.len(), 3);
    }

    #[test]
    fn searches_and_sorts_the_whole_table() {
        let path = database("find", &numbers(20_000));
        let selection = Selection {
            table: "t".into(),
            query: "ROW 1999".into(),
            sort: Some(Sort {
                column: "id".into(),
                descending: true,
            }),
        };
        assert_eq!(open(&path, &selection).unwrap().total, 11);
        let rows = page(&path, &selection, 0, 3).unwrap().rows;
        assert_eq!(
            rows.iter().map(|r| r[0].clone()).collect::<Vec<_>>(),
            [json!(19_999), json!(19_998), json!(19_997)]
        );
        let literal = Selection {
            query: "1%9".into(),
            ..all("t")
        };
        assert_eq!(
            open(&path, &literal).unwrap().total,
            0,
            "% is searched for, not a wildcard"
        );
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn a_search_finds_the_same_rows_after_it_left_the_cache() {
        let path = database(
            "evicted",
            "CREATE TABLE sqlite3_results (name TEXT);
             INSERT INTO sqlite3_results VALUES ('éclair'), ('bread'), ('ÉCLAIR');",
        );
        assert_eq!(tables(&path).unwrap()[0].name, "sqlite3_results");
        let search = Selection {
            query: "éclair".into(),
            ..all("sqlite3_results")
        };
        assert_eq!(open(&path, &search).unwrap().total, 2);
        VIEWS.lock().unwrap().retain(|view| view.path != path);
        let rows = page(&path, &search, 0, 10).unwrap().rows;
        assert_eq!(rows, [[json!("éclair")], [json!("ÉCLAIR")]]);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn search_reads_text_and_numbers_but_not_blobs() {
        let path = database(
            "kinds",
            "CREATE TABLE k (name TEXT, price REAL, data BLOB);
             INSERT INTO k VALUES ('ÉCLAIR', 2.5, x'636166c3a9'), ('tea', 12.25, 'café'), ('milk', 3, NULL);",
        );
        let found = |query: &str| {
            open(
                &path,
                &Selection {
                    query: query.into(),
                    ..all("k")
                },
            )
            .unwrap()
            .total
        };
        assert_eq!(found("éclair"), 1);
        assert_eq!(found("2.5"), 1);
        assert_eq!(found("2.25"), 1);
        assert_eq!(
            found("caf"),
            1,
            "text kept in a blob column is found, a blob is not"
        );
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn views_and_tables_without_row_ids_work_too() {
        let path = database(
            "plain",
            &format!(
                "{} CREATE VIEW v AS SELECT name FROM t WHERE id > 5;
                 CREATE TABLE w (k TEXT PRIMARY KEY) WITHOUT ROWID; INSERT INTO w VALUES ('b'), ('a');
                 CREATE TABLE shadow (_rowid_ TEXT, rowid TEXT, oid TEXT); INSERT INTO shadow VALUES ('x', 'y', 'z');",
                numbers(10)
            ),
        );
        assert_eq!(open(&path, &all("v")).unwrap().total, 5);
        assert_eq!(
            page(&path, &all("v"), 4, 9).unwrap().rows,
            [[json!("row 10")]]
        );
        assert_eq!(open(&path, &all("w")).unwrap().total, 2);
        assert_eq!(
            page(&path, &all("w"), 0, 9).unwrap().rows,
            [[json!("a")], [json!("b")]]
        );
        assert_eq!(open(&path, &all("shadow")).unwrap().total, 1);
        assert_eq!(page(&path, &all("shadow"), 0, 9).unwrap().rows.len(), 1);
        assert_eq!(count(&path, "t").unwrap(), Some(10));
        assert_eq!(tables(&path).unwrap().len(), 4);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn cells_keep_big_numbers_exact_and_clip_long_text() {
        let path = database(
            "cells",
            "CREATE TABLE c (a, b, c, d);
             INSERT INTO c VALUES (1234567890123456789, 1e999, x'00ff', printf('%.*c', 3000, 'x'));",
        );
        let row = &page(&path, &all("c"), 0, 1).unwrap().rows[0];
        assert_eq!(
            row[..3],
            [
                json!("1234567890123456789"),
                json!("inf"),
                json!("<BLOB 2 bytes>")
            ]
        );
        assert_eq!(row[3].as_str().unwrap().chars().count(), MAX_CELL_BYTES + 1);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn never_writes_to_the_file() {
        let path = database("readonly", &numbers(3));
        let conn = connect(&path).unwrap();
        assert!(conn.execute("DELETE FROM t", []).is_err());
        drop(conn);
        std::fs::remove_file(path).unwrap();
    }
}
