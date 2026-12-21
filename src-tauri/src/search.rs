use ignore::{ParallelVisitor, ParallelVisitorBuilder, WalkBuilder, WalkState};
use serde::{Deserialize, Serialize};
use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::Read;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

const MAX_CONTENT_FILE_BYTES: u64 = 256 * 1024;
const MAX_MATCHES_PER_FILE: usize = 2;
const MAX_CONTENT_CANDIDATES: usize = 240;
const MAX_SNIPPET_CHARS: usize = 140;
const MAX_WALK_FILES: usize = 45_000;
const SEARCH_TIME_BUDGET: Duration = Duration::from_millis(900);

static SEARCH_GENERATION: AtomicU64 = AtomicU64::new(0);

const SKIP_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    ".next",
    ".nuxt",
    ".svelte-kit",
    ".turbo",
    ".cache",
    "__pycache__",
    ".venv",
    "venv",
    "dist",
    "build",
    "out",
    ".DS_Store",
    ".pnpm-store",
    ".yarn",
    "Pods",
    "DerivedData",
    "coverage",
];

const BINARY_EXTENSIONS: &[&str] = &[
    "png", "jpg", "jpeg", "gif", "webp", "ico", "bmp", "tiff", "avif", "icns", "heic",
    "mp3", "mp4", "mov", "avi", "mkv", "wav", "ogg", "flac", "webm", "m4a",
    "pdf", "zip", "tar", "gz", "tgz", "bz2", "xz", "7z", "rar", "jar", "war",
    "woff", "woff2", "ttf", "otf", "eot",
    "exe", "dll", "so", "dylib", "a", "o", "obj", "bin", "wasm", "pyc", "class",
    "db", "sqlite", "sqlite3", "parquet", "arrow", "npy", "npz", "pt", "pth", "onnx", "safetensors",
    "dmg", "pkg", "deb", "rpm", "appimage",
    "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp", "pages", "numbers", "key",
    "lock", "map",
];

