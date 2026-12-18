use serde::{Deserialize, Serialize};
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};

#[derive(Debug, thiserror::Error)]
pub enum GitHubError {
    #[error("Invalid GitHub URL: {0}")]
    InvalidUrl(String),
    #[error("GitHub API error: {0}")]
    ApiError(String),
    #[error("HTTP request failed: {0}")]
    HttpError(String),
}

/// GitHub site pages whose first path segment is not an account. (`github`
/// itself is a real organization, e.g. `github/gitignore`, so it is not here.)
const RESERVED_ROUTES: &[&str] = &[
    "about", "apps", "blog", "codespaces", "collections", "contact", "customer-stories",
    "dashboard", "enterprise", "events", "explore", "features", "issues", "login", "logout",
    "marketplace", "new", "notifications", "organizations", "orgs", "pricing", "pulls",
    "readme", "search", "security", "settings", "signup", "site", "sponsors", "stars",
    "topics", "trending",
];

fn valid_owner(owner: &str) -> bool {
    !owner.is_empty()
        && owner.len() <= 39
        && owner.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn valid_repo(repo: &str) -> bool {
    !repo.is_empty()
        && repo != "."
        && repo != ".."
        && repo.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

/// Accepts the forms people actually paste: `owner/repo`, `github.com/owner/repo`,
/// `https://www.github.com/owner/repo/tree/main/src?tab=readme#top`, `.git` suffixes,
/// and SSH remotes (`git@github.com:owner/repo.git`, `ssh://git@github.com/owner/repo`).
pub fn parse_github_url(url: &str) -> Result<(String, String), GitHubError> {
    let input = url.trim();
    let mut rest = input;

    // Strip the scheme / SSH prefix and remember whether a GitHub host was named.
    let mut had_host = false;
    for prefix in ["git@github.com:", "ssh://git@github.com/", "git://github.com/"] {
        if let Some(stripped) = strip_prefix_ignore_case(rest, prefix) {
            rest = stripped;
            had_host = true;
            break;
        }
    }
    if !had_host {
        let without_scheme = strip_prefix_ignore_case(rest, "https://")
            .or_else(|| strip_prefix_ignore_case(rest, "http://"))
            .unwrap_or(rest);
        let without_www = strip_prefix_ignore_case(without_scheme, "www.").unwrap_or(without_scheme);
        if let Some(stripped) = strip_prefix_ignore_case(without_www, "github.com/") {
            rest = stripped;
            had_host = true;
        } else if without_scheme != rest || without_www.eq_ignore_ascii_case("github.com") {
            // A URL, but not to a GitHub repository (another host, or the bare homepage).
            return Err(GitHubError::InvalidUrl(
                "That link is not a GitHub repository. Use a repo URL like https://github.com/owner/repo.".to_string(),
            ));
        }
    }

    // Drop the query string and fragment, then split the path.
    let path = rest.split(['?', '#']).next().unwrap_or("");
    let segments: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();

    // Shorthand without a host must be exactly `owner/repo`, so local paths are not mistaken for repos.
    if !had_host && segments.len() != 2 {
        return Err(GitHubError::InvalidUrl(format!(
            "Expected https://github.com/owner/repo or owner/repo. Got: \"{input}\""
        )));
    }

    let Some(&owner) = segments.first() else {
        return Err(GitHubError::InvalidUrl(
            "That link is the GitHub homepage, not a repository. Use a repo URL like https://github.com/owner/repo.".to_string(),
        ));
    };
    if RESERVED_ROUTES.iter().any(|r| r.eq_ignore_ascii_case(owner)) {
        return Err(GitHubError::InvalidUrl(
            "That GitHub link is a GitHub page, not a repository. Use a repo URL like https://github.com/owner/repo.".to_string(),
        ));
    }
    let Some(&repo_segment) = segments.get(1) else {
        return Err(GitHubError::InvalidUrl(format!(
            "That link is the profile of \"{owner}\", not a repository. Pick one of their repos, for example https://github.com/{owner}/<repo>."
        )));
    };
    let repo = repo_segment
        .strip_suffix(".git")
        .or_else(|| repo_segment.strip_suffix(".GIT"))
        .unwrap_or(repo_segment);

    if !valid_owner(owner) || !valid_repo(repo) {
        return Err(GitHubError::InvalidUrl(format!(
            "Expected https://github.com/owner/repo or owner/repo. Got: \"{input}\""
        )));
    }
    Ok((owner.to_string(), repo.to_string()))
}

fn strip_prefix_ignore_case<'a>(text: &'a str, prefix: &str) -> Option<&'a str> {
    let head = text.get(..prefix.len())?;
    head.eq_ignore_ascii_case(prefix).then(|| &text[prefix.len()..])
}

