use once_cell::sync::Lazy;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// One client for all login calls: connection reuse, and no request can hang forever.
static CLIENT: Lazy<Client> =
    Lazy::new(|| super::pipeline::http_client(std::time::Duration::from_secs(30)));

const GITHUB_DEVICE_CODE_URL: &str = "https://github.com/login/device/code";
const GITHUB_TOKEN_URL: &str = "https://github.com/login/oauth/access_token";
const GITHUB_API_USER_URL: &str = "https://api.github.com/user";

/// Client ID of the Agentcity GitHub OAuth App, baked in at build time from
/// `AGENTCITY_GITHUB_CLIENT_ID`. The app must have "Enable Device Flow" ticked
/// (github.com/settings/developers → OAuth Apps). No client secret is needed.
/// Without it, sign-in uses the GitHub CLI login instead.
const GITHUB_CLIENT_ID: Option<&str> = option_env!("AGENTCITY_GITHUB_CLIENT_ID");

const NO_DEVICE_FLOW: &str = "Sign in with the GitHub CLI: run `gh auth login --web --scopes repo,read:org` in Terminal, then click Continue with GitHub again.";

fn client_id() -> Result<&'static str, String> {
    GITHUB_CLIENT_ID
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .ok_or_else(|| NO_DEVICE_FLOW.to_string())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeviceCodeResponse {
    pub device_code: String,
    pub user_code: String,
    pub verification_uri: String,
    pub expires_in: u64,
    pub interval: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TokenResponse {
    #[serde(rename = "access_token")]
    pub access_token: Option<String>,
    pub token_type: Option<String>,
    pub scope: Option<String>,
    pub error: Option<String>,
    pub error_description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitHubUser {
    pub id: i64,
    pub login: String,
    pub name: Option<String>,
    pub avatar_url: Option<String>,
}

fn github_error_from_body(context: &str, status: reqwest::StatusCode, body: &str) -> String {
    if let Ok(value) = serde_json::from_str::<Value>(body) {
        if let Some(error_description) = value.get("error_description").and_then(Value::as_str) {
            return format!("{context}: {error_description}");
        }
        if let Some(message) = value.get("message").and_then(Value::as_str) {
            return format!("{context}: {message}");
        }
        if let Some(error) = value.get("error").and_then(Value::as_str) {
            return format!("{context}: {error}");
        }
    }

    let trimmed = body.trim();
    if trimmed.is_empty() {
        format!("{context}: GitHub returned HTTP {status}")
    } else {
        format!("{context}: GitHub returned HTTP {status}: {trimmed}")
    }
}

/// Step 1: Request a device code from GitHub
pub async fn request_device_code() -> Result<DeviceCodeResponse, String> {
    let client_id = client_id()?;
    let resp = CLIENT
        .post(GITHUB_DEVICE_CODE_URL)
        .header("Accept", "application/json")
        .header("User-Agent", "Agentcity-Desktop")
        .form(&[("client_id", client_id), ("scope", "repo read:org")])
        .send()
        .await
        .map_err(|e| format!("Failed to request device code: {}", e))?;

    let status = resp.status();
    let body = resp
        .text()
        .await
        .map_err(|e| format!("Failed to read device code response: {}", e))?;

    // GitHub answers 404 when the client ID is unknown or Device Flow is off for the app.
    if status == reqwest::StatusCode::NOT_FOUND {
        return Err(format!(
            "GitHub rejected this app's sign-in ID (Device Flow is off or the OAuth App was removed). {NO_DEVICE_FLOW}"
        ));
    }
    if !status.is_success() {
        return Err(github_error_from_body(
            "Failed to request device code",
            status,
            &body,
        ));
    }

    let data: DeviceCodeResponse = serde_json::from_str(&body).map_err(|e| {
        github_error_from_body(
            &format!("Failed to parse device code response ({e})"),
            status,
            &body,
        )
    })?;

    Ok(data)
}

/// Step 2: Poll GitHub for the access token (user must authorize in browser first)
pub async fn poll_for_token(device_code: &str) -> Result<TokenResponse, String> {
    let resp = CLIENT
        .post(GITHUB_TOKEN_URL)
        .header("Accept", "application/json")
        .header("User-Agent", "Agentcity-Desktop")
        .form(&[
            ("client_id", client_id()?),
            ("device_code", device_code),
            ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
        ])
        .send()
        .await
        .map_err(|e| format!("Failed to poll for token: {}", e))?;

    let status = resp.status();
    let body = resp
        .text()
        .await
        .map_err(|e| format!("Failed to read token response: {}", e))?;

    if !status.is_success() {
        return Err(github_error_from_body(
            "Failed to poll for token",
            status,
            &body,
        ));
    }

    let data: TokenResponse = serde_json::from_str(&body).map_err(|e| {
        github_error_from_body(
            &format!("Failed to parse token response ({e})"),
            status,
            &body,
        )
    })?;

    Ok(data)
}

/// Step 3: Get the authenticated GitHub user info
pub async fn get_github_user(token: &str) -> Result<GitHubUser, String> {
    let resp = CLIENT
        .get(GITHUB_API_USER_URL)
        .header("Authorization", format!("Bearer {}", token))
        .header("User-Agent", "Agentcity-Desktop")
        .send()
        .await
        .map_err(|e| format!("Failed to fetch GitHub user: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("GitHub API returned status {}", resp.status()));
    }

    let user: GitHubUser = resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse GitHub user: {}", e))?;

    Ok(user)
}

/// Where `gh` lives. Apps opened from Finder or the Dock get a minimal PATH
/// (/usr/bin:/bin:…), which misses Homebrew and other install locations.
fn gh_program() -> std::path::PathBuf {
    let exe = if cfg!(windows) { "gh.exe" } else { "gh" };
    let mut dirs: Vec<std::path::PathBuf> = std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).collect())
        .unwrap_or_default();
    for dir in ["/opt/homebrew/bin", "/usr/local/bin", "/home/linuxbrew/.linuxbrew/bin", "/snap/bin"] {
        dirs.push(dir.into());
    }
    if let Some(home) = dirs::home_dir() {
        dirs.push(home.join(".local/bin"));
        dirs.push(home.join("bin"));
    }
    for var in ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"] {
        if let Some(base) = std::env::var_os(var) {
            dirs.push(std::path::PathBuf::from(&base).join("GitHub CLI"));
            dirs.push(std::path::PathBuf::from(base).join("Programs").join("GitHub CLI"));
        }
    }
    dirs.into_iter()
        .map(|dir| dir.join(exe))
        .find(|candidate| candidate.is_file())
        .unwrap_or_else(|| exe.into())
}

