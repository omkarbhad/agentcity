//! GitHub profile and natural-language repository search, through octocrab.
//!
//! Search works in two steps. `parse_query` turns "fast rust http server with
//! over 1k stars" into GitHub search syntax (keywords joined with OR for recall,
//! plus `language:` / `stars:` / `pushed:` / `user:` qualifiers). `rank` then
//! re-orders what GitHub returns by how well each repo matches the user's words,
//! with popularity and freshness as smaller signals.

use std::collections::{HashMap, HashSet};

use octocrab::Octocrab;
use serde::Serialize;

fn client(token: Option<&str>) -> Result<Octocrab, String> {
    let builder = Octocrab::builder();
    let builder = match token {
        Some(token) => builder.personal_token(token.to_string()),
        None => builder,
    };
    builder.build().map_err(|e| format!("Could not start the GitHub client: {e}"))
}

fn api_error(context: &str, error: octocrab::Error) -> String {
    match &error {
        octocrab::Error::GitHub { source, .. } => format!("{context}: {}", source.message),
        _ => format!("{context}: {error}"),
    }
}

// ── Profile ─────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanguageShare {
    pub language: String,
    pub repos: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrgSummary {
    pub login: String,
    pub avatar_url: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TopRepo {
    pub full_name: String,
    pub html_url: String,
    pub description: Option<String>,
    pub language: Option<String>,
    pub stars: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubProfile {
    pub login: String,
    pub name: Option<String>,
    pub avatar_url: String,
    pub html_url: String,
    pub bio: Option<String>,
    pub company: Option<String>,
    pub location: Option<String>,
    pub blog: Option<String>,
    pub email: Option<String>,
    pub twitter_username: Option<String>,
    pub hireable: Option<bool>,
    pub followers: u64,
    pub following: u64,
    pub public_repos: u64,
    pub public_gists: u64,
    pub created_at: String,
    pub total_stars: u64,
    pub top_languages: Vec<LanguageShare>,
    pub top_repos: Vec<TopRepo>,
    pub orgs: Vec<OrgSummary>,
}

fn language_of(repo: &octocrab::models::Repository) -> Option<String> {
    repo.language.as_ref().and_then(|v| v.as_str()).map(str::to_string)
}

/// The signed-in user's profile, or `login`'s when given.
pub async fn fetch_profile(token: Option<&str>, login: Option<&str>) -> Result<GitHubProfile, String> {
    let gh = client(token)?;
    let login = match login {
        Some(login) => login.to_string(),
        None => gh
            .current()
            .user()
            .await
            .map_err(|e| api_error("Could not read your GitHub account", e))?
            .login,
    };
    let users = gh.users(&login);
    let (profile, repos, orgs) = tokio::join!(
        users.profile(),
        users.repos().per_page(100u8).send(),
        users.list_orgs().per_page(100u8).send(),
    );
    let profile = profile.map_err(|e| api_error("Could not load the GitHub profile", e))?;
    let repos = repos.map(|page| page.items).unwrap_or_default();
    let orgs = orgs.map(|page| page.items).unwrap_or_default();

    let own: Vec<_> = repos.iter().filter(|r| r.fork != Some(true)).collect();
    let total_stars = own.iter().map(|r| u64::from(r.stargazers_count.unwrap_or(0))).sum();
    let mut by_language: HashMap<String, u32> = HashMap::new();
    for repo in &own {
        if let Some(lang) = language_of(repo) {
            *by_language.entry(lang).or_default() += 1;
        }
    }
    let mut top_languages: Vec<LanguageShare> =
        by_language.into_iter().map(|(language, repos)| LanguageShare { language, repos }).collect();
    top_languages.sort_by(|a, b| b.repos.cmp(&a.repos).then_with(|| a.language.cmp(&b.language)));
    top_languages.truncate(6);

    let mut top: Vec<_> = own.clone();
    top.sort_by_key(|r| std::cmp::Reverse(r.stargazers_count.unwrap_or(0)));
    let top_repos = top
        .into_iter()
        .take(6)
        .map(|r| TopRepo {
            full_name: r.full_name.clone().unwrap_or_else(|| format!("{login}/{}", r.name)),
            html_url: r.html_url.as_ref().map(|u| u.to_string()).unwrap_or_default(),
            description: r.description.clone(),
            language: language_of(r),
            stars: r.stargazers_count.unwrap_or(0),
        })
        .collect();

    Ok(GitHubProfile {
        login: profile.login,
        name: profile.name,
        avatar_url: profile.avatar_url.to_string(),
        html_url: profile.html_url.to_string(),
        bio: profile.bio.filter(|s| !s.trim().is_empty()),
        company: profile.company.filter(|s| !s.trim().is_empty()),
        location: profile.location.filter(|s| !s.trim().is_empty()),
        blog: profile.blog,
        email: profile.email.filter(|s| !s.trim().is_empty()),
        twitter_username: profile.twitter_username,
        hireable: profile.hireable,
        followers: profile.followers,
        following: profile.following,
        public_repos: profile.public_repos,
        public_gists: profile.public_gists,
        created_at: profile.created_at.to_string(),
        total_stars,
        top_languages,
        top_repos,
        orgs: orgs
            .into_iter()
            .map(|o| OrgSummary { login: o.login, avatar_url: o.avatar_url.to_string() })
            .collect(),
    })
}

// ── Peek: look at a repo without cloning it ─────────────────────────────

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanguageBytes {
    pub name: String,
    pub bytes: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoPeek {
    pub full_name: String,
    pub html_url: String,
    pub description: Option<String>,
    pub homepage: Option<String>,
    pub owner_avatar: Option<String>,
    pub stars: u32,
    pub forks: u32,
    pub open_issues: u32,
    pub language: Option<String>,
    pub license: Option<String>,
    pub topics: Vec<String>,
    pub pushed_at: Option<String>,
    pub default_branch: Option<String>,
    pub archived: bool,
    pub languages: Vec<LanguageBytes>,
    /// README as Markdown; None when the repo has none.
    pub readme: Option<String>,
    /// Path of the README inside the repo, for resolving its relative links.
    pub readme_path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PeekEntry {
    pub name: String,
    pub path: String,
    /// "file" | "dir" | "symlink" | "submodule"
    pub kind: String,
    pub size: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PeekContents {
    /// Set for a folder.
    pub entries: Option<Vec<PeekEntry>>,
    /// Set for a text file (up to GitHub's 1 MB contents limit).
    pub text: Option<String>,
    /// A file that is binary or too large to show.
    pub too_large_or_binary: bool,
    pub size: i64,
}

fn owner_repo(repo: &str) -> Result<(String, String), String> {
    super::github::parse_github_url(repo).map_err(|e| e.to_string())
}

pub async fn peek_repo(token: Option<&str>, repo: &str) -> Result<RepoPeek, String> {
    let (owner, name) = owner_repo(repo)?;
    let gh = client(token)?;
    let handler = gh.repos(&owner, &name);
    let (info, languages, readme) =
        tokio::join!(handler.get(), handler.list_languages(), handler.get_readme().send());
    let info = info.map_err(|e| api_error(&format!("Could not open {owner}/{name}"), e))?;
    let mut languages: Vec<LanguageBytes> = languages
        .map(|map| map.into_iter().map(|(name, bytes)| LanguageBytes { name, bytes }).collect())
        .unwrap_or_default();
    languages.sort_by_key(|lang| std::cmp::Reverse(lang.bytes));
    let (readme, readme_path) = match readme {
        Ok(content) => (content.decoded_content(), Some(content.path)),
        Err(_) => (None, None),
    };
    Ok(RepoPeek {
        full_name: info.full_name.clone().unwrap_or_else(|| format!("{owner}/{name}")),
        html_url: info
            .html_url
            .as_ref()
            .map(|u| u.to_string())
            .unwrap_or_else(|| format!("https://github.com/{owner}/{name}")),
        description: info.description.clone(),
        homepage: info.homepage.clone().filter(|h| !h.trim().is_empty()),
        owner_avatar: info.owner.as_ref().map(|o| o.avatar_url.to_string()),
        stars: info.stargazers_count.unwrap_or(0),
        forks: info.forks_count.unwrap_or(0),
        open_issues: info.open_issues_count.unwrap_or(0),
        language: language_of(&info),
        license: info.license.as_ref().map(|l| if l.spdx_id.is_empty() || l.spdx_id == "NOASSERTION" { l.name.clone() } else { l.spdx_id.clone() }),
        topics: info.topics.clone().unwrap_or_default(),
        pushed_at: info.pushed_at.map(|t| t.to_string()),
        default_branch: info.default_branch.clone(),
        archived: info.archived.unwrap_or(false),
        languages,
        readme,
        readme_path,
    })
}

/// A folder listing or a file's text, read through the GitHub API.
pub async fn peek_contents(token: Option<&str>, repo: &str, path: &str) -> Result<PeekContents, String> {
    let (owner, name) = owner_repo(repo)?;
    let gh = client(token)?;
    let path = path.trim_matches('/');
    let handler = gh.repos(&owner, &name);
    let mut request = handler.get_content();
    if !path.is_empty() {
        request = request.path(path);
    }
    let items = request
        .send()
        .await
        .map_err(|e| api_error(&format!("Could not read {}", if path.is_empty() { "the repository" } else { path }), e))?
        .items;
    // A file comes back as one item whose path is the one we asked for.
    if let [only] = items.as_slice() {
        if only.r#type == "file" && only.path == path {
            let text = only.decoded_content().filter(|t| !t.contains('\0'));
            return Ok(PeekContents {
                entries: None,
                too_large_or_binary: text.is_none(),
                text,
                size: only.size,
            });
        }
    }
    let mut entries: Vec<PeekEntry> = items
        .into_iter()
        .map(|c| PeekEntry { name: c.name, path: c.path, kind: c.r#type, size: c.size })
        .collect();
    entries.sort_by(|a, b| (a.kind != "dir").cmp(&(b.kind != "dir")).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(PeekContents { entries: Some(entries), text: None, too_large_or_binary: false, size: 0 })
}

// ── Query parsing ───────────────────────────────────────────────────────

#[derive(Debug, Default, PartialEq)]
pub struct ParsedQuery {
    /// Words that describe what the repo does, used for search and ranking.
    pub terms: Vec<String>,
    pub language: Option<String>,
    pub min_stars: Option<u64>,
    /// Only repos pushed within this many days.
    pub pushed_within_days: Option<u32>,
    pub user: Option<String>,
    pub license: Option<String>,
    pub good_first_issues: bool,
    /// "popular", "most starred": lean harder on stars when ranking.
    pub prefers_popular: bool,
}

const STOPWORDS: &[&str] = &[
    "a", "an", "the", "and", "or", "for", "with", "that", "which", "who", "to", "of", "on", "in", "into",
    "is", "are", "be", "it", "its", "my", "me", "i", "we", "our", "you", "your", "some", "any", "find",
    "show", "search", "looking", "look", "want", "need", "like", "similar", "repo", "repos", "repository",
    "repositories", "project", "projects", "github", "code", "written", "using", "built", "made", "based",
    "good", "best", "great", "nice", "cool", "awesome", "top", "really", "very", "can", "could", "would",
    "should", "please", "help", "something", "thing", "things", "stuff", "from", "by", "about", "lot",
    "lots", "more", "than", "over", "under", "least", "most", "at", "stars", "star", "starred", "popular",
    "recent", "recently", "new", "newest", "latest", "active", "actively", "maintained", "updated", "this",
    "year", "month", "week", "open", "source", "opensource", "free",
];

/// Spoken names → GitHub `language:` values.
const LANGUAGES: &[(&str, &str)] = &[
    ("rust", "Rust"), ("python", "Python"), ("py", "Python"), ("typescript", "TypeScript"), ("ts", "TypeScript"),
    ("javascript", "JavaScript"), ("js", "JavaScript"), ("node", "JavaScript"), ("nodejs", "JavaScript"),
    ("go", "Go"), ("golang", "Go"), ("java", "Java"), ("kotlin", "Kotlin"), ("swift", "Swift"),
    ("c++", "C++"), ("cpp", "C++"), ("c#", "C#"), ("csharp", "C#"), ("ruby", "Ruby"), ("php", "PHP"),
    ("zig", "Zig"), ("elixir", "Elixir"), ("haskell", "Haskell"), ("scala", "Scala"), ("dart", "Dart"),
    ("lua", "Lua"), ("julia", "Julia"), ("ocaml", "OCaml"), ("clojure", "Clojure"), ("nim", "Nim"),
    ("shell", "Shell"), ("bash", "Shell"), ("r", "R"), ("c", "C"), ("vue", "Vue"), ("svelte", "Svelte"),
];

const LICENSES: &[(&str, &str)] = &[("mit", "mit"), ("apache", "apache-2.0"), ("gpl", "gpl-3.0"), ("bsd", "bsd-3-clause")];

/// A few short forms people type, expanded so ranking sees the real words.
const EXPANSIONS: &[(&str, &[&str])] = &[
    ("ml", &["machine", "learning"]),
    ("ai", &["ai", "llm"]),
    ("llm", &["llm", "language", "model"]),
    ("ui", &["ui", "interface"]),
    ("db", &["database"]),
    ("k8s", &["kubernetes"]),
    ("cli", &["cli", "command", "line"]),
    ("auth", &["auth", "authentication"]),
];

/// "5k" → 5000, "1.2m" → 1_200_000, "500" → 500.
fn parse_count(word: &str) -> Option<u64> {
    let w = word.trim_end_matches('+').replace(',', "");
    let (num, mult) = match w.chars().last()? {
        'k' => (&w[..w.len() - 1], 1_000.0),
        'm' => (&w[..w.len() - 1], 1_000_000.0),
        _ => (w.as_str(), 1.0),
    };
    num.parse::<f64>().ok().filter(|n| *n >= 0.0).map(|n| (n * mult) as u64)
}

pub fn parse_query(input: &str) -> ParsedQuery {
    let lower = input.to_lowercase();
    let words: Vec<String> = lower
        .split(|c: char| c.is_whitespace() || matches!(c, ',' | ';' | '?' | '!' | '"' | '(' | ')'))
        .map(|w| w.trim_matches(|c: char| c == '.' || c == ':').to_string())
        .filter(|w| !w.is_empty())
        .collect();
    let mut q = ParsedQuery::default();
    let mut skip = HashSet::new();

    for (i, word) in words.iter().enumerate() {
        let next = words.get(i + 1).map(String::as_str);
        let prev = if i > 0 { words.get(i - 1).map(String::as_str) } else { None };

        // "by vercel", "from microsoft"
        if matches!(word.as_str(), "by" | "from") {
            if let Some(owner) = next.filter(|n| n.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')) {
                if !STOPWORDS.contains(&owner) {
                    q.user = Some(owner.to_string());
                    skip.insert(i + 1);
                }
            }
            continue;
        }
        // "1k stars", "over 500 stars", "5000+ stars"
        if let Some(n) = parse_count(word) {
            if matches!(next, Some("stars" | "star" | "stargazers")) {
                q.min_stars = Some(n);
                skip.insert(i);
                continue;
            }
        }
        // "written in rust", "rust library"; "in" only counts before a language name.
        if let Some((_, lang)) = LANGUAGES.iter().find(|(name, _)| *name == word) {
            let short_ambiguous = matches!(word.as_str(), "r" | "c" | "go" | "node" | "shell" | "bash");
            if !short_ambiguous || matches!(prev, Some("in" | "written" | "using")) || words.len() <= 2 {
                if q.language.is_none() {
                    q.language = Some((*lang).to_string());
                }
                skip.insert(i);
                continue;
            }
        }
        if let Some((_, lic)) = LICENSES.iter().find(|(name, _)| *name == word) {
            if matches!(next, Some("license" | "licensed" | "licence")) || prev == Some("licensed") {
                q.license = Some((*lic).to_string());
                skip.insert(i);
                skip.insert(i + 1);
                continue;
            }
        }
        match word.as_str() {
            "popular" | "starred" | "famous" | "trending" => q.prefers_popular = true,
            "recent" | "recently" | "new" | "newest" | "latest" | "active" | "actively" | "maintained" => {
                q.pushed_within_days = Some(q.pushed_within_days.unwrap_or(365).min(365))
            }
            "beginner" | "beginners" | "first-timers" => q.good_first_issues = true,
            _ => {}
        }
        if word == "this" && matches!(next, Some("week" | "month" | "year")) {
            q.pushed_within_days = Some(match next {
                Some("week") => 7,
                Some("month") => 31,
                _ => 365,
            });
        }
        if word == "good" && next == Some("first") {
            q.good_first_issues = true;
            skip.extend([i + 1, i + 2]);
        }
    }

    let mut seen = HashSet::new();
    for (i, word) in words.iter().enumerate() {
        if skip.contains(&i) || STOPWORDS.contains(&word.as_str()) || parse_count(word).is_some() {
            continue;
        }
        if matches!(word.as_str(), "license" | "licensed" | "licence" | "beginner" | "beginners" | "issues" | "issue") {
            continue;
        }
        let clean: String = word.chars().filter(|c| c.is_alphanumeric() || matches!(c, '-' | '+' | '#' | '.')).collect();
        if clean.is_empty() {
            continue;
        }
        let expanded: Vec<String> = EXPANSIONS
            .iter()
            .find(|(short, _)| *short == clean)
            .map(|(_, full)| full.iter().map(|s| s.to_string()).collect())
            .unwrap_or_else(|| vec![clean]);
        for term in expanded {
            if seen.insert(term.clone()) {
                q.terms.push(term);
            }
        }
    }
    q
}

/// GitHub search string: keywords joined with OR (GitHub allows five operators),
/// then the qualifiers. Ranking does the precise ordering afterwards.
pub fn github_query(q: &ParsedQuery, today: jiff::civil::Date) -> String {
    let mut parts = Vec::new();
    let terms: Vec<&String> = q.terms.iter().take(6).collect();
    if !terms.is_empty() {
        parts.push(terms.iter().map(|t| t.as_str()).collect::<Vec<_>>().join(" OR "));
    }
    if let Some(lang) = &q.language {
        parts.push(if lang.contains(' ') || lang.contains('+') || lang.contains('#') {
            format!("language:\"{lang}\"")
        } else {
            format!("language:{lang}")
        });
    }
    if let Some(n) = q.min_stars {
        parts.push(format!("stars:>={n}"));
    } else if q.terms.is_empty() || q.prefers_popular {
        parts.push("stars:>=100".to_string());
    }
    if let Some(days) = q.pushed_within_days {
        let since = today.checked_sub(jiff::Span::new().days(i64::from(days))).unwrap_or(today);
        parts.push(format!("pushed:>={since}"));
    }
    if let Some(user) = &q.user {
        parts.push(format!("user:{user}"));
    }
    if let Some(license) = &q.license {
        parts.push(format!("license:{license}"));
    }
    if q.good_first_issues {
        parts.push("good-first-issues:>0".to_string());
    }
    parts.push("archived:false".to_string());
    parts.join(" ")
}

// ── Ranking ─────────────────────────────────────────────────────────────

/// Words that say what kind of thing it is, not what it does; they count for less.
const GENERIC: &[&str] = &[
    "library", "framework", "tool", "toolkit", "app", "application", "package", "module", "plugin",
    "sdk", "api", "client", "component", "components", "kit", "system", "engine", "platform", "fast", "simple",
    "lightweight", "modern", "easy",
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub full_name: String,
    pub html_url: String,
    pub description: Option<String>,
    pub language: Option<String>,
    pub topics: Vec<String>,
    pub stars: u32,
    pub forks: u32,
    pub pushed_at: Option<String>,
    pub owner_avatar: Option<String>,
    pub score: f64,
    /// The user's words this repo matched, for the "why" line.
    pub matched: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    /// What we actually asked GitHub, shown so the user can see how their words were read.
    pub github_query: String,
    /// Set when the words were rewritten (typos fixed, request turned into keywords).
    pub corrected_query: Option<String>,
    pub total_count: u64,
    pub hits: Vec<SearchHit>,
}

/// Lowercase word tokens, with a light plural / -ing strip so "servers" meets "server".
fn tokens(text: &str) -> Vec<String> {
    text.to_lowercase()
        .split(|c: char| !(c.is_alphanumeric() || c == '+' || c == '#'))
        .filter(|w| !w.is_empty())
        .map(stem)
        .collect()
}

fn stem(word: &str) -> String {
    let w = word.to_lowercase();
    for suffix in ["ing", "es", "s"] {
        if w.len() > suffix.len() + 3 && w.ends_with(suffix) {
            return w[..w.len() - suffix.len()].to_string();
        }
    }
    w
}

/// Edit distance, stopping early once it passes `max`.
fn within_edits(a: &str, b: &str, max: usize) -> bool {
    let (a, b): (Vec<char>, Vec<char>) = (a.chars().collect(), b.chars().collect());
    if a.len().abs_diff(b.len()) > max {
        return false;
    }
    let mut prev: Vec<usize> = (0..=b.len()).collect();
    for (i, ca) in a.iter().enumerate() {
        let mut cur = vec![i + 1; b.len() + 1];
        for (j, cb) in b.iter().enumerate() {
            cur[j + 1] = (prev[j] + usize::from(ca != cb)).min(prev[j + 1] + 1).min(cur[j] + 1);
        }
        if cur.iter().min().copied().unwrap_or(0) > max {
            return false;
        }
        prev = cur;
    }
    prev[b.len()] <= max
}

/// A word the user typed, allowing a typo in longer words ("pontail" ~ "ponytail").
fn near(term: &str, words: &[String]) -> bool {
    let max = match term.chars().count() {
        0..=4 => return false,
        5..=8 => 1,
        _ => 2,
    };
    words.iter().any(|w| within_edits(term, w, max))
}

/// Candidate repo as seen by the ranker (decoupled from octocrab for tests).
#[derive(Debug, Clone)]
pub struct Candidate {
    pub name: String,
    pub description: String,
    pub topics: Vec<String>,
    pub language: Option<String>,
    pub stars: u32,
    pub pushed_days_ago: Option<f64>,
    pub fork: bool,
}

/// Score in 0..1 per repo; higher is a better match for the user's words.
pub fn score(q: &ParsedQuery, c: &Candidate) -> (f64, Vec<String>) {
    let name = tokens(&c.name.replace(['-', '_', '.'], " "));
    let topics: Vec<String> = c.topics.iter().flat_map(|t| tokens(&t.replace('-', " "))).collect();
    let desc = tokens(&c.description);

    let mut matched = Vec::new();
    let mut weight_hit = 0.0;
    let mut weight_all = 0.0;
    for term in &q.terms {
        let t = stem(term);
        let w = if GENERIC.contains(&term.as_str()) { 0.4 } else { 1.0 };
        weight_all += w;
        let in_name = name.contains(&t) || c.name.to_lowercase().contains(&term.to_lowercase());
        let in_topic = topics.contains(&t);
        let in_desc = desc.contains(&t);
        let hit = if in_name {
            1.0
        } else if in_topic {
            0.85
        } else if in_desc {
            0.7
        } else if near(&t, &name) {
            0.8
        } else if near(&t, &topics) || near(&t, &desc) {
            0.55
        } else {
            0.0
        };
        if hit > 0.0 {
            matched.push(term.clone());
        }
        weight_hit += w * hit;
    }
    // Coverage of the user's words matters most; all words matched beats one word matched strongly.
    let relevance = if weight_all > 0.0 { weight_hit / weight_all } else { 0.5 };
    let phrase_bonus = if q.terms.len() >= 2 {
        let phrase = q.terms.join(" ");
        let hay = format!("{} {}", c.name.replace(['-', '_'], " "), c.description).to_lowercase();
        if hay.contains(&phrase) { 0.08 } else { 0.0 }
    } else {
        0.0
    };
    let language_bonus = match (&q.language, &c.language) {
        (Some(want), Some(have)) if want.eq_ignore_ascii_case(have) => 0.05,
        _ => 0.0,
    };
    // log scale: 10 stars ≈ 0.2, 1k ≈ 0.6, 100k ≈ 1.0
    let popularity = ((f64::from(c.stars) + 1.0).log10() / 5.0).min(1.0);
    let freshness = match c.pushed_days_ago {
        Some(d) if d <= 30.0 => 1.0,
        Some(d) if d <= 180.0 => 0.7,
        Some(d) if d <= 730.0 => 0.35,
        Some(_) => 0.0,
        None => 0.3,
    };
    // The repo is literally named what the user typed ("codecity", "next js" → next-js / nextjs).
    let squashed: String = c.name.to_lowercase().chars().filter(|ch| ch.is_alphanumeric()).collect();
    let wanted: String = q.terms.concat();
    let exact_name_bonus = if !wanted.is_empty() && squashed == wanted { 0.25 } else { 0.0 };
    let (w_rel, w_pop, w_fresh) = if q.prefers_popular { (0.5, 0.4, 0.1) } else { (0.68, 0.22, 0.10) };
    let mut total = w_rel * relevance + w_pop * popularity + w_fresh * freshness + phrase_bonus + language_bonus + exact_name_bonus;
    if c.fork {
        total *= 0.7;
    }
    (total, matched)
}

pub fn rank(q: &ParsedQuery, mut items: Vec<(Candidate, SearchHit)>) -> Vec<SearchHit> {
    for (candidate, hit) in items.iter_mut() {
        let (s, matched) = score(q, candidate);
        hit.score = (s * 1000.0).round() / 1000.0;
        hit.matched = matched;
    }
    // GitHub's fuzzy match brings in repos that share none of the user's words
    // ("codecity" → codec libraries). Drop them when real matches exist.
    if items.iter().any(|(_, hit)| !hit.matched.is_empty()) {
        items.retain(|(_, hit)| !hit.matched.is_empty());
    }
    items.sort_by(|a, b| b.1.score.partial_cmp(&a.1.score).unwrap_or(std::cmp::Ordering::Equal));
    items.into_iter().map(|(_, hit)| hit).collect()
}

const REWRITE_PROMPT: &str = "You turn a request for a GitHub repository into a GitHub search. \
Fix spelling mistakes, especially in project names (\"pontail\" -> \"ponytail\"). \
Replace descriptions with the 2-6 words a README would use. Keep a programming language, owner or star count if the user gave one. \
Reply with only the search words on one line: no quotes, no qualifiers, no explanation.";

/// How many hits share at least one of the user's words.
fn matched_hits(result: &SearchResult) -> usize {
    result.hits.iter().filter(|h| !h.matched.is_empty()).count()
}

/// Search, and when the words find little (a typo, a description instead of a name),
/// let the configured model rewrite them and search again.
pub async fn search_repositories(
    token: Option<&str>,
    input: &str,
    model: Option<crate::translate::ModelConfig>,
) -> Result<SearchResult, String> {
    let first = search_once(token, input).await?;
    let Some(model) = model else { return Ok(first) };
    if matched_hits(&first) >= 5 && first.hits.first().is_some_and(|h| h.score >= 0.6) {
        return Ok(first);
    }
    let rewrite = async {
        let client = crate::openui::build_http_client(Some(20))?;
        crate::translate::complete(&client, &model, REWRITE_PROMPT, input).await
    };
    let Ok(Ok(rewritten)) = tokio::time::timeout(std::time::Duration::from_secs(12), rewrite).await else {
        return Ok(first);
    };
    let rewritten: String = rewritten
        .lines()
        .next()
        .unwrap_or("")
        .trim()
        .trim_matches(|c| c == '"' || c == '`' || c == '\'')
        .chars()
        .take(120)
        .collect();
    if rewritten.is_empty() || rewritten.eq_ignore_ascii_case(input.trim()) {
        return Ok(first);
    }
    match search_once(token, &rewritten).await {
        Ok(mut second) if matched_hits(&second) > matched_hits(&first) => {
            second.corrected_query = Some(rewritten);
            Ok(second)
        }
        _ => Ok(first),
    }
}

async fn search_once(token: Option<&str>, input: &str) -> Result<SearchResult, String> {
    let parsed = parse_query(input);
    if parsed.terms.is_empty() && parsed.language.is_none() && parsed.user.is_none() {
        return Err("Describe the repository you want, for example \"rust http server\".".to_string());
    }
    let now = jiff::Timestamp::now();
    let today = now.to_zoned_datetime(jiff::tz::TimeZone::UTC).date();
    let query = github_query(&parsed, today);
    let gh = client(token)?;
    let page = gh
        .search()
        .repositories(&query)
        .per_page(100u8)
        .send()
        .await
        .map_err(|e| api_error("GitHub search failed", e))?;
    let total_count = page.total_count.unwrap_or(page.items.len() as u64);

    let items = page
        .items
        .into_iter()
        .map(|r| {
            let full_name = r.full_name.clone().unwrap_or_else(|| r.name.clone());
            let language = language_of(&r);
            let topics = r.topics.clone().unwrap_or_default();
            let pushed_days_ago = r
                .pushed_at
                .map(|t| (now.as_second() - t.as_second()) as f64 / 86_400.0);
            let candidate = Candidate {
                name: r.name.clone(),
                description: r.description.clone().unwrap_or_default(),
                topics: topics.clone(),
                language: language.clone(),
                stars: r.stargazers_count.unwrap_or(0),
                pushed_days_ago,
                fork: r.fork == Some(true),
            };
            let hit = SearchHit {
                html_url: r
                    .html_url
                    .as_ref()
                    .map(|u| u.to_string())
                    .unwrap_or_else(|| format!("https://github.com/{full_name}")),
                full_name,
                description: r.description.clone(),
                language,
                topics,
                stars: r.stargazers_count.unwrap_or(0),
                forks: r.forks_count.unwrap_or(0),
                pushed_at: r.pushed_at.map(|t| t.to_string()),
                owner_avatar: r.owner.as_ref().map(|o| o.avatar_url.to_string()),
                score: 0.0,
                matched: Vec::new(),
            };
            (candidate, hit)
        })
        .collect();

    let mut hits = rank(&parsed, items);
    hits.truncate(20);
    Ok(SearchResult { github_query: query, corrected_query: None, total_count, hits })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn date() -> jiff::civil::Date {
        jiff::civil::date(2026, 12, 11)
    }

    #[test]
    fn reads_natural_language() {
        let q = parse_query("I need a fast HTTP server written in Rust with over 1k stars");
        assert_eq!(q.language.as_deref(), Some("Rust"));
        assert_eq!(q.min_stars, Some(1000));
        assert_eq!(q.terms, vec!["fast", "http", "server"]);
        assert_eq!(
            github_query(&q, date()),
            "fast OR http OR server language:Rust stars:>=1000 archived:false"
        );
    }

    #[test]
    fn owner_recency_license_and_beginners() {
        let q = parse_query("recently updated react component library by vercel, MIT licensed, good first issues");
        assert_eq!(q.user.as_deref(), Some("vercel"));
        assert_eq!(q.license.as_deref(), Some("mit"));
        assert!(q.good_first_issues);
        assert_eq!(q.pushed_within_days, Some(365));
        assert_eq!(q.terms, vec!["react", "component", "library"]);
        let gq = github_query(&q, date());
        assert!(gq.contains("pushed:>=2025-12-11"), "{gq}");
        assert!(gq.contains("user:vercel") && gq.contains("license:mit") && gq.contains("good-first-issues:>0"));
    }

    #[test]
    fn short_language_words_need_context() {
        assert_eq!(parse_query("go to market tool").language, None);
        assert_eq!(parse_query("cli written in go").language.as_deref(), Some("Go"));
        assert_eq!(parse_query("c++ game engine").language.as_deref(), Some("C++"));
        assert_eq!(parse_query("ml notebooks").terms, vec!["machine", "learning", "notebooks"]);
    }

    fn cand(name: &str, desc: &str, topics: &[&str], stars: u32) -> Candidate {
        Candidate {
            name: name.into(),
            description: desc.into(),
            topics: topics.iter().map(|s| s.to_string()).collect(),
            language: Some("Rust".into()),
            stars,
            pushed_days_ago: Some(10.0),
            fork: false,
        }
    }

    #[test]
    fn words_beat_raw_stars() {
        let q = parse_query("terminal file manager in rust");
        let exact = cand("yazi", "Blazing fast terminal file manager written in Rust", &["file-manager", "terminal"], 20_000);
        let famous = cand("ripgrep", "Recursively search directories for a regex pattern", &["cli"], 50_000);
        let (s_exact, matched) = score(&q, &exact);
        let (s_famous, _) = score(&q, &famous);
        assert!(s_exact > s_famous, "{s_exact} vs {s_famous}");
        assert_eq!(matched, vec!["terminal", "file", "manager"]);
    }

    #[test]
    fn exact_name_wins_and_unrelated_repos_drop() {
        let q = parse_query("codecity");
        let hit = |name: &str| SearchHit {
            full_name: format!("x/{name}"),
            html_url: String::new(),
            description: None,
            language: None,
            topics: vec![],
            stars: 0,
            forks: 0,
            pushed_at: None,
            owner_avatar: None,
            score: 0.0,
            matched: vec![],
        };
        let items = vec![
            (cand("squoosh", "Make images smaller using best-in-class codecs", &[], 26_000), hit("squoosh")),
            (cand("codecity-viz", "3d city of your code", &[], 900), hit("codecity-viz")),
            (cand("codecity", "Code as a city", &[], 3), hit("codecity")),
        ];
        let ranked: Vec<String> = rank(&q, items).into_iter().map(|h| h.full_name).collect();
        assert_eq!(ranked, vec!["x/codecity", "x/codecity-viz"]);
    }

    #[test]
    fn typos_still_match() {
        let q = parse_query("pontail");
        let (score_typo, matched) = score(&q, &cand("ponytail", "Makes your AI agent lazy", &[], 200_000));
        assert_eq!(matched, vec!["pontail"]);
        assert!(score_typo > score(&q, &cand("ripgrep", "search tool", &[], 200_000)).0);
        assert!(!near("rust", &["bust".to_string()]), "short words need an exact match");
    }

    #[test]
    fn popular_shifts_weight_to_stars() {
        let small = cand("tiny-http", "tiny http server", &[], 50);
        let big = cand("axum", "Ergonomic web framework with an http server", &[], 25_000);
        let plain = parse_query("http server");
        let popular = parse_query("popular http server");
        let gap = |q: &ParsedQuery| score(q, &big).0 - score(q, &small).0;
        assert!(gap(&popular) > gap(&plain));
    }
}

#[cfg(test)]
mod live {
    #[tokio::test]
    #[ignore]
    async fn live_search_and_profile() {
        let token = std::env::var("GH_TOKEN").ok();
        for q in ["terminal file manager written in rust", "popular python library for pdf parsing", "react component library by vercel"] {
            let r = super::search_repositories(token.as_deref(), q, None).await.unwrap();
            println!("\n{q}\n  -> {}  ({} total)", r.github_query, r.total_count);
            for h in r.hits.iter().take(5) {
                println!("  {:.3} {:<40} ★{:<7} {:?}", h.score, h.full_name, h.stars, h.matched);
            }
        }
        let p = super::fetch_profile(token.as_deref(), None).await.unwrap();
        println!("\nprofile: {} | bio={:?} | loc={:?} | followers={} | repos={} | stars={} | langs={:?} | orgs={}",
            p.login, p.bio, p.location, p.followers, p.public_repos, p.total_stars,
            p.top_languages.iter().map(|l| &l.language).collect::<Vec<_>>(), p.orgs.len());
    }
}

#[cfg(test)]
mod live_peek {
    #[tokio::test]
    #[ignore]
    async fn live_peek() {
        let token = std::env::var("GH_TOKEN").ok();
        let peek = super::peek_repo(token.as_deref(), "https://github.com/sxyazi/yazi").await.unwrap();
        println!("peek: {} ★{} license={:?} langs={:?} readme={} chars at {:?}", peek.full_name, peek.stars, peek.license,
            peek.languages.iter().take(3).map(|l| &l.name).collect::<Vec<_>>(), peek.readme.as_ref().map_or(0, |r| r.len()), peek.readme_path);
        let root = super::peek_contents(token.as_deref(), "sxyazi/yazi", "").await.unwrap();
        println!("root: {:?}", root.entries.as_ref().unwrap().iter().take(6).map(|e| format!("{}:{}", e.kind, e.name)).collect::<Vec<_>>());
        let file = super::peek_contents(token.as_deref(), "sxyazi/yazi", "Cargo.toml").await.unwrap();
        println!("Cargo.toml: {} bytes, first line {:?}", file.size, file.text.as_deref().and_then(|t| t.lines().next()));
        let img = super::peek_contents(token.as_deref(), "sxyazi/yazi", "assets/logo.png").await;
        println!("png: {:?}", img.map(|c| (c.too_large_or_binary, c.size)));
    }
}
