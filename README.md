<div align="center">
  <img src="public/brand/app-icon.png" width="88" height="88" alt="Agentcity logo" />
  <h1>Agentcity</h1>
  <p><sub>(formerly codecity)</sub></p>
  <h3>See your codebase as a 3D city and watch AI coding agents edit it live.</h3>
  <p>Every file is a building. Every agent is a builder on its roof.<br />Track Claude Code, Codex, Cursor and 11 more agents across 41 language grammars, then replay every file they touched before you merge.</p>

  <p>
    <a href="https://github.com/omkarbhad/agentcity/releases/latest"><img src="https://img.shields.io/badge/Download-macOS-111111?style=for-the-badge&logo=apple&logoColor=white" alt="Download for macOS" /></a>
    &nbsp;
    <a href="https://github.com/omkarbhad/agentcity/releases/latest"><img src="https://img.shields.io/badge/Download-Windows-0078D4?style=for-the-badge&logo=windows&logoColor=white" alt="Download for Windows" /></a>
  </p>
  <p><sub>Active beta &middot; v0.1.2 &middot; Runs locally &middot; No account &middot; <a href="LICENSE">MIT</a></sub></p>
</div>

<p align="center">
  <img src="docs/assets/hero.gif" width="900" alt="Agentcity: coding agents hopping between buildings in a 3D city of the Excalidraw codebase" />
</p>

## Why Agentcity?

Coding agents finish multi-file changes in seconds. Reviewing a 30-file diff without seeing the system layout or edit order turns judgment into guesswork. Agentcity is built for solo developers reviewing multi-file AI agent edits or onboarding onto unfamiliar repositories.

Agentcity pairs a local, deterministic codebase map with live agent replay:

- **Unlike plain diffs:** you see which files changed, in what order, and which modules depend on them before you merge.
- **Unlike file-tree-only diagram generators:** layouts come from real `tree-sitter` grammars across **41 languages** and Louvain dependency clustering, running offline on your machine.
- **Unlike cloud map SaaS:** repositories stay in local SQLite with no account, no analytics, and no upload required.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/agents-light.webp" />
    <img src="docs/assets/agents-dark.webp" width="800" alt="Agent mode: step 8 of a replay selected on the city, with a panel listing the files Claude Code and Codex read and edited" />
  </picture>
</p>

## Quickstart

Download the latest release for macOS or Windows above, or run the desktop app from source (requires Node.js, pnpm, and Rust):

```bash
git clone https://github.com/omkarbhad/agentcity.git
cd agentcity
pnpm install
pnpm desktop
```

For the CLI and MCP server setup (`codecity-cli` and `codecity-mcp`), see [Getting Started](docs/GETTING-STARTED.md).

## Track 14+ coding agents

Built-in profiles cover **Claude Code, Codex, Cursor, OpenCode, Antigravity, Gemini CLI, Cline, Roo Code, Windsurf, GitHub Copilot CLI, Aider, Goose, Amp, and Zed**.

Click **Scan PC** to discover local sessions automatically, or add a custom JSONL, Regex, or read-only SQLite profile. One-click hook installation currently supports Claude Code, Codex, Cursor, and Gemini CLI; any other tool can post events over loopback HTTP/OTLP (`127.0.0.1`) or write JSONL files to `~/.agentcity/trails`.

## Map a codebase before reading a line

Open a local folder or paste a GitHub URL. Agentcity parses it with Rust and `tree-sitter`, then builds a city of islands:

- **Height** is lines of code.
- **Islands** are folders, types, or Louvain communities.
- **Arcs** show imports and calls between files.

Switch to the network view to inspect hubs and entry points, or recolor by complexity, unused exports, file size, or type count.

<table>
  <tr><th></th><th>Dark</th><th>Light</th></tr>
  <tr>
    <th>3D city</th>
    <td><img src="docs/assets/city-dark.webp" alt="The Excalidraw repository as a 3D city of islands, dark mode" /></td>
    <td><img src="docs/assets/city-light.webp" alt="The Excalidraw repository as a 3D city of islands, light mode" /></td>
  </tr>
  <tr>
    <th>2D map</th>
    <td><img src="docs/assets/map-dark.webp" alt="The same repository as a treemap grouped by folder, dark mode" /></td>
    <td><img src="docs/assets/map-light.webp" alt="The same repository as a treemap grouped by folder, light mode" /></td>
  </tr>
  <tr>
    <th>Network</th>
    <td><img src="docs/assets/network-dark.webp" alt="The import graph with the most connected files labelled, dark mode" /></td>
    <td><img src="docs/assets/network-light.webp" alt="The import graph with the most connected files labelled, light mode" /></td>
  </tr>
</table>

The app follows your system theme. You can also pick one in Settings.

## Open any file in place

Double-click a building to inspect it in a tab. Alongside CodeMirror 6 editing and syntax highlighting, Agentcity ships **19 specialized viewers** for Markdown (with Mermaid diagrams and read-aloud TTS), PDFs, Office documents, EPUBs, Jupyter notebooks, CSV/TSV tables, JSON/JSONL, logs, HAR files, hex dumps, SQLite databases, ZIP/TAR archives, fonts, media, 3D models, webpages, diffs, and ML tensor files (`.safetensors`, `.gguf`, `.npy`, `.npz`, `.parquet`). Databases, tables, logs and traces scroll through millions of rows without loading the file into memory.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/viewer-light.webp" />
    <img src="docs/assets/viewer-dark.webp" width="800" alt="A TypeScript file open in the editor next to the file tree" />
  </picture>
</p>

## Cody assistant, CLI, and MCP server

- **Cody:** answers questions about the open project with clickable file links. Runs in built-in demo mode by default, via Thesys gateway, or against any local/OpenAI-compatible endpoint (such as `http://127.0.0.1:8080/v1`).
- **`codecity-cli`:** runs headless `analyze`, `network`, `inspect`, and `hook` commands from the terminal.
- **`codecity-mcp`:** exposes **12 MCP tools** over stdio (`overview`, `entry_points`, `hubs`, `explain`, `find_callers`, `find_callees`, `find_path`, `get_source`, `community`, `search_symbols`, `recent_changes`, `report_activity`).

## Status, license, and non-goals

Agentcity is in **active beta (`v0.1.2`)**.

- **License:** [MIT](LICENSE). Bundled fonts, icons and components keep their own licenses, listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- **Not notarized yet:** On macOS, open **System Settings -> Privacy & Security -> Open Anyway** on first launch. On Windows, click **More info -> Run anyway** if SmartScreen appears.
- **No prebuilt Linux download yet:** Build from source on Linux using [Getting Started](docs/GETTING-STARTED.md).
- **Local lexical search:** File and text search is heuristic and parallel in Rust (capped at 45,000 files / 900 ms), with no vector or embedding index.
- **Legacy CLI name:** Because the repository moved from `omkarbhad/codecity` to `omkarbhad/agentcity`, the CLI binary and npm package still use `codecity-cli` and `codecity` for compatibility.

## Contributing

Bug reports, screenshots of your repo's city, and pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md), [Development](docs/DEVELOPMENT.md), and [SECURITY.md](SECURITY.md).

---

<sub>**Docs:** [Getting Started](docs/GETTING-STARTED.md) &middot; [Features](docs/FEATURES.md) &middot; [Architecture](docs/ARCHITECTURE.md) &middot; [Development](docs/DEVELOPMENT.md) &middot; [Contributing](CONTRIBUTING.md) &middot; [Security](SECURITY.md) &middot; [License](LICENSE) (MIT)</sub>