const STOP_WORDS: &[&str] = &[
    "a", "an", "and", "are", "as", "at", "be", "by", "can", "do", "does", "for",
    "from", "how", "i", "in", "is", "it", "me", "my", "of", "on", "or",
    "show", "tell", "that", "the", "this", "to", "what", "where", "which", "who",
    "why", "with", "find", "search", "file", "files", "folder", "folders", "all",
];

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum SearchMode {
    #[default]
    All,
    Files,
    Content,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileSearchHit {
    pub path: String,
    pub name: String,
    pub dir: String,
    pub score: i32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentSearchHit {
    pub path: String,
    pub name: String,
    pub dir: String,
    pub line: usize,
    pub column: usize,
    pub before: String,
    pub matched: String,
    pub after: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSearchResult {
    pub folders: Vec<FileSearchHit>,
    pub files: Vec<FileSearchHit>,
    pub content: Vec<ContentSearchHit>,
    pub scanned_files: usize,
    pub truncated: bool,
    pub elapsed_ms: u64,
}

struct ContentCandidate {
    hit: ContentSearchHit,
    base_score: f32,
    matched_terms: Vec<usize>,
    path_lower: String,
    name_lower: String,
}

pub fn search_workspace(
    root: &Path,
    query: &str,
    mode: SearchMode,
    max_files: usize,
    max_content: usize,
    case_sensitive: bool,
) -> WorkspaceSearchResult {
    let started = Instant::now();
    let gen = SEARCH_GENERATION.fetch_add(1, Ordering::Relaxed) + 1;
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return WorkspaceSearchResult {
            folders: Vec::new(),
            files: Vec::new(),
            content: Vec::new(),
            scanned_files: 0,
            truncated: false,
            elapsed_ms: 0,
        };
    }

    let query_cmp = if case_sensitive {
        trimmed.to_string()
    } else {
        trimmed.to_lowercase()
    };
    let terms = extract_terms(trimmed, case_sensitive);
    let term_refs: Vec<&str> = terms.iter().map(String::as_str).collect();

    let want_files = mode == SearchMode::All || mode == SearchMode::Files;
    let want_content = (mode == SearchMode::Content && !trimmed.is_empty())
        || (mode == SearchMode::All && trimmed.chars().count() >= 2);

    let max_files = max_files.clamp(1, 200);
    let max_content = max_content.clamp(1, 200);

    #[derive(Default)]
    struct SearchAccumulator {
        folder_hits: Vec<FileSearchHit>,
        file_hits: Vec<FileSearchHit>,
        content_candidates: Vec<ContentCandidate>,
        term_doc_freq: HashMap<usize, usize>,
    }

    struct SharedSearchCtx<'a> {
        root: &'a Path,
        query_cmp: &'a str,
        term_refs: &'a [&'a str],
        case_sensitive: bool,
        want_files: bool,
        want_content: bool,
        started: Instant,
        gen: u64,
        scanned_files: AtomicUsize,
        content_count: AtomicUsize,
        truncated: AtomicBool,
        acc: Mutex<SearchAccumulator>,
    }

    struct SearchWorker<'a> {
        ctx: &'a SharedSearchCtx<'a>,
        read_buf: Vec<u8>,
        folder_hits: Vec<FileSearchHit>,
        file_hits: Vec<FileSearchHit>,
        content_candidates: Vec<ContentCandidate>,
        term_doc_freq: HashMap<usize, usize>,
    }

    impl Drop for SearchWorker<'_> {
        fn drop(&mut self) {
            if self.folder_hits.is_empty()
                && self.file_hits.is_empty()
                && self.content_candidates.is_empty()
                && self.term_doc_freq.is_empty()
            {
                return;
            }
            if let Ok(mut guard) = self.ctx.acc.lock() {
                guard.folder_hits.append(&mut self.folder_hits);
                guard.file_hits.append(&mut self.file_hits);
                guard.content_candidates.append(&mut self.content_candidates);
                for (ti, df) in self.term_doc_freq.drain() {
                    *guard.term_doc_freq.entry(ti).or_insert(0) += df;
                }
            }
        }
    }

    impl ParallelVisitor for SearchWorker<'_> {
        fn visit(&mut self, entry: Result<ignore::DirEntry, ignore::Error>) -> WalkState {
            let Ok(entry) = entry else {
                return WalkState::Continue;
            };
            let is_dir = entry.file_type().is_some_and(|ft| ft.is_dir());
            let is_file = entry.file_type().is_some_and(|ft| ft.is_file());

            if is_dir {
                if self.ctx.want_files && entry.depth() > 0 {
                    if let Ok(rel) = entry.path().strip_prefix(self.ctx.root) {
                        let rel_posix = to_posix(rel);
                        if !rel_posix.is_empty() {
                            let name = rel
                                .file_name()
                                .and_then(|n| n.to_str())
                                .unwrap_or(&rel_posix);
                            if let Some(score) = score_path(
                                &rel_posix,
                                name,
                                self.ctx.query_cmp,
                                self.ctx.term_refs,
                                self.ctx.case_sensitive,
                            ) {
                                let dir = rel.parent().map(to_posix).unwrap_or_default();
                                let name = name.to_string();
                                self.folder_hits.push(FileSearchHit {
                                    path: rel_posix,
                                    name,
                                    dir,
                                    score,
                                });
                            }
                        }
                    }
                }
                return WalkState::Continue;
            }
            if !is_file {
                return WalkState::Continue;
            }

            let count = self.ctx.scanned_files.fetch_add(1, Ordering::Relaxed) + 1;
            if count.is_multiple_of(64)
                && (SEARCH_GENERATION.load(Ordering::Relaxed) != self.ctx.gen
                    || self.ctx.started.elapsed() > SEARCH_TIME_BUDGET)
            {
                self.ctx.truncated.store(true, Ordering::Relaxed);
                return WalkState::Quit;
            }
            if count > MAX_WALK_FILES {
                self.ctx.truncated.store(true, Ordering::Relaxed);
                return WalkState::Quit;
            }

            let abs_path = entry.path();
            let Ok(rel) = abs_path.strip_prefix(self.ctx.root) else {
                return WalkState::Continue;
            };
            let rel_posix = to_posix(rel);
            let name = rel
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or(&rel_posix);

            if self.ctx.want_files {
                if let Some(score) = score_path(
                    &rel_posix,
                    name,
                    self.ctx.query_cmp,
                    self.ctx.term_refs,
                    self.ctx.case_sensitive,
                ) {
                    let dir = rel.parent().map(to_posix).unwrap_or_default();
                    self.file_hits.push(FileSearchHit {
                        path: rel_posix.clone(),
                        name: name.to_string(),
                        dir,
                        score,
                    });
                }
            }

            if self.ctx.want_content
                && self.ctx.content_count.load(Ordering::Relaxed) < MAX_CONTENT_CANDIDATES
                && !is_likely_binary_ext(abs_path)
            {
                if let Ok(meta) = entry.metadata() {
                    if meta.len() > 0 && meta.len() <= MAX_CONTENT_FILE_BYTES {
                        let prev_len = self.content_candidates.len();
                        collect_content_candidates(
                            abs_path,
                            rel,
                            &rel_posix,
                            name,
                            self.ctx.query_cmp,
                            self.ctx.term_refs,
                            self.ctx.case_sensitive,
                            &mut self.read_buf,
                            &mut self.content_candidates,
                            &mut self.term_doc_freq,
                        );
                        let added = self.content_candidates.len() - prev_len;
                        if added > 0 {
                            self.ctx.content_count.fetch_add(added, Ordering::Relaxed);
                        }
                    }
                }
            }

            WalkState::Continue
        }
    }

    struct SearchVisitorBuilder<'a> {
        ctx: &'a SharedSearchCtx<'a>,
    }

    impl<'s> ParallelVisitorBuilder<'s> for SearchVisitorBuilder<'s> {
        fn build(&mut self) -> Box<dyn ParallelVisitor + 's> {
            Box::new(SearchWorker {
                ctx: self.ctx,
                read_buf: Vec::with_capacity(64 * 1024),
                folder_hits: Vec::with_capacity(16),
                file_hits: Vec::with_capacity(32),
                content_candidates: Vec::with_capacity(16),
                term_doc_freq: HashMap::new(),
            })
        }
    }

    let threads = std::thread::available_parallelism()
        .map(|n| n.get().clamp(2, 8))
        .unwrap_or(4);

    let mut builder = WalkBuilder::new(root);
    builder
        .threads(threads)
        .hidden(false)
        .git_ignore(true)
        .git_global(true)
        .git_exclude(true)
        .ignore(true)
        .follow_links(false)
        .filter_entry(|entry| {
            if entry.depth() == 0 {
                return true;
            }
            if let Some(name) = entry.file_name().to_str() {
                if entry.file_type().is_some_and(|ft| ft.is_dir()) && SKIP_DIRS.contains(&name) {
                    return false;
                }
            }
            true
        });

    let ctx = SharedSearchCtx {
        root,
        query_cmp: &query_cmp,
        term_refs: &term_refs,
        case_sensitive,
        want_files,
        want_content,
        started,
        gen,
        scanned_files: AtomicUsize::new(0),
        content_count: AtomicUsize::new(0),
        truncated: AtomicBool::new(false),
        acc: Mutex::new(SearchAccumulator::default()),
    };

    let mut visitor_builder = SearchVisitorBuilder { ctx: &ctx };
    builder.build_parallel().visit(&mut visitor_builder);

    let scanned_files = ctx.scanned_files.load(Ordering::Relaxed).min(MAX_WALK_FILES);
    let mut truncated = ctx.truncated.load(Ordering::Relaxed);
    let acc = ctx.acc.into_inner().unwrap_or_else(|e| e.into_inner());
    let mut folder_hits = acc.folder_hits;
    let mut file_hits = acc.file_hits;
    let content_candidates = acc.content_candidates;
    let term_doc_freq = acc.term_doc_freq;

    // ── Rerank folder hits ──
    let max_folders = max_files.min(25);
    if folder_hits.len() > max_folders {
        truncated = true;
    }
    folder_hits.sort_by(|a, b| {
        b.score
            .cmp(&a.score)
            .then_with(|| a.path.len().cmp(&b.path.len()))
            .then_with(|| a.path.cmp(&b.path))
    });
    folder_hits.truncate(max_folders);

    // ── Rerank file hits ──
    if file_hits.len() > max_files {
        truncated = true;
    }
    file_hits.sort_by(|a, b| {
        b.score
            .cmp(&a.score)
            .then_with(|| a.path.len().cmp(&b.path.len()))
            .then_with(|| a.path.cmp(&b.path))
    });
    file_hits.truncate(max_files);

    // ── Rerank content candidates with IDF + path relevance + noise demotion ──
    if content_candidates.len() > max_content {
        truncated = true;
    }
    let n_docs = (scanned_files.max(1)) as f32;
    let terms_lower: Vec<Cow<'_, str>> = term_refs
        .iter()
        .map(|&t| {
            if case_sensitive {
                Cow::Owned(t.to_lowercase())
            } else {
                Cow::Borrowed(t)
            }
        })
        .collect();
    let mut ranked_content: Vec<(f32, ContentSearchHit)> = content_candidates
        .into_iter()
        .map(|cand| {
            let mut score = cand.base_score;

            // IDF boost: rare terms outweigh common words
            let mut idf = 0.0f32;
            for &ti in &cand.matched_terms {
                let df = (*term_doc_freq.get(&ti).unwrap_or(&1)) as f32;
                idf += ((n_docs - df + 0.5) / (df + 0.5) + 1.0).ln().max(0.2);
            }
            score *= 1.0 + idf * 0.25;

            // Multi-term coverage boost
            if term_refs.len() > 1 {
                let ratio = (cand.matched_terms.len() as f32) / (term_refs.len() as f32);
                score *= 0.45 + 0.85 * ratio;
            }

            // Path/filename relevance boost
            for t_low in &terms_lower {
                if cand.name_lower.contains(t_low.as_ref()) {
                    score += 18.0;
                } else if cand.path_lower.contains(t_low.as_ref()) {
                    score += 7.0;
                }
            }

            // Demote noisy/generated/asset/test files so real source & docs rank first
            score *= path_quality_multiplier(&cand.path_lower, &cand.name_lower);

            (score, cand.hit)
        })
        .collect();

    ranked_content.sort_by(|a, b| {
        b.0.partial_cmp(&a.0)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.1.path.cmp(&b.1.path))
            .then_with(|| a.1.line.cmp(&b.1.line))
    });
    ranked_content.truncate(max_content);
    let content: Vec<ContentSearchHit> = ranked_content.into_iter().map(|(_, h)| h).collect();

    WorkspaceSearchResult {
        folders: folder_hits,
        files: file_hits,
        content,
        scanned_files,
        truncated,
        elapsed_ms: started.elapsed().as_millis() as u64,
    }
}

