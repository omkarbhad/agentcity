<div align="center">
  <img src="public/logo.webp" width="112" height="112" alt="Agentcity logo: three smiling characters, a red one with ears, an amber one with feelers and a blue one with a curl" />
  <h1>Agentcity</h1>
  <p><sub>(formerly codecity)</sub></p>
  <h3>See your codebase as a 3D city and watch AI coding agents edit it live.</h3>
  <p>Every file is a building. Every agent is a small face that jumps to the roof it is working on and leaves a glowing trail.<br />Track Claude Code, Codex, Cursor and 11 more agents across 31 language grammars, then replay every file they touched before you merge.</p>

  <p>
    <a href="https://github.com/omkarbhad/agentcity/releases/latest/download/Agentcity_universal.dmg"><img src="https://img.shields.io/badge/Download-macOS-111111?style=for-the-badge&logo=apple&logoColor=white" alt="Download for macOS" /></a>
    &nbsp;
    <a href="https://github.com/omkarbhad/agentcity/releases/latest/download/Agentcity_x64-setup.exe"><img src="https://img.shields.io/badge/Download-Windows-0078D4?style=for-the-badge&logo=windows&logoColor=white" alt="Download for Windows" /></a>
    &nbsp;
    <a href="https://github.com/omkarbhad/agentcity/releases/latest/download/Agentcity_amd64.AppImage"><img src="https://img.shields.io/badge/Download-Linux-F2B705?style=for-the-badge&logo=linux&logoColor=111111" alt="Download for Linux" /></a>
  </p>
  <p><sub>Active beta &middot; v0.2.1 &middot; Runs locally &middot; No account &middot; <a href="LICENSE">MIT</a></sub></p>
</div>

<p align="center">
  <img src="docs/assets/hero.gif" width="900" alt="Agentcity: coding agents hopping between buildings in a 3D city of the Excalidraw codebase" />
</p>

<p align="center"><b><a href="https://demo.agentcity.magnova.ai">Try the live demo in your browser</a></b>, nothing to install &middot; <a href="https://agentcity.magnova.ai/film/agentcity.mp4">Watch the 29-second film</a></p>

## Why Agentcity?

Coding agents finish multi-file changes in seconds. Reviewing a 30-file diff without seeing the system layout or edit order turns judgment into guesswork. Agentcity is built for solo developers reviewing multi-file AI agent edits or onboarding onto unfamiliar repositories.

Agentcity pairs a local, deterministic codebase map with live agent replay:

- **Unlike plain diffs:** you see which files changed, in what order, and which modules depend on them before you merge.
- **Unlike file-tree-only diagram generators:** layouts come from real `tree-sitter` grammars across **31 languages** and Louvain dependency clustering, running offline on your machine.
- **Unlike cloud map SaaS:** repositories stay in local SQLite with no account, no analytics, and no upload required.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/agents-light.webp" />
    <img src="docs/assets/agents-dark.webp" width="800" alt="Claude Code and Codex side by side on the roof of restore.ts, which stands in rainbow glass, and a panel listing the files each of them read and edited" />
  </picture>
</p>

## Quickstart

Download the latest release for macOS, Windows or Linux above, or run the desktop app from source (requires Node.js, pnpm, and Rust):

```bash
git clone https://github.com/omkarbhad/agentcity.git
cd agentcity
pnpm install
pnpm desktop
```

For the CLI and MCP server setup (`codecity-cli` and `codecity-mcp`), see [Getting Started](docs/GETTING-STARTED.md).

## Track 14+ coding agents

Built-in profiles cover **Claude Code, Codex, Cursor, OpenCode, Antigravity, Gemini CLI, Cline, Roo Code, Windsurf, GitHub Copilot CLI, Aider, Goose, Amp, and Zed**. Threads in **T3 Code** show up too, with their titles, whichever agent runs them.

**Settings → Agents** lists the ones on your computer; or add a custom JSONL, Regex, or read-only SQLite profile. One-click hook installation currently supports Claude Code, Codex, Cursor, and Gemini CLI; any other tool can post events over loopback HTTP/OTLP (`127.0.0.1`) or write JSONL files to `~/.agentcity/trails`.

Each agent is a small glowing face, drawn after its own logo. Its label says what it is doing right now, such as "Run the tests" or "Waiting for your answer", and its eyes show it: they run along the lines when it reads, look down at the work when it edits and laugh when it is done. It leaves a trail of light on its way to the next file, in the 3D city, the 2D map and the network view, and the buildings it edits stand in rainbow glass that shines until the edit is committed.

## Map a codebase before reading a line

Open a local folder or paste a GitHub URL. Agentcity parses it with Rust and `tree-sitter`, then builds a city of islands:

- **Height** is lines of code.
- **Islands** are folders, file types, or groups of files that import each other.
- **Arcs** show imports and calls between files.

