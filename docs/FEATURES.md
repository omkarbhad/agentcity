# Features

What Agentcity does today, grouped the way the app is laid out. Items marked
**Beta** work but are still being improved.

## See the shape of a codebase

- **3D city.** Every file is a building. Height is its line count, and the footprint grows with its functions and its height. Folders are districts, with streets between them.
- **2D map.** The same files as a treemap: folders are blocks, and a bigger tile is a longer file.
- **Three ways to group files.** By folder, by file type, or by clusters of files that import each other.
- **Five colour modes.** Dependencies, complexity, unused exports, file size and type count. Keys `1` to `5` switch between them.
- **Light and dark themes.** Daylight and dusk versions of the same city.

## Discover how files connect

- **Network view.** Files and their functions as a graph of imports and calls. The more connected a file is, the larger its dot, and the best-connected files are labelled.
- **Entry points, hubs and clusters.** Lists of the files nothing imports, the files most others import, and the groups that import each other. Picking one zooms to it.
- **Trace.** From an entry point, highlight everything it reaches, to a chosen depth.
- **Dependencies of one file.** Select a building to see what it imports and what imports it, drawn as arcs in the city and listed in the file panel.

## Read and edit the files

- **File panel.** For the selected file: lines, functions and complexity, then lists of its functions, types, imports, the files that use it and the packages it needs.
- **Built-in file viewer and editor.** Open any file in a tab beside the city, with syntax highlighting for 40+ languages. Markdown opens as a preview. Jump straight to a function.
- **Files of any length.** Databases, CSV tables, logs and JSONL traces with millions of rows open in place: scroll, jump to a row, search or filter without loading the file into memory.
- **Edit local projects.** Save, create, rename and delete files in projects opened from a folder. Deleted files go to the system Trash.
- **Explorer.** A file tree with search, per-file and per-folder hide switches, and a filter by file type.

## Watch coding agents work

- **Chronological agent trails.** Tracks ordered reads, edits, file creations/deletions, searches, shell commands, subagent branches, and file revisits across sessions, persisted locally in SQLite with incremental cursors for historical replay.
- **3D Sky-Arc trails & playback scrubber.** Renders rooftop-to-rooftop Sky-Arcs with numbered waypoint badges (`#1`, `#2`, …), rooftop builders and coloured scaffolding on edited buildings, and a playback scrubber to play, pause, step through hops, or toggle read-only hops.
- **2D map & Network trail overlays.** Displays directional, step-numbered trail edges (merging repeated hops cleanly without dropping revisits) and active/edited agent badges on the 2D map and Network canvas.
- **PC Auto-Discovery (`Scan PC`).** Scans your machine for installed coding agents, Claude Code, Codex, Cursor, OpenCode, Antigravity, Gemini CLI, Cline, Roo Code, Windsurf, GitHub Copilot CLI, Aider, Goose, Amp, and Zed, with per-agent enable switches and session counts.
- **Custom agent profiles.** Add any internal or new agent from Settings → Agents using declarative **JSONL** pointer mappings, **Regex** log tailers, or guarded read-only **SQLite** queries, with a live **Test on sample file** dry run.
- **Hooks, OTLP, drop folder & MCP.** Stream live trails over a loopback-only `127.0.0.1` HTTP & OTLP/HTTP (`/v1/traces`) receiver protected by a bearer token, pipe host agent hooks through `codecity-cli hook` (with automatic drop-folder fallback), append JSONL lines to `~/.agentcity/trails/<agent-id>/<session-id>.jsonl`, or let MCP-connected agents self-report via `codecity-mcp`'s `report_activity` tool.
- **Private by design.** Reads transcripts and databases read-only on your computer, redacts common secrets from command summaries, and binds optional ingest strictly to `127.0.0.1`. Nothing is sent off your machine.

## Find problems

- **Complexity and unused code.** Colour the city by complexity or by exports nothing imports, to see where to look first.

## Bring in a project

- **Local folders and GitHub repositories.** Open a folder, or paste a repository URL. Sign in with GitHub's device flow to list your own repositories.
- **A dashboard of cities.** Every project you have analysed, as a live preview you click to open. Progress is shown while a city is being built.
- **Commit history.** For GitHub projects, a timeline of commits and the files each one touched.
- **40+ languages.** Parsed with tree-sitter grammars: TypeScript, JavaScript, Python, Rust, Go, Java, C, C++, C#, Ruby, PHP, Swift, Kotlin, Bash, Zig, Lua, Haskell, Dart, Elixir, Scala, R, Julia, Perl, Erlang, Dockerfile, Nix, GLSL, Make, OCaml, WGSL, Groovy, GraphQL, Emacs Lisp, HCL, Protobuf, CSS, HTML, JSON, YAML, Markdown and TOML.

## For terminals and agents

- **Command line.** `codecity-cli` analyses a project and writes the full snapshot as JSON, prints its network of entry points, hubs and communities, or ingests coding-agent hook payloads via `codecity-cli hook` (posting to the local loopback listener with automatic drop-folder fallback).
- **MCP server.** `codecity-mcp` gives an LLM agent the same snapshot over MCP, with tools to find callers, callees, paths between files, and `report_activity` to self-report live agent trail events to `~/.agentcity/trails/`.

## Built to stay on your machine

- **Runs locally.** Analysis happens on your computer. No account is needed for local folders or public repositories.
- **Errors stay with you.** Crashes and failed requests are recorded on your computer and never sent. Settings → Diagnostics lists them and copies them for a bug report. If macOS stops the window because memory ran out, it loads again by itself.
- **Open source.** Free to use, change and share under the MIT License.
- **macOS and Windows.** A desktop app with verified updates. A Linux build is coming soon; until then it builds from source.