fn extract_terms(query: &str, case_sensitive: bool) -> Vec<String> {
    let mut terms = Vec::new();
    let mut seen = HashSet::new();

    for raw in query.split(|c: char| c.is_whitespace() || c == '/' || c == '\\') {
        let cleaned = raw.trim_matches(|c: char| !c.is_alphanumeric() && c != '_' && c != '-' && c != '.');
        if cleaned.is_empty() {
            continue;
        }
        let lower = cleaned.to_lowercase();
        if STOP_WORDS.contains(&lower.as_str()) {
            continue;
        }
        let val = if case_sensitive {
            cleaned.to_string()
        } else {
            lower
        };
        if seen.insert(val.clone()) {
            terms.push(val);
        }
    }

    // Fallback if every token was a stop word
    if terms.is_empty() {
        for raw in query.split_whitespace() {
            let val = if case_sensitive {
                raw.to_string()
            } else {
                raw.to_lowercase()
            };
            if !val.is_empty() && seen.insert(val.clone()) {
                terms.push(val);
            }
        }
    }

    terms
}

fn path_quality_multiplier(path_lower: &str, name_lower: &str) -> f32 {
    let mut mult = 1.0f32;
    if name_lower.ends_with(".svg") || name_lower.ends_with(".min.js") || name_lower.ends_with(".min.css") {
        mult *= 0.45;
    }
    if path_lower.contains("/99-other/")
        || path_lower.contains("/archives/")
        || path_lower.contains("/archive/")
        || path_lower.contains("backup")
    {
        mult *= 0.72;
    }
    if name_lower.contains(".test.")
        || name_lower.contains(".spec.")
        || name_lower.starts_with("test_")
        || path_lower.contains("/__tests__/")
        || path_lower.contains("/fixtures/")
    {
        mult *= 0.82;
    }
    // Slight preference for shallower paths
    let depth = path_lower.matches('/').count();
    if depth > 6 {
        mult *= 0.9;
    }
    mult
}

