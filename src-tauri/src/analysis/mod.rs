//! App-layer wrappers around the pure `agentcity-core` analysis engine.
//!
//! Pure analysis (parsing, network, layout) lives in `agentcity-core`. This
//! module owns the persistence (db), GitHub HTTP fetches (github),
//! OAuth (auth), and pipeline orchestration (pipeline) that the desktop
//! app needs.

pub mod auth;
pub mod db;
pub mod github;
pub mod github_search;
pub mod pipeline;

pub use auth::{get_github_cli_token, get_github_user, poll_for_token, request_device_code};
pub use db::Database;
pub use github::{
    fetch_file_content, fetch_repositories,
    fetch_trending, fetch_trending_developers, fetch_trending_repositories, parse_github_url,
};
pub use pipeline::{analyze, cancel_analysis, enqueue_analyze, enqueue_refresh, AnalyzeResult};