Switch to the network view to inspect hubs and entry points, or recolor by complexity, unused files, file size, or type count.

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

The app follows your system theme. The switch is beside Settings, at the bottom of the sidebar.

## Follow the Git history in the city

The sidebar's **Git** tab draws the branches and commits of a local project. Select a commit to read its message, open its diff and light up the buildings it changed. Stage files and commit from the same place; your own Git and its hooks do the work.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/git-light.webp" />
    <img src="docs/assets/git-dark.webp" width="800" alt="The Git tab with the branch graph and one commit selected; the two files it changed are named in the city and everything else is dimmed" />
  </picture>
</p>

## Open any file in place

Double-click a building to inspect it in a tab. Alongside CodeMirror 6 editing and syntax highlighting, Agentcity ships **19 specialized viewers** for Markdown (with Mermaid diagrams and read-aloud TTS), PDFs, Office documents, EPUBs, Jupyter notebooks, CSV/TSV tables, JSON/JSONL, logs, HAR files, hex dumps, SQLite databases, ZIP/TAR archives, fonts, media, 3D models, webpages, diffs, and ML tensor files (`.safetensors`, `.gguf`, `.npy`, `.npz`, `.parquet`). Databases, tables, logs and traces scroll through millions of rows without loading the file into memory.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/viewer-light.webp" />
    <img src="docs/assets/viewer-dark.webp" width="800" alt="A TypeScript file open in the editor next to the file tree" />
  </picture>
</p>

## Cody assistant, CLI, and MCP server

- **Cody:** answers questions about the open project with clickable file links. Works offline with ready-made answers by default, with your own key for OpenAI, Anthropic, Gemini, OpenRouter and many more, or with your own server (llama-server, LM Studio, Ollama). Pick another name, face and colour in Settings.
- **`codecity-cli`:** runs headless `analyze`, `network`, `inspect`, and `hook` commands from the terminal.
- **`codecity-mcp`:** exposes **12 MCP tools** over stdio (`overview`, `entry_points`, `hubs`, `explain`, `find_callers`, `find_callees`, `find_path`, `get_source`, `community`, `search_symbols`, `recent_changes`, `report_activity`).

## Status, license, and non-goals

Agentcity is in **active beta (`v0.2.1`)**.

- **License:** [MIT](LICENSE). Bundled fonts, icons and components keep their own licenses, listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- **Not notarized yet:** macOS warns about the app if a browser downloaded it. Click **Done**, then **System Settings -> Privacy & Security -> Open Anyway**. Or install it from Terminal, without the warning:
  ```sh
  curl -fLo /tmp/agentcity.tgz https://github.com/omkarbhad/agentcity/releases/latest/download/Agentcity_universal.app.tar.gz && rm -rf /Applications/Agentcity.app && tar xzf /tmp/agentcity.tgz -C /Applications && open -a Agentcity
  ```
- **Windows warning:** Click **More info -> Run anyway** if SmartScreen appears. If Smart App Control is on, Windows 11 blocks unsigned apps such as this one and offers no way past it for a single app.
- **Windows:** The button above is for 64-bit Intel and AMD, which is most computers. There is also an installer for [ARM64](https://github.com/omkarbhad/agentcity/releases/latest/download/Agentcity_arm64-setup.exe) (Snapdragon) and for [32-bit Windows](https://github.com/omkarbhad/agentcity/releases/latest/download/Agentcity_x86-setup.exe).
- **Linux:** The AppImage needs glibc 2.35 or newer (Ubuntu 22.04, Debian 12, Fedora 36). Make it executable, then start it. For Debian and Ubuntu there is also a [.deb](https://github.com/omkarbhad/agentcity/releases/latest/download/Agentcity_amd64.deb). For ARM64: [AppImage](https://github.com/omkarbhad/agentcity/releases/latest/download/Agentcity_aarch64.AppImage), [.deb](https://github.com/omkarbhad/agentcity/releases/latest/download/Agentcity_arm64.deb).
- **Local lexical search:** File and text search is heuristic and parallel in Rust (capped at 45,000 files / 900 ms), with no vector or embedding index.
- **Legacy CLI name:** Because the repository moved from `omkarbhad/codecity` to `omkarbhad/agentcity`, the CLI binary and npm package still use `codecity-cli` and `codecity` for compatibility.

## Contributing

Bug reports, screenshots of your repo's city, and pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md), [Development](docs/DEVELOPMENT.md), and [SECURITY.md](SECURITY.md).

---

<sub>**Docs:** [Getting Started](docs/GETTING-STARTED.md) &middot; [Features](docs/FEATURES.md) &middot; [Architecture](docs/ARCHITECTURE.md) &middot; [Development](docs/DEVELOPMENT.md) &middot; [Contributing](CONTRIBUTING.md) &middot; [Security](SECURITY.md) &middot; [License](LICENSE) (MIT)</sub>