/// Percent-encode each `/`-separated segment, so `#`, `?`, spaces and
/// non-ASCII in a file name reach GitHub as part of the path.
fn encode_path(path: &str) -> String {
    path.split('/')
        .map(|segment| {
            segment
                .bytes()
                .map(|b| match b {
                    b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                        (b as char).to_string()
                    }
                    _ => format!("%{b:02X}"),
                })
                .collect::<String>()
        })
        .collect::<Vec<_>>()
        .join("/")
}

pub async fn fetch_file_content(
    owner: &str,
    repo: &str,
    path: &str,
    github_token: Option<&str>,
) -> Result<String, GitHubError> {
    let url = format!(
        "https://raw.githubusercontent.com/{}/{}/HEAD/{}",
        owner,
        repo,
        encode_path(path)
    );

    let client = crate::analysis::pipeline::http_client(std::time::Duration::from_secs(30));
    let mut builder = client.get(&url).header("User-Agent", "Codecity-Desktop");

    if let Some(token) = github_token {
        builder = builder.header("Authorization", format!("Bearer {}", token));
    }

    let response = builder
        .send()
        .await
        .map_err(|e| GitHubError::HttpError(e.to_string()))?;

    if !response.status().is_success() {
        return Err(GitHubError::HttpError(format!(
            "Failed to fetch {}: {}",
            path,
            response.status()
        )));
    }

    response
        .text()
        .await
        .map_err(|e| GitHubError::HttpError(e.to_string()))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CommitSummary {
    pub sha: String,
    pub message: String,
    pub author: String,
    pub date: String,
    pub files: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitHubRepoSummary {
    pub id: i64,
    pub full_name: String,
    pub html_url: String,
    pub private: bool,
    pub owner_login: String,
    pub owner_type: String,
    pub updated_at: String,
    pub default_branch: String,
}

#[derive(Debug, Deserialize)]
struct RepoOwner {
    login: String,
    #[serde(rename = "type")]
    owner_type: String,
}

#[derive(Debug, Deserialize)]
struct RepoListItem {
    id: i64,
    full_name: String,
    html_url: String,
    private: bool,
    owner: RepoOwner,
    updated_at: String,
    default_branch: String,
}

#[derive(Debug, Deserialize)]
struct CommitListItem {
    sha: String,
    commit: CommitInfo,
}

#[derive(Debug, Deserialize)]
struct CommitInfo {
    message: String,
    author: CommitAuthor,
}

#[derive(Debug, Deserialize)]
struct CommitAuthor {
    name: String,
    date: String,
}

#[derive(Debug, Deserialize)]
struct CommitDetail {
    files: Option<Vec<CommitFile>>,
}

#[derive(Debug, Deserialize)]
struct CommitFile {
    filename: String,
}

fn github_request(
    client: &reqwest::Client,
    url: String,
    github_token: Option<&str>,
) -> reqwest::RequestBuilder {
    let builder = client
        .get(url)
        .header("Accept", "application/vnd.github.v3+json")
        .header("User-Agent", "Codecity-Desktop");

    if let Some(token) = github_token {
        builder.header("Authorization", format!("Bearer {}", token))
    } else {
        builder
    }
}

pub async fn fetch_commits(
    owner: &str,
    repo: &str,
    page: usize,
    github_token: Option<&str>,
) -> Result<Vec<CommitSummary>, GitHubError> {
    let url = format!(
        "https://api.github.com/repos/{}/{}/commits?per_page=30&page={}",
        owner, repo, page
    );

    let client = crate::analysis::pipeline::http_client(std::time::Duration::from_secs(30));
    let response = github_request(&client, url, github_token)
        .send()
        .await
        .map_err(|e| GitHubError::HttpError(e.to_string()))?;

    if !response.status().is_success() {
        return Err(GitHubError::ApiError(response.status().to_string()));
    }

    let commits: Vec<CommitListItem> = response
        .json()
        .await
        .map_err(|e| GitHubError::ApiError(e.to_string()))?;

    Ok(commits
        .into_iter()
        .map(|commit| CommitSummary {
            sha: commit.sha,
            message: commit
                .commit
                .message
                .lines()
                .next()
                .unwrap_or("")
                .to_string(),
            author: commit.commit.author.name,
            date: commit.commit.author.date,
            files: Vec::new(),
        })
        .collect())
}

pub async fn fetch_repositories(
    visibility: &str,
    page: usize,
    github_token: &str,
) -> Result<Vec<GitHubRepoSummary>, GitHubError> {
    let visibility = match visibility {
        "private" => "private",
        "public" => "public",
        _ => "all",
    };
    let url = format!(
        "https://api.github.com/user/repos?visibility={}&affiliation=owner,collaborator,organization_member&sort=updated&direction=desc&per_page=100&page={}",
        visibility, page
    );

    let client = crate::analysis::pipeline::http_client(std::time::Duration::from_secs(30));
    let response = github_request(&client, url, Some(github_token))
        .send()
        .await
        .map_err(|e| GitHubError::HttpError(e.to_string()))?;

    if !response.status().is_success() {
        return Err(GitHubError::ApiError(response.status().to_string()));
    }

    let repos: Vec<RepoListItem> = response
        .json()
        .await
        .map_err(|e| GitHubError::ApiError(e.to_string()))?;

    Ok(repos
        .into_iter()
        .map(|repo| GitHubRepoSummary {
            id: repo.id,
            full_name: repo.full_name,
            html_url: repo.html_url,
            private: repo.private,
            owner_login: repo.owner.login,
            owner_type: repo.owner.owner_type,
            updated_at: repo.updated_at,
            default_branch: repo.default_branch,
        })
        .collect())
}

/// One repository from github.com/trending.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TrendingRepo {
    pub rank: u32,
    pub owner: String,
    pub name: String,
    pub full_name: String,
    pub html_url: String,
    pub description: Option<String>,
    pub language: Option<String>,
    pub language_color: Option<String>,
    pub stars: u64,
    pub forks: u64,
    /// Stars gained in the chosen period (today, this week or this month).
    pub stars_in_period: u64,
    /// Avatar URLs of the top contributors GitHub lists under "Built by".
    pub built_by: Vec<String>,
}

/// One developer from github.com/trending/developers.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TrendingDeveloper {
    pub rank: u32,
    pub login: String,
    pub name: Option<String>,
    pub avatar_url: Option<String>,
    pub html_url: String,
    /// `owner/repo` of the repository GitHub highlights for this developer.
    pub popular_repo: Option<String>,
    pub popular_repo_description: Option<String>,
}