fn to_posix(path: &Path) -> String {
    let s = path.to_string_lossy();
    if cfg!(windows) {
        s.replace('\\', "/")
    } else {
        s.into_owned()
    }
}

fn is_likely_binary_ext(path: &Path) -> bool {
    let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
        return false;
    };
    BINARY_EXTENSIONS.iter().any(|&b| ext.eq_ignore_ascii_case(b))
}

fn score_path(
    rel_path: &str,
    name: &str,
    query_cmp: &str,
    terms: &[&str],
    case_sensitive: bool,
) -> Option<i32> {
    let name_cmp: Cow<'_, str> = if case_sensitive {
        Cow::Borrowed(name)
    } else {
        Cow::Owned(name.to_lowercase())
    };
    let path_cmp: Cow<'_, str> = if case_sensitive {
        Cow::Borrowed(rel_path)
    } else {
        Cow::Owned(rel_path.to_lowercase())
    };
    let stem_cmp = name_cmp
        .rsplit_once('.')
        .map(|(s, _)| s)
        .unwrap_or(name_cmp.as_ref());

    let mut raw_score: Option<f32> = None;

    if name_cmp.as_ref() == query_cmp || stem_cmp == query_cmp {
        raw_score = Some(1300.0 - (rel_path.len() as f32).min(200.0));
    } else if name_cmp.starts_with(query_cmp) {
        raw_score = Some(950.0 - (name_cmp.len() as f32).min(150.0));
    } else if let Some(pos) = name_cmp.find(query_cmp) {
        let boundary = pos == 0 || is_sep(name_cmp.as_bytes()[pos - 1]);
        raw_score = Some(760.0 + if boundary { 70.0 } else { 0.0 } - (pos as f32) * 2.0);
    } else if let Some(pos) = path_cmp.find(query_cmp) {
        let boundary = pos == 0 || is_sep(path_cmp.as_bytes()[pos - 1]);
        raw_score = Some(540.0 + if boundary { 45.0 } else { 0.0 } - (pos as f32).min(120.0));
    } else if !terms.is_empty() {
        let mut matched_terms = 0usize;
        let mut name_matches = 0usize;
        let mut term_score = 0.0f32;
        for &t in terms {
            if name_cmp.contains(t) {
                matched_terms += 1;
                name_matches += 1;
                term_score += if stem_cmp.starts_with(t) { 260.0 } else { 180.0 };
            } else if path_cmp.contains(t) {
                matched_terms += 1;
                term_score += 95.0;
            }
        }
        if matched_terms > 0 {
            let coverage = (matched_terms as f32) / (terms.len() as f32);
            let bonus = if matched_terms == terms.len() { 260.0 } else { 0.0 };
            raw_score = Some(
                (term_score + bonus + (name_matches as f32) * 60.0) * (0.4 + 0.6 * coverage)
                    - (rel_path.len() as f32).min(140.0),
            );
        }
    }

    if raw_score.is_none() {
        if let Some(s) = fuzzy_score(&name_cmp, query_cmp) {
            raw_score = Some(300.0 + s as f32);
        } else if let Some(s) = fuzzy_score(&path_cmp, query_cmp) {
            raw_score = Some(160.0 + s as f32);
        }
    }

    let score = raw_score?;
    let mult = if case_sensitive {
        path_quality_multiplier(&rel_path.to_lowercase(), &name.to_lowercase())
    } else {
        path_quality_multiplier(&path_cmp, &name_cmp)
    };
    Some((score * mult).round() as i32)
}

