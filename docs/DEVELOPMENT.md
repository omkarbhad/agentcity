# Development

Start with [Getting Started](GETTING-STARTED.md) for the tools you need. See
[Architecture](ARCHITECTURE.md) for how the parts fit together.

## Commands

| Command | What it does |
| --- | --- |
| `pnpm desktop` | Runs the desktop app with hot reload |
| `pnpm dev` | Runs the interface alone on port 3000; calls to the backend fail |
| `pnpm type-check` | Type-checks the frontend (`pnpm lint` is the same) |
| `pnpm test` | Runs the frontend tests |
| `pnpm build` | Writes the static export to `out/` |
| `pnpm build:desktop` | Builds a debug app binary without an installer |
| `pnpm bundle:desktop` | Builds the release installers |
| `pnpm dev:homepage`, `pnpm lint:homepage`, `pnpm build:homepage` | Runs, type-checks or builds the marketing site in `homepage/` |
| `pnpm openui:spec` | Regenerates the assistant's component spec and prompts |
| `pnpm icons:material` | Refreshes the file icons in `public/icons/material/` |
| `cargo test --workspace` | Runs the Rust tests |
| `cargo clippy --workspace --all-targets` | Lints the Rust code |
| `cargo run -p agentcity-cli -- analyze <path>` | Analyzes a folder without the app |
| `cargo run -p agentcity-mcp -- --repo <path>` | Starts the MCP server on stdio |

Release bundles are signed for the updater. Without
`TAURI_SIGNING_PRIVATE_KEY`, `pnpm bundle:desktop` builds the app and then stops
with a signing error. The app in `target/release/bundle/` still works.

Next.js hot-reloads the interface. A change to a `.rs` file rebuilds and
restarts the app. Restart `pnpm desktop` yourself after you edit `Cargo.toml`,
`next.config.ts`, `tauri.conf.json` or a capability file.

## Where things are

| Path | Contents |
| --- | --- |
| `crates/agentcity-core/` | Analysis engine: file discovery, tree-sitter parsing, import resolution, network analysis, city layout. No database, network or Tauri code |
| `crates/agentcity-cli/` | `analyze`, `network`, `inspect` and `hook` commands |
| `crates/agentcity-mcp/` | MCP server over the same snapshot |
| `src-tauri/src/lib.rs` | App setup and shared state |
| `src-tauri/src/rpc.rs`, `rpc/` | Every backend call, one file per namespace |
| `src-tauri/src/analysis/` | Database, GitHub access and the analysis pipeline |
| `src-tauri/src/agents/` | Coding-agent discovery, transcript readers, event receiver |
| `src-tauri/src/files.rs`, `search.rs`, `inspect_ml.rs` | File operations, workspace search, tensor inspection |
| `src-tauri/src/openui.rs`, `translate.rs` | The optional AI assistant and Markdown translation |
| `src/app/` | Routes: `dashboard`, `project`, `analyze`, `browse`, `file`, `trending`, `explore`, `repos` |
| `src/components/city/` | The 3D, 2D and network views, the editor, the file viewers and the panels |
| `src/components/dashboard/` | Project list and new-city dialog |
| `src/components/base/`, `application/`, `foundations/` | Shared interface components |
| `src/lib/tauri.ts` | Typed client for every backend call |
| `src/lib/types/city.ts` | TypeScript mirror of `CitySnapshot` |

Import icons from `src/components/ui/icons.ts`.

## Add an RPC method

1. Add a params struct in `src-tauri/src/rpc/<namespace>.rs` with
   `#[derive(Deserialize)]` and `#[serde(rename_all = "camelCase")]`.
2. Write the handler in the module it belongs to.
3. Add an arm to `dispatch` in that file, named `namespace.action`:

   ```rust
   "projects.rename" => {
       let params: RenameParams = parse_params(params)?;
       // call the handler, map its error, serialize the result
   }
   ```

4. Add a typed wrapper in `src/lib/tauri.ts`.

For slow work, follow `enqueue_analyze` in
`src-tauri/src/analysis/pipeline/mod.rs`: record the job, run it in the
background, save progress, and honour cancellation.

If you add a field to `CitySnapshot`, mark it `#[serde(default)]` so saved
snapshots still load, and update `src/lib/types/city.ts`.

## Add a language

1. Add the `tree-sitter-<language>` crate to `[workspace.dependencies]` in
   `Cargo.toml`, and to `crates/agentcity-core/Cargo.toml`.
2. In `crates/agentcity-core/src/parser.rs`, add a `FileType` variant, map its
   extensions in `FileType::from_path`, and register the grammar in
   `language_table()`.
3. Extend `walk_tree` to extract functions, types and imports. Without this the
   file still appears in the city, but with no symbols.
4. Add a parser test, and add the language to [Features](FEATURES.md).

`AnalysisParser::new()` skips a grammar whose ABI does not match, so a language
that never parses usually means a version mismatch.

## Look inside a snapshot

```bash
cargo run -p agentcity-cli -- analyze . --json --pretty
cargo run -p agentcity-cli -- inspect snapshot.json --node src/lib/tauri.ts
```

## Common problems

- **"window.__TAURI__ is undefined".** You opened the interface in a browser.
  Use `pnpm desktop` for anything that needs the backend.
- **`tauri build` finds no frontend.** `out/` is missing. Run `pnpm build`.
- **Something works in development but is blocked in the built app.** The
  content security policy applies only to built apps (`devCsp` is off). Check
  `app.security.csp` in `tauri.conf.json`.