/// `daily`, `weekly` or `monthly`; anything else falls back to `daily`.
fn trending_url(kind: &str, since: &str, language: Option<&str>) -> String {
    let since = match since {
        "weekly" | "monthly" => since,
        _ => "daily",
    };
    let mut url = String::from("https://github.com/trending");
    if kind == "developers" {
        url.push_str("/developers");
    }
    if let Some(language) = language.map(str::trim).filter(|l| !l.is_empty()) {
        url.push('/');
        url.push_str(&encode_path(&language.to_lowercase()));
    }
    url.push_str("?since=");
    url.push_str(since);
    url
}

async fn fetch_trending_html(url: &str) -> Result<String, GitHubError> {
    let client = crate::analysis::pipeline::http_client(std::time::Duration::from_secs(30));
    let response = client
        .get(url)
        .header("Accept", "text/html")
        .header("User-Agent", "Codecity-Desktop")
        .send()
        .await
        .map_err(|error| GitHubError::HttpError(error.to_string()))?;
    if !response.status().is_success() {
        return Err(GitHubError::HttpError(format!("GitHub trending returned {}", response.status())));
    }
    response.text().await.map_err(|error| GitHubError::HttpError(error.to_string()))
}

pub async fn fetch_trending(since: &str, language: Option<&str>) -> Result<Vec<TrendingRepo>, GitHubError> {
    let html = fetch_trending_html(&trending_url("repositories", since, language)).await?;
    Ok(parse_trending_repos(&html))
}

pub async fn fetch_trending_developers(
    since: &str,
    language: Option<&str>,
) -> Result<Vec<TrendingDeveloper>, GitHubError> {
    let html = fetch_trending_html(&trending_url("developers", since, language)).await?;
    Ok(parse_trending_developers(&html))
}