fn is_sep(b: u8) -> bool {
    matches!(b, b'/' | b'\\' | b'-' | b'_' | b'.' | b' ')
}

fn fuzzy_score(haystack: &str, needle: &str) -> Option<i32> {
    let mut score: i32 = 0;
    let mut consecutive: i32 = 0;
    let mut h_iter = haystack.char_indices();
    let mut prev_idx: Option<usize> = None;

    for nc in needle.chars() {
        if nc.is_whitespace() {
            continue;
        }
        let mut found = false;
        for (idx, hc) in h_iter.by_ref() {
            if hc == nc {
                found = true;
                if let Some(p) = prev_idx {
                    if idx == p + hc.len_utf8() {
                        consecutive += 1;
                        score += 12 + consecutive * 4;
                    } else {
                        consecutive = 0;
                        score += 4;
                    }
                } else {
                    score += if idx == 0 { 20 } else { 8 };
                }
                if idx > 0 && haystack.as_bytes().get(idx - 1).is_some_and(|&b| is_sep(b)) {
                    score += 10;
                }
                prev_idx = Some(idx);
                break;
            }
        }
        if !found {
            return None;
        }
    }

    Some(score - (haystack.len() as i32).min(100))
}

#[allow(clippy::too_many_arguments)]
fn collect_content_candidates(
    abs_path: &Path,
    rel: &Path,
    rel_posix: &str,
    name: &str,
    query_cmp: &str,
    terms: &[&str],
    case_sensitive: bool,
    buf: &mut Vec<u8>,
    out: &mut Vec<ContentCandidate>,
    term_doc_freq: &mut HashMap<usize, usize>,
) {
    buf.clear();
    let Ok(mut file) = File::open(abs_path) else {
        return;
    };
    if file.read_to_end(buf).is_err() || buf.is_empty() {
        return;
    }
    let probe_len = buf.len().min(2048);
    if buf[..probe_len].contains(&0) {
        return;
    }

    let text = String::from_utf8_lossy(buf);
    let text_cmp: Cow<'_, str> = if case_sensitive {
        Cow::Borrowed(text.as_ref())
    } else {
        Cow::Owned(text.to_lowercase())
    };

    // Fast reject: file must contain the query or at least one meaningful term
    let has_phrase = text_cmp.contains(query_cmp);
    let mut file_terms: Vec<usize> = Vec::with_capacity(terms.len());
    for (ti, &t) in terms.iter().enumerate() {
        if !t.is_empty() && text_cmp.contains(t) {
            file_terms.push(ti);
        }
    }
    if !has_phrase && file_terms.is_empty() {
        return;
    }
    for &ti in &file_terms {
        *term_doc_freq.entry(ti).or_insert(0) += 1;
    }

    // Score each line in the file and pick up to MAX_MATCHES_PER_FILE best lines
    type ScoredLine<'a> = (f32, usize, &'a str, usize, usize, Vec<usize>);
    let mut best_lines: Vec<ScoredLine<'_>> = Vec::new();
    let check_phrase = has_phrase && query_cmp.len() >= 2;

    for (li, line) in text.lines().enumerate() {
        if line.is_empty() || line.len() > 2000 {
            continue;
        }
        let mut line_score = 0.0f32;
        let mut highlight: Option<(usize, usize)> = None;
        let mut line_terms: Vec<usize> = Vec::new();

        if check_phrase {
            let m = if case_sensitive {
                line.find(query_cmp).map(|s| (s, s + query_cmp.len()))
            } else {
                find_case_insensitive(line, query_cmp)
            };
            if let Some(span) = m {
                line_score += 36.0;
                highlight = Some(span);
            }
        }

        for &ti in &file_terms {
            let t = terms[ti];
            let m = if case_sensitive {
                line.find(t).map(|s| (s, s + t.len()))
            } else {
                find_case_insensitive(line, t)
            };
            if let Some(span) = m {
                line_terms.push(ti);
                line_score += 12.0;
                if highlight.is_none() {
                    highlight = Some(span);
                }
            }
        }

        if line_score <= 0.0 {
            continue;
        }
        let Some((start, end)) = highlight else {
            continue;
        };

        // Multi-term co-occurrence on the same line
        if line_terms.len() > 1 {
            line_score += (line_terms.len() as f32) * 10.0;
        }

        // Boost symbol definitions & headings (zero-alloc ASCII prefix check)
        let trimmed_start = line.trim_start();
        if starts_with_ascii_ignore_case(trimmed_start, "pub fn ")
            || starts_with_ascii_ignore_case(trimmed_start, "fn ")
            || starts_with_ascii_ignore_case(trimmed_start, "export ")
            || starts_with_ascii_ignore_case(trimmed_start, "function ")
            || starts_with_ascii_ignore_case(trimmed_start, "class ")
            || starts_with_ascii_ignore_case(trimmed_start, "def ")
            || starts_with_ascii_ignore_case(trimmed_start, "struct ")
            || starts_with_ascii_ignore_case(trimmed_start, "interface ")
            || starts_with_ascii_ignore_case(trimmed_start, "type ")
            || trimmed_start.starts_with("# ")
            || trimmed_start.starts_with("## ")
        {
            line_score += 9.0;
        }

        // Penalize noisy very long lines
        if line.len() > 300 {
            line_score *= 0.65;
        }

        best_lines.push((line_score, li, line, start, end, line_terms));
    }

    if best_lines.is_empty() {
        return;
    }

    best_lines.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
    let dir = rel.parent().map(to_posix).unwrap_or_default();
    let path_lower = rel_posix.to_lowercase();
    let name_lower = name.to_lowercase();

    for (line_score, li, line, start, end, line_terms) in
        best_lines.into_iter().take(MAX_MATCHES_PER_FILE)
    {
        if out.len() >= MAX_CONTENT_CANDIDATES {
            break;
        }
        let safe_start = start.min(line.len());
        let column = if line.is_char_boundary(safe_start) {
            line[..safe_start].chars().count() + 1
        } else {
            1
        };
        let (before, matched, after) = build_snippet(line, start, end);
        let merged_terms = if line_terms.is_empty() {
            file_terms.clone()
        } else {
            line_terms
        };
        out.push(ContentCandidate {
            hit: ContentSearchHit {
                path: rel_posix.to_string(),
                name: name.to_string(),
                dir: dir.clone(),
                line: li + 1,
                column,
                before,
                matched,
                after,
            },
            base_score: line_score,
            matched_terms: merged_terms,
            path_lower: path_lower.clone(),
            name_lower: name_lower.clone(),
        });
    }
}