pub async fn get_github_cli_token() -> Result<String, String> {
    let output = super::pipeline::process::command(gh_program())
        .args(["auth", "token"])
        .output()
        .await
        .map_err(|error| {
            format!(
                "GitHub device login is unavailable and GitHub CLI fallback failed. Install GitHub CLI and run `gh auth login --web --scopes repo,read:org`, then try again. ({error})"
            )
        })?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            "GitHub device login is unavailable and no GitHub CLI session was found. Run `gh auth login --web --scopes repo,read:org`, then try again.".to_string()
        } else {
            format!(
                "GitHub device login is unavailable and GitHub CLI is not authenticated. Run `gh auth login --web --scopes repo,read:org`, then try again. ({stderr})"
            )
        });
    }

    let token = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if token.is_empty() {
        return Err(
            "GitHub CLI returned an empty token. Run `gh auth login --web --scopes repo,read:org`, then try again."
                .to_string(),
        );
    }

    Ok(token)
}

#[cfg(test)]
mod tests {
    #[test]
    fn finds_gh_outside_a_minimal_path() {
        // Only meaningful on a machine with gh installed; run with PATH=/usr/bin:/bin.
        let gh = super::gh_program();
        if std::path::Path::new("/opt/homebrew/bin/gh").is_file() {
            assert_eq!(gh, std::path::PathBuf::from("/opt/homebrew/bin/gh"));
        }
    }
}
