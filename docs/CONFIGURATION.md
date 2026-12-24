# Configuration

Agentcity needs no configuration to build or run. Projects live in a local
SQLite database, and tokens and API keys live in the operating system keychain.

## Environment variables

All are optional. `.env.example` lists the two developer switches.

| Variable | Read by | Effect |
| --- | --- | --- |
| `AGENTCITY_MCP_NO_CACHE` | `agentcity-mcp` | Any value analyzes the repository again instead of using the cached snapshot. |
| `RUST_LOG` | all binaries | What to print to the terminal, for example `debug`, which adds timings for requests and each phase of the network analysis. The app prints warnings and errors unless told otherwise, and always writes its log file (see Files). |
| `AGENTCITY_INGEST_URL`, `AGENTCITY_INGEST_TOKEN` | `agentcity-cli hook` | Where to post agent events, and the bearer token to use. |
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

The app writes two files to its data folder, on macOS
`~/Library/Application Support/codecity`. Neither is sent anywhere, and tokens
and the path of the home folder are taken out of both.

| File | What it holds |
| --- | --- |
| `errors.jsonl` | The last 200 errors, shown in Settings → Diagnostics |
| `agentcity.log` | What the app did: starts, analyses with the time each step took, slow requests, warnings and errors. At 2 MB it becomes `agentcity.log.old` and a new one starts |

Tailwind v4 has no config file. Its entry point is `src/ui/styles/globals.css`.

## Names kept from Codecity

The project was called Codecity. These names stay so that existing installs
keep their saved cities, settings and keys: the app identifier and keychain
service `com.codecity.desktop`, the data folder `codecity`, and the interface's
storage keys (`codecity:*`, `codecity-settings`).

The crates and programs were renamed: `codecity-cli` is now `agentcity-cli`, and
`codecity-mcp` is now `agentcity-mcp`. Agent hooks and MCP settings that name the
old programs keep working with the copy you built then. Change the name in them
when you build a new one.

## MCP server arguments

| Argument | Effect |
| --- | --- |
| `--repo <path>` | Analyze this repository at startup |
| `--snapshot <file>` | Load a snapshot written by `agentcity-cli analyze` |
| `--source-root <path>` | With `--snapshot`: where to read source files from |
| `--no-gitskip` | With `--repo`: include files that `.gitignore` excludes |
