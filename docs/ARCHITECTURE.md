# Architecture

## System overview

Agentcity is a Tauri 2 desktop application that visualizes a codebase as an interactive 3D city.
Given a local directory or a GitHub repository, the Rust backend walks the corpus, parses every
supported source file with tree-sitter, resolves imports, runs network analysis (Louvain
communities, entry points, hubs) and a spatial layout, then persists the result as a
`CitySnapshot`. The Next.js / React 19 frontend reads that snapshot over JSON-RPC and renders it
with `@react-three/fiber`. A separate `agentcity-mcp` binary exposes the same snapshot data to LLM
agents over stdio. The architecture is a layered pipeline (ingest → parse → resolve → network →
layout → persist) sitting underneath a thin RPC dispatch layer and a renderer.

## Component diagram

```mermaid
graph TD
    subgraph Frontend["Next.js 16 / React 19 (src/)"]
        UI[App routes<br/>app/dashboard, app/project,<br/>app/analyze, app/browse, app/trending]
        Shell[ProjectShell<br/>components/city/project-shell.tsx]
        Scene[CityScene<br/>components/city/city-scene.tsx]
        Store[Zustand store<br/>components/city/use-city-store.tsx]
        TauriClient[Desktop RPC client<br/>lib/tauri.ts]
    end

    subgraph Bridge["Tauri IPC"]
        RPC[invoke 'rpc'<br/>JSON-RPC 2.0]
        Events[Tauri Events<br/>agents:event, agents:activity]
    end

    subgraph Backend["src-tauri (agentcity_lib)"]
        Dispatch[rpc::dispatch<br/>src-tauri/src/rpc.rs]
        Pipeline[analysis::pipeline<br/>analyze / enqueue / refresh]
        Agents[agents::<br/>registry, providers, custom,<br/>ingest HTTP/OTLP, fs watcher]
        DB[(SQLite Database<br/>analysis::db<br/>projects + agent_* tables)]
        GitHub[analysis::github<br/>archive + REST]
        Auth[analysis::auth<br/>device code OAuth]
    end

    subgraph Core["agentcity-core (pure)"]
        Discovery[discovery<br/>skip rules, supported ext]
        Parser[parser<br/>tree-sitter, 31 languages]
        Network[network<br/>Louvain, hubs, FCoSE]
        Layout[layout<br/>districts, CitySnapshot]
    end

    MCP[agentcity-mcp<br/>stdio JSON-RPC + report_activity]
    CLI[agentcity-cli<br/>analyze / network / inspect / hook]

    UI --> Shell --> Scene
    Shell --> Store
    Scene --> Store
    Shell --> TauriClient --> RPC --> Dispatch
    Events --> Shell
    Dispatch --> Pipeline
    Dispatch --> Agents
    Agents --> DB
    Agents --> Events
    Pipeline --> GitHub
    Pipeline --> Discovery
    Pipeline --> Parser
    Parser --> Network
    Network --> Layout
    Pipeline --> DB
    Dispatch --> Auth
    Dispatch --> DB
    MCP --> Core
    MCP -. drop folder .-> Agents
    CLI --> Core
    CLI -. loopback HTTP / drop folder .-> Agents
```

## Data flow

A typical "analyze a repo and render it" request flows as follows. References are concrete and
discoverable in the source tree.

1. **User triggers analysis.** The frontend (an `app/analyze` page or the dashboard) calls
   `enqueueAnalysis` in `src/lib/tauri.ts`, which wraps `invoke("rpc", …)`
   with a JSON-RPC 2.0 envelope.
2. **Tauri command dispatch.** `src-tauri/src/rpc.rs::rpc` parses the envelope and hands the
   request to the file of its namespace in `src-tauri/src/rpc/`. Methods include `analysis.analyze`, `analysis.enqueue`,
   `analysis.refresh`, `analysis.parseFile`, `analysis.analyzeCode`,
   `projects.*`, `files.*`, `agents.*`, `git.*`, `github.*`, `openui.*` and `user.current`.
   Three answers can be tens of megabytes, so they have commands of their own that hand their JSON
   straight to the window: `get_project_snapshot`, `get_project_network` and `regroup_project`.