#[inline]
fn starts_with_ascii_ignore_case(s: &str, prefix: &str) -> bool {
    s.as_bytes()
        .get(..prefix.len())
        .is_some_and(|head| head.eq_ignore_ascii_case(prefix.as_bytes()))
}

/// ASCII fast-path case-insensitive search with UTF-8 fallback.
fn find_case_insensitive(line: &str, needle_lower: &str) -> Option<(usize, usize)> {
    if line.is_ascii() && needle_lower.is_ascii() {
        let hay = line.as_bytes();
        let ned = needle_lower.as_bytes();
        if ned.is_empty() || ned.len() > hay.len() {
            return None;
        }
        let first = ned[0];
        for i in 0..=hay.len() - ned.len() {
            if hay[i].to_ascii_lowercase() == first
                && hay[i + 1..i + ned.len()].eq_ignore_ascii_case(&ned[1..])
            {
                return Some((i, i + ned.len()));
            }
        }
        return None;
    }

    let lower = line.to_lowercase();
    let start = lower.find(needle_lower)?;
    let end = start + needle_lower.len();
    if line.is_char_boundary(start) && line.is_char_boundary(end) {
        Some((start, end))
    } else {
        let prefix_chars = lower[..start].chars().count();
        let match_chars = needle_lower.chars().count();
        let b_start = line.char_indices().nth(prefix_chars)?.0;
        let b_end = line
            .char_indices()
            .nth(prefix_chars + match_chars)
            .map(|(i, _)| i)
            .unwrap_or(line.len());
        Some((b_start, b_end))
    }
}