/// The sidebar's short list: today's top five.
pub async fn fetch_trending_repositories() -> Result<Vec<GitHubRepoSummary>, GitHubError> {
    let repos = match fetch_trending("daily", None).await {
        Ok(repos) => repos,
        Err(_) => return Ok(Vec::new()),
    };
    Ok(repos
        .into_iter()
        .take(5)
        .map(|repo| {
            let mut hasher = DefaultHasher::new();
            repo.full_name.hash(&mut hasher);
            GitHubRepoSummary {
                id: (hasher.finish() & i64::MAX as u64) as i64,
                full_name: repo.full_name,
                html_url: repo.html_url,
                private: false,
                owner_login: repo.owner,
                owner_type: "User".to_string(),
                updated_at: chrono::Utc::now().to_rfc3339(),
                default_branch: "main".to_string(),
            }
        })
        .collect())
}

fn decode_entities(text: &str) -> String {
    text.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&#x27;", "'")
        .replace("&nbsp;", " ")
}

/// Text inside the tags, entities decoded and whitespace collapsed.
fn plain_text(html: &str) -> String {
    let tags = regex::Regex::new(r"(?s)<[^>]*>").expect("valid regex");
    let text = decode_entities(&tags.replace_all(html, " "));
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn parse_count(text: &str) -> u64 {
    text.chars().filter(|c| c.is_ascii_digit()).collect::<String>().parse().unwrap_or(0)
}

/// Repo cards. Each card's repository is the link in its `<h2>` title; the first
/// link in a card can be a Sponsor or star button, so it is not used.
fn parse_trending_repos(html: &str) -> Vec<TrendingRepo> {
    let article = regex::Regex::new(r"(?s)<article\b.*?</article>").expect("valid regex");
    let title = regex::Regex::new(r#"(?s)<h2\b.*?href="/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)""#).expect("valid regex");
    let description = regex::Regex::new(r#"(?s)<p\b[^>]*>(.*?)</p>"#).expect("valid regex");
    let language = regex::Regex::new(r#"(?s)itemprop="programmingLanguage"[^>]*>(.*?)</span>"#).expect("valid regex");
    let color = regex::Regex::new(r#"repo-language-color"\s+style="background-color:\s*(#[0-9A-Fa-f]{3,8})"#).expect("valid regex");
    let stars = regex::Regex::new(r#"(?s)href="/[^"]+/stargazers"[^>]*>(.*?)</a>"#).expect("valid regex");
    let forks = regex::Regex::new(r#"(?s)href="/[^"]+/forks"[^>]*>(.*?)</a>"#).expect("valid regex");
    let period = regex::Regex::new(r"([\d,]+)\s+stars?\s+(?:today|this week|this month)").expect("valid regex");
    let avatar = regex::Regex::new(r#"<img class="avatar[^"]*"[^>]*src="([^"]+)""#).expect("valid regex");

    let mut seen = std::collections::HashSet::new();
    let mut repos = Vec::new();
    for card in article.find_iter(html).map(|m| m.as_str()) {
        let Some(caps) = title.captures(card) else { continue };
        let (owner, name) = (caps[1].to_string(), caps[2].to_string());
        let full_name = format!("{owner}/{name}");
        if !seen.insert(full_name.clone()) {
            continue;
        }
        let after_title = &card[caps.get(0).map_or(0, |m| m.end())..];
        repos.push(TrendingRepo {
            rank: repos.len() as u32 + 1,
            html_url: format!("https://github.com/{full_name}"),
            description: description
                .captures(after_title)
                .map(|c| plain_text(&c[1]))
                .filter(|d| !d.is_empty()),
            language: language.captures(card).map(|c| plain_text(&c[1])).filter(|l| !l.is_empty()),
            language_color: color.captures(card).map(|c| c[1].to_string()),
            stars: stars.captures(card).map_or(0, |c| parse_count(&plain_text(&c[1]))),
            forks: forks.captures(card).map_or(0, |c| parse_count(&plain_text(&c[1]))),
            stars_in_period: period.captures(&plain_text(card)).map_or(0, |c| parse_count(&c[1])),
            built_by: {
                let mut seen = std::collections::HashSet::new();
                avatar
                    .captures_iter(card)
                    .map(|c| decode_entities(&c[1]))
                    .filter(|url| seen.insert(url.clone()))
                    .take(5)
                    .collect()
            },
            owner,
            name,
            full_name,
        });
    }
    repos
}

/// Developer cards. They nest an `<article>` for the popular repo, so split on
/// the outer card's id instead of matching `<article>` pairs.
fn parse_trending_developers(html: &str) -> Vec<TrendingDeveloper> {
    let login = regex::Regex::new(r#"^([A-Za-z0-9-]+)""#).expect("valid regex");
    let avatar = regex::Regex::new(r#"<img class="rounded avatar-user"[^>]*src="([^"]+)""#).expect("valid regex");
    let name = regex::Regex::new(r#"(?s)<h1 class="h3 lh-condensed"[^>]*>(.*?)</h1>"#).expect("valid regex");
    let repo = regex::Regex::new(r#"(?s)Popular repo.*?<h1\b.*?href="/([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)""#).expect("valid regex");
    let repo_description = regex::Regex::new(r#"(?s)Popular repo.*?</h1>\s*<div class="f6 color-fg-muted mt-1">(.*?)</div>"#).expect("valid regex");

    let mut developers = Vec::new();
    for card in html.split(r#"<article class="Box-row d-flex" id="pa-"#).skip(1) {
        let Some(caps) = login.captures(card) else { continue };
        let login = caps[1].to_string();
        let display = name.captures(card).map(|c| plain_text(&c[1])).filter(|n| !n.is_empty() && n != &login);
        developers.push(TrendingDeveloper {
            rank: developers.len() as u32 + 1,
            html_url: format!("https://github.com/{login}"),
            name: display,
            avatar_url: avatar.captures(card).map(|c| decode_entities(&c[1])),
            popular_repo: repo.captures(card).map(|c| c[1].to_string()),
            popular_repo_description: repo_description
                .captures(card)
                .map(|c| plain_text(&c[1]))
                .filter(|d| !d.is_empty()),
            login,
        });
    }
    developers
}

pub async fn fetch_commit_files(
    owner: &str,
    repo: &str,
    sha: &str,
    github_token: Option<&str>,
) -> Result<Vec<String>, GitHubError> {
    let url = format!(
        "https://api.github.com/repos/{}/{}/commits/{}",
        owner, repo, sha
    );

    let client = crate::analysis::pipeline::http_client(std::time::Duration::from_secs(30));
    let response = github_request(&client, url, github_token)
        .send()
        .await
        .map_err(|e| GitHubError::HttpError(e.to_string()))?;

    if !response.status().is_success() {
        return Err(GitHubError::ApiError(response.status().to_string()));
    }

    let detail: CommitDetail = response
        .json()
        .await
        .map_err(|e| GitHubError::ApiError(e.to_string()))?;

    Ok(detail
        .files
        .unwrap_or_default()
        .into_iter()
        .map(|file| file.filename)
        .collect())
}

#[cfg(test)]
mod encode_path_tests {
    use super::encode_path;

    #[test]
    fn encodes_each_segment() {
        assert_eq!(encode_path("src/a b#1?.ts"), "src/a%20b%231%3F.ts");
        assert_eq!(encode_path("docs/é.md"), "docs/%C3%A9.md");
    }
}

#[cfg(test)]
mod parse_github_url_tests {
    use super::parse_github_url;

    fn ok(input: &str) -> (String, String) {
        parse_github_url(input).unwrap_or_else(|e| panic!("{input}: {e}"))
    }

    #[test]
    fn accepts_the_links_people_paste() {
        let want = ("vercel".to_string(), "next.js".to_string());
        for input in [
            "vercel/next.js",
            "github.com/vercel/next.js",
            "https://github.com/vercel/next.js",
            "https://github.com/vercel/next.js/",
            "https://github.com/vercel/next.js.git",
            "http://www.github.com/vercel/next.js",
            "HTTPS://GitHub.com/vercel/next.js",
            "https://github.com/vercel/next.js/tree/canary/packages",
            "https://github.com/vercel/next.js/blob/canary/README.md#getting-started",
            "https://github.com/vercel/next.js?tab=readme-ov-file",
            "https://github.com/vercel/next.js/issues/42",
            "git@github.com:vercel/next.js.git",
            "ssh://git@github.com/vercel/next.js",
            "  https://github.com/vercel/next.js  ",
        ] {
            assert_eq!(ok(input), want, "{input}");
        }
    }

    #[test]
    fn the_github_org_is_a_real_owner() {
        assert_eq!(ok("https://github.com/github/gitignore"), ("github".into(), "gitignore".into()));
    }

    #[test]
    fn explains_what_is_wrong() {
        let msg = |s: &str| parse_github_url(s).unwrap_err().to_string();
        assert!(msg("https://github.com/torvalds").contains("profile"));
        assert!(msg("https://github.com/").contains("homepage"));
        assert!(msg("https://github.com/settings/profile").contains("GitHub page"));
        assert!(msg("https://gitlab.com/a/b").contains("not a GitHub repository"));
        assert!(parse_github_url("./src").is_err());
        assert!(parse_github_url("/Users/me/project").is_err());
        assert!(parse_github_url("a/b/c").is_err());
    }
}

#[cfg(test)]
mod trending_tests {
    use super::*;

    const REPO_CARD: &str = r##"<article class="Box-row">
      <div class="float-right d-flex">
        <a href="/sponsors/mksglu" aria-label="Sponsor @mksglu">Sponsor</a>
        <a href="/login?return_to=%2Fmksglu%2Fcontext-mode">Star</a>
      </div>
      <h2 class="h3 lh-condensed"><a href="/mksglu/context-mode" class="Link"><span class="text-normal">mksglu /</span> context-mode</a></h2>
      <p class="col-9 color-fg-muted my-1">Keeps tool output out of your agent&#39;s context &amp; more.</p>
      <div class="f6 color-fg-muted mt-2">
        <span><span class="repo-language-color" style="background-color: #f1e05a"></span> <span itemprop="programmingLanguage">JavaScript</span></span>
        <a href="/mksglu/context-mode/stargazers" class="Link"><svg></svg> 36,756</a>
        <a href="/mksglu/context-mode/forks" class="Link"><svg></svg> 2,491</a>
        <span>Built by <a href="/mksglu"><img class="avatar mb-1 avatar-user" src="https://avatars.githubusercontent.com/u/1?s=40&amp;v=4" /></a><a href="/mksglu"><img class="avatar mb-1 avatar-user" src="https://avatars.githubusercontent.com/u/1?s=40&amp;v=4" /></a></span>
        <span class="d-inline-block float-sm-right"> 469 stars today </span>
      </div>
    </article>"##;

    #[test]
    fn a_sponsor_button_does_not_hide_the_repo() {
        let repos = parse_trending_repos(REPO_CARD);
        assert_eq!(repos.len(), 1);
        let repo = &repos[0];
        assert_eq!(repo.full_name, "mksglu/context-mode");
        assert_eq!(repo.description.as_deref(), Some("Keeps tool output out of your agent's context & more."));
        assert_eq!(repo.language.as_deref(), Some("JavaScript"));
        assert_eq!(repo.language_color.as_deref(), Some("#f1e05a"));
        assert_eq!((repo.stars, repo.forks, repo.stars_in_period), (36_756, 2_491, 469));
        assert_eq!(repo.built_by, vec!["https://avatars.githubusercontent.com/u/1?s=40&v=4".to_string()]);
        assert!(parse_github_url(&repo.html_url).is_ok());
    }

    #[test]
    fn developer_cards_with_a_nested_repo_article() {
        let html = r##"<article class="Box-row d-flex" id="pa-MervinPraison">
          <a href="/MervinPraison"><img class="rounded avatar-user" src="https://avatars.githubusercontent.com/u/454862?s=96&amp;v=4" /></a>
          <h1 class="h3 lh-condensed"><a href="/MervinPraison">Mervin Praison</a></h1>
          <article><div class="f6">Popular repo</div>
            <h1 class="h4 lh-condensed"><a href="/MervinPraison/PraisonAI"> PraisonAI</a></h1>
            <div class="f6 color-fg-muted mt-1"> Private AI agents. </div>
          </article>
        </article>
        <article class="Box-row d-flex" id="pa-solo"><h1 class="h3 lh-condensed"><a href="/solo">solo</a></h1></article>"##;
        let devs = parse_trending_developers(html);
        assert_eq!(devs.len(), 2);
        assert_eq!(devs[0].login, "MervinPraison");
        assert_eq!(devs[0].name.as_deref(), Some("Mervin Praison"));
        assert_eq!(devs[0].popular_repo.as_deref(), Some("MervinPraison/PraisonAI"));
        assert_eq!(devs[0].popular_repo_description.as_deref(), Some("Private AI agents."));
        assert_eq!(devs[1].name, None);
        assert_eq!(devs[1].popular_repo, None);
    }

    #[test]
    fn trending_urls() {
        assert_eq!(trending_url("repositories", "daily", None), "https://github.com/trending?since=daily");
        assert_eq!(trending_url("developers", "weekly", Some("Rust")), "https://github.com/trending/developers/rust?since=weekly");
        assert_eq!(trending_url("repositories", "bogus", Some("c++")), "https://github.com/trending/c%2B%2B?since=daily");
    }
}