3. **Pipeline orchestration.** `analysis::pipeline::analyze` (src-tauri/src/analysis/pipeline/mod.rs)
   auto-detects whether the input is a GitHub URL or a local path. For GitHub input it calls
   `download_or_clone_repo`, which first tries the tarball endpoint
   (`https://api.github.com/repos/{owner}/{repo}/tarball/HEAD`) and falls back to a shallow
   `git clone --depth 1`. Repos are cached under `dirs::data_dir()/codecity/repos/{owner}-{repo}`.
4. **Source discovery.** `collect_source_files` and `collect_source_tree_entries` walk the
   directory using rules from `agentcity_core::discovery` (skip lists: `node_modules`, `.git`,
   `dist`, `.next`, `build`, `target`, `__pycache__`, `vendor`, `.venv`, lockfiles, etc.).
5. **Parse phase.** Files are grouped by top-level folder and parsed in batches by
   `agentcity_core::parser::parse_file_batch`. Functions, types and imports are read from
   31 languages: TypeScript, JavaScript, Python, Rust, Go, Java, CSS, C, C++, CUDA, Ruby, PHP,
   Swift, Kotlin, Bash, Zig, Lua, Haskell, Dart, Elixir, Scala, R, Julia, Perl, C#, Erlang,
   Nix, GLSL, OCaml, Groovy and Emacs Lisp. The grammars are declared in the workspace `Cargo.toml`.
   Each `ParsedFile` records functions, classes, types, imports, decorators, complexity, and
   call sites.
6. **Import resolution.** `parser::resolve_internal_imports_full` cross-references imports
   against the global file index, using `TsConfigAliases` (built from `tsconfig*.json` /
   `jsconfig.json`) and `ZigDeps` (built from `build.zig.zon`) to resolve aliased paths. Re-exports,
   `import()`, `require()` and the quoted and system `#include`s of C and C++ count as links too.
7. **Network + layout.** `agentcity_core::layout::create_snapshot_with_mode_and_source_tree`
   invokes `network::compute_network_analysis` (Louvain communities, top entry points, top hubs,
   FCoSE coordinates) and produces the `CitySnapshot` (districts, file positions, network nodes
   and edges, stats, source tree).
8. **Persistence.** `analysis::db::Database::save_snapshot` stores the city and its network
   compressed, in two columns, so the city opens without reading the network. The network keeps the
   6,000 best-linked nodes, since the view draws 1,200. Progress is reported continuously via
   `db.update_project_progress`.
9. **Frontend render.** When the snapshot is ready the frontend calls `get_project_snapshot`,
   hydrates the Zustand store (`use-city-store.tsx`), and `CityScene` renders the 3D city:
   `Ground`, `DistrictGround`, `DistrictLabels`, `InstancedBuildings`, `DependencyPipes`,
   `CameraController`, `BuildingLabels`, `SelectionMarker`. Grouping by
   extension or cluster calls `regroup_project`, which returns only the new district and place of
   each file, without parsing again. The city of one folder is the same call with `folder`: a view of
   the stored files, not a second analysis.

A parallel flow powers **live coding-agent trails** (`src-tauri/src/agents/`):

1. **Discovery & registry (`agents::registry`).** Merges the built-in provider catalog (Claude Code,
   Codex, Cursor, OpenCode, Antigravity, Gemini CLI, Cline, Roo Code, Windsurf, Copilot CLI, Aider,
   Goose, Amp, Zed) with user-defined profiles stored in SQLite `agent_profiles` and drop-folder
   agents under `~/.agentcity/trails/`. `agents.discover` scans default OS locations without parsing
   full transcripts.