fn build_snippet(line: &str, match_start: usize, match_end: usize) -> (String, String, String) {
    let trimmed_leading = line.len() - line.trim_start().len();
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return (String::new(), String::new(), String::new());
    }

    let adj_start = match_start.saturating_sub(trimmed_leading).min(trimmed.len());
    let adj_end = match_end.saturating_sub(trimmed_leading).min(trimmed.len());
    if !trimmed.is_char_boundary(adj_start) || !trimmed.is_char_boundary(adj_end) || adj_start > adj_end {
        let preview: String = trimmed.chars().take(MAX_SNIPPET_CHARS).collect();
        return (preview, String::new(), String::new());
    }

    let total_chars = trimmed.chars().count();
    if total_chars <= MAX_SNIPPET_CHARS {
        return (
            trimmed[..adj_start].to_string(),
            trimmed[adj_start..adj_end].to_string(),
            trimmed[adj_end..].to_string(),
        );
    }

    let before_chars: Vec<char> = trimmed[..adj_start].chars().collect();
    let matched_str = &trimmed[adj_start..adj_end];
    let after_chars: Vec<char> = trimmed[adj_end..].chars().collect();

    let keep_before = 44usize.min(before_chars.len());
    let before_start = before_chars.len() - keep_before;
    let mut before: String = before_chars[before_start..].iter().collect();
    if before_start > 0 {
        before.insert(0, '…');
    }

    let remaining = MAX_SNIPPET_CHARS.saturating_sub(keep_before + matched_str.chars().count());
    let keep_after = remaining.min(after_chars.len());
    let mut after: String = after_chars[..keep_after].iter().collect();
    if keep_after < after_chars.len() {
        after.push('…');
    }

    (before, matched_str.to_string(), after)
}
