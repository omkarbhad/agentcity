# Configuration

Agentcity needs no configuration to build or run. Projects live in a local
SQLite database, and tokens and API keys live in the operating system keychain.

## Environment variables

All are optional. `.env.example` lists the two developer switches.

| Variable | Read by | Effect |
| --- | --- | --- |
| `CODECITY_TIMING` | `codecity-core` | Any value prints timings for each phase of the network analysis. |
| `CODECITY_MCP_NO_CACHE` | `codecity-mcp` | Any value analyzes the repository again instead of using the cached snapshot. |
| `RUST_LOG` | all binaries | What to print to the terminal, for example `codecity=debug`. The app prints warnings and errors unless told otherwise. |
| `AGENTCITY_INGEST_URL`, `AGENTCITY_INGEST_TOKEN` | `codecity-cli hook` | Where to post agent events, and the bearer token to use. |
| `AGENTCITY_TRAILS_DIR` | CLI, MCP server, app | Replaces the drop folder `~/.agentcity/trails`. |
| `THESYS_API_KEY` | app | API key for the OpenUI gateway, if none is saved in Settings. |

These replace the folder or database the app reads for one coding agent:
`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `CURSOR_PROJECTS_DIR`, `CURSOR_STATE_DB`,
`OPENCODE_DB`, `OPENCODE_DATA`, `ANTIGRAVITY_BRAIN_DIR`, `GEMINI_DATA_DIR`,
`CLINE_TASKS_DIR`, `ROO_CODE_TASKS_DIR`, `WINDSURF_STORAGE_DIR`,
`COPILOT_SESSION_DIR`, `GOOSE_SESSIONS_DB`, `AMP_THREADS_DIR` and
`ZED_THREADS_DB`.

## Files

| File | What it controls |
| --- | --- |
| `src-tauri/tauri.conf.json` | App name, window, content security policy, bundle targets, file associations, update feed |
| `src-tauri/capabilities/default.json` | What the window may ask Tauri to do |
| `Cargo.toml` | Workspace members and shared dependency versions |
| `next.config.ts` | Static export to `out/`, which Tauri embeds |
| `tsconfig.json` | Path aliases `@/*` to `src/*` and `@codecity/ui/*` to `src/ui/*` |
| `components.json` | shadcn generator settings |
| `vitest.config.ts` | Frontend tests |

Tailwind v4 has no config file. Its entry point is `src/ui/styles/globals.css`.

## Names kept from Codecity

The project was called Codecity. These names stay so that existing installs,
saved data and agent hooks keep working: the crates and binaries `codecity`,
`codecity-core`, `codecity-cli` and `codecity-mcp`, the app identifier
`com.codecity.desktop`, the data folder `codecity`, and the `CODECITY_*`
variables.

## MCP server arguments

| Argument | Effect |
| --- | --- |
| `--repo <path>` | Analyze this repository at startup |
| `--snapshot <file>` | Load a snapshot written by `codecity-cli analyze` |
| `--source-root <path>` | With `--snapshot`: where to read source files from |
| `--no-gitskip` | With `--repo`: include files that `.gitignore` excludes |