2. **Providers & custom parsers (`agents::providers`).** Read-only transcript and SQLite providers
   tail sessions incrementally using per-project cursors in `agent_cursors` (advancing only to the
   last complete `\n`, resetting on truncation or inode/file-id rotation, and reading third-party
   SQLite DBs with `SQLITE_OPEN_READ_ONLY`). `providers/custom.rs` runs declarative JSONL pointer,
   Regex named-capture, and guarded read-only SQLite profiles (authorizer + 1,000-row cap + 2 s
   progress timeout).
3. **Loopback ingest & drop folder (`agents::ingest`).** An optional `127.0.0.1` HTTP/1.1 listener
   requires a stored bearer token, strict loopback `Host`, absent `Origin`, JSON content type, and a
   256 KiB cap. It accepts `POST /v1/agent-events` (from `agentcity-cli hook` or hooks) and
   `POST /v1/traces` (OTLP/HTTP `gen_ai.*` spans), while `providers/dropfolder.rs` tails
   `~/.agentcity/trails/<agent-id>/<session-id>.jsonl` (fed by CLI fallback, scripts, or
   `agentcity-mcp`'s `report_activity` tool).
4. **Persistence & live push (`agents::watcher`).** Parsing and `git` run off-lock in
   `spawn_blocking`; new sessions, chronological events (`agent_sessions`, `agent_events`), and
   cursors (`agent_cursors`) are written in short SQLite transactions. A background filesystem
   watcher (`AgentTracker`) monitors active roots (debounced 250 ms) and emits Tauri
   `agents:event` and `agents:activity` push events so the 3D Sky-Arc trails, 2D map edges,
   Network canvas overlay, and `AgentsPanel` update immediately.

The **Git view** (`src-tauri/src/git_view.rs`) runs the user's own `git` in a local project and parses
its output. `git.repos`, `git.overview`, `git.log`, `git.commitDetail` and `git.patch` read; `git.stage`,
`git.unstage` and `git.commit` write, and only a commit runs the repository's hooks. The file watcher and
external diff programs are off. Content filters such as Git LFS still run, because Git cannot compare or
stage those files without them. Staging everything leaves out files with conflicts and nested
repositories. Nothing discards work, rewrites history or talks to a remote. The frontend
polls `git.overview` while the tab is open and reloads the log only when a branch or tag moved.
`src/lib/git-graph.ts` places the commits in lanes.

**Agent mascots** are faces, drawn once as a few outlines with flowing colours
(`src/lib/visualization/mascots.ts`) and moved by one set of expressions (`mascot-pose.ts`).
`mascot-shape.ts` blows the outlines up into one solid and `mascot-material.ts` paints it;
`agent-workers.tsx` places it in the city. `agent-markers.tsx` shows the same outlines as SVG on the 2D
map and the network view. `flight-trail.ts` is the light behind a flying agent, `glass-tower.ts` the
rainbow glass around the buildings agents edited.

**What an agent is doing** comes from the end of its log (`src-tauri/src/agents/turn.rs`): running a tool,
thinking, waiting for an answer or done, and since when. Only Claude Code and Codex record where a turn
ends; for the other agents the frontend falls back to the latest event (`agent-status.ts`).

**Building motion** runs on the graphics card. Each building carries its old and new place and a start
time, and the shader moves it (`building-motion.ts`), so a flight costs one uniform per frame.

**Look.** `src/ui/styles/glass.css` holds the one material for bars, sheets and menus, and
`src/ui/styles/globals.css` the colours. The accent red marks the main button, switches, progress and the
current page. The moving light belongs to Cody's message box alone. A window is a pill with an optional
sheet below it (`command-palette.tsx`, `dialog.tsx`). Pictures of the cities on the dashboard are taken once
by `city-photographer.tsx` and stored, so the dashboard draws no 3D.

## Large projects

The Linux kernel (85,000 buildings) is the size the views are built for. What keeps it smooth:

- **Neighbourhoods.** `building-tiles.ts` splits a city of more than 3,000 files into tiles. Each tile
  has one instanced mesh per building shape, so what is off screen is not drawn, and tiles far from the
  camera use simpler shapes (`createFarGeometries` in `building-archetypes.ts`).
- **Shadows on demand.** The shadow map is drawn again only when something in the city changed.
- **A painted 2D map.** `city-2d-tiles.tsx` paints all tiles on one canvas. Only headings, agents and
  the ends of selection lines are elements.
- **At most 40 islands.** More folders, file types or clusters than that share islands, and files that
  link to nothing share one cluster called "other files".

## Key abstractions

- `CitySnapshot` - `crates/agentcity-core/src/layout/mod.rs`. The canonical data contract:
  districts, sub-districts, per-file `FileData` (position, complexity, in/out degree, community,
  symbols, imports), network nodes and edges, communities, entry points, hubs, source tree, and
  stats. Serialized to JSON, persisted to SQLite, replayed to the frontend.
- `ParsedFile` - `crates/agentcity-core/src/parser.rs`. Per-file output of the tree-sitter pass:
  functions, classes, types, imports, external imports, decorators, complexity, call
  sites, frontend framework markers. Pre-layout structure.
- `AnalysisParser` - `crates/agentcity-core/src/parser.rs`. Owns the tree-sitter `Parser`
  instances; `parse_file` and `parse_file_batch` (rayon-parallel) are the public entry points.
- `Database` - `src-tauri/src/analysis/db.rs`. Mutex-wrapped `rusqlite::Connection`. Owns
  schema, projects, snapshots, settings (GitHub token, ingest bearer token/config),
  and agent tables (`agent_profiles`, `agent_sessions`, `agent_events`,
  `agent_cursors`).
- `agents` - `src-tauri/src/agents/`. Agent trail engine: built-in & custom provider parsers,
  profile `registry`, loopback HTTP/OTLP `ingest` server, and debounced filesystem `watcher`
  emitting `agents:event` / `agents:activity`.
- `rpc::dispatch` - `src-tauri/src/rpc.rs`. Sends every JSON-RPC method to the file of its
  namespace: `rpc/analysis.rs`, `rpc/projects.rs`, `rpc/files.rs` and so on. The frontend's
  entire backend contract lives in those files.
- `AppState` - `src-tauri/src/lib.rs`. Tauri-managed state holding the `Database`, `AppHandle`,
  `AgentTracker`, and loopback `IngestServer` handle. Injected into RPC handlers via `tauri::State`.
- `useCityStore` - `src/components/city/use-city-store.tsx`. Zustand store holding selection,
  hover, visualization mode (`dependencies`, `complexity`, `unused`, `filesize`, `types`), view
  dimension (`2d`, `3d`, `network`), filters, agent trail/scrubber state, and panel state. Single
  source of truth for the scene.
- `AgentcityMcp` - `crates/agentcity-mcp/src/server.rs`. MCP server exposing graphify-style
  primitives (`overview`, `explain`, `find_path`, `find_callers`, `find_callees`,
  `entry_points`, `hubs`, `get_source`, `community`, `search_symbols`, `recent_changes`) plus
  `report_activity` over stdio via `rmcp`.

## Directory structure rationale

The repo is a Cargo workspace + a Next.js app sharing a single tree. Top-level layout:

```
agentcity/
├── Cargo.toml              # Workspace root: pins shared deps (tree-sitter family, serde, rmcp)
├── package.json            # pnpm workspace root for the Next.js frontend
├── crates/
│   ├── agentcity-core/      # Pure analysis library: zero I/O, zero app deps.
│   │                       # Reused by src-tauri, agentcity-cli, and agentcity-mcp.
│   │                       # Modules: discovery, parser, network, layout.
│   ├── agentcity-cli/       # Thin CLI wrapper: `agentcity-cli analyze | network | inspect | hook`.
│   └── agentcity-mcp/       # MCP server exposing CitySnapshot queries + `report_activity` (rmcp).
├── src-tauri/              # Desktop app crate. Owns SQLite, HTTP, OAuth, RPC, agents.
│   ├── src/
│   │   ├── main.rs         # Boot: `agentcity_lib::run()`.
│   │   ├── lib.rs          # Tauri builder, AppState, project status check.
│   │   ├── rpc.rs          # JSON-RPC envelope, errors, and the route to each namespace.
│   │   ├── rpc/            # One file per namespace: reads parameters, calls the feature.
│   │   ├── files.rs        # Reading, writing and inspecting files for the viewers.
│   │   ├── records.rs      # Any line of a huge text file by number, without loading it.
│   │   ├── sqlite_view.rs  # Any row of a SQLite table by number, sorted or searched.
│   │   ├── git_view.rs     # Branches, commits, diffs, staging and committing for the Git tab.
│   │   ├── errors.rs       # Local record of crashes, failed requests and interface errors.
│   │   ├── agents/         # Coding-agent trail engine & PC auto-discovery.
│   │   │   ├── mod.rs      # Public facade (discover, activity, history, ingest, test_profile).
│   │   │   ├── types.rs    # Canonical AgentEvent, AgentSession, AgentProfile, DiscoveredAgent.
│   │   │   ├── turn.rs     # What an agent is doing now, read from the end of its log.
│   │   │   ├── registry.rs # Built-in catalog merged with SQLite custom & drop-folder profiles.
│   │   │   ├── ingest.rs   # Loopback 127.0.0.1 HTTP (/v1/agent-events) & OTLP (/v1/traces).
│   │   │   ├── watcher.rs  # Debounced filesystem watcher emitting `agents:event`/`agents:activity`.
│   │   │   └── providers/  # Built-in transcript/SQLite tailers, dropfolder, & declarative custom.rs.
│   │   └── analysis/       # App-layer wrappers around agentcity-core.
│   │       ├── auth.rs     # GitHub device-code OAuth + `gh` CLI session import.
│   │       ├── db.rs       # rusqlite Database (projects, snapshots, settings, agent_* tables).
│   │       ├── github.rs   # GitHub REST helpers (repos, commits, file content).
│   │       └── pipeline/   # Orchestration: analyze, enqueue, refresh.
│   ├── capabilities/       # Tauri 2 capability manifests.
│   └── tauri.conf.json     # Bundle, window, plugin, updater config.
├── src/                    # Next.js frontend (App Router).
│   ├── app/                # Routes: dashboard, project, analyze, browse, file, trending.
│   ├── components/
│   │   ├── city/           # 3D city scene + panels. Renders the snapshot.
│   │   ├── dashboard/      # Sidebar, city tiles, GitHub repos, New city window.
│   │   └── ui/             # Shared low-level UI primitives.
│   ├── hooks/              # use-mobile.
│   └── lib/
│       ├── tauri.ts        # JSON-RPC client (single `invoke("rpc", …)` entry).
│       ├── app-updater.ts  # Finds, downloads and installs a newer version.
│       ├── types/city.ts   # TS mirror of CitySnapshot.
│       └── visualization/  # Building dimensions, city bounds, color utilities.
├── homepage/               # Separate Astro project for the marketing site.
├── schemas/                # JSON schema for components.json.
├── scripts/                # Icon and assistant-prompt generators.
└── docs/                   # Project documentation (this file lives here).
```

The split is deliberate: `agentcity-core` is the analysis engine, pure, deterministic, free of
HTTP/DB/Tauri. `src-tauri` adds the desktop concerns (persistence, network, IPC).
`agentcity-cli` and `agentcity-mcp` reuse `agentcity-core` directly without inheriting any desktop
baggage, which is what keeps the engine shippable as a GitHub Action, a CLI, or an MCP server
without forking.
