<div align="center">
  <img src="public/brand/app-icon.png" width="88" height="88" alt="Agentcity logo" />
  <h1>Agentcity</h1>
  <h3>Watch your AI coding agents work, live, inside a 3D city of your code.</h3>
  <p>Every file is a building. Every agent is a builder on its roof.<br />See where Claude Code, Codex, Cursor and 11 more agents are working, then replay exactly what they changed before you merge.</p>

  <p>
    <a href="https://github.com/omkarbhad/agentcity/releases/latest"><img src="https://img.shields.io/badge/Download-macOS-111111?style=for-the-badge&logo=apple&logoColor=white" alt="Download for macOS" /></a>
    &nbsp;
    <a href="https://github.com/omkarbhad/agentcity/releases/latest"><img src="https://img.shields.io/badge/Download-Windows-0078D4?style=for-the-badge&logo=windows&logoColor=white" alt="Download for Windows" /></a>
  </p>
  <p><sub>Free for personal use &middot; Runs on your computer &middot; No account</sub></p>
</div>

<p align="center">
  <img src="docs/assets/hero.gif" width="900" alt="Agentcity: coding agents hopping between buildings in a 3D city of the Excalidraw codebase" />
</p>

## Your agent changed 30 files. Which ones, and in what order?

Coding agents work fast and out of sight. You find out what they did when the diff lands.

Agentcity shows it while it happens. A builder stands on the roof of the file each agent is editing. Arcs trace the path it took from file to file, numbered in order, so you can see that it read the config, opened the router, then rewrote the tests. Drag the timeline back to replay a whole session step by step.

<p align="center">
  <img src="docs/assets/agent-mode.webp" width="800" alt="A builder on the roof of the file Claude Code is editing, with scaffolding on files it changed" />
</p>

## Works with the agents you already use

Claude Code · Codex · Cursor · Gemini CLI · Antigravity · OpenCode · GitHub Copilot CLI · Cline · Roo Code · Windsurf · Aider · Goose · Amp · Zed

Agentcity finds them on your computer by itself. Click **Scan PC** and they show up. Using something else? Point Agentcity at its log file and it joins the city.

## Know a new codebase before you read a line of it

Open a folder or paste a GitHub link. Agentcity turns it into a city of islands:

- **Tall towers are big files.** You spot the 3,000-line monsters from across the map.
- **Islands are folders.** You see how the project is laid out at a glance.
- **Arcs show who depends on whom.** Click a building and see everything it imports and everything that imports it.

Switch to the network view to find the files everything leans on, or color the city by complexity to see where the hard parts are.

| Network view | 2D map |
| --- | --- |
| ![The network view with the most-connected files labelled](docs/assets/view-network.webp) | ![The city as a flat 2D map](docs/assets/view-2d.webp) |

## Open anything without leaving the city

Double-click a building to read it. Code comes with syntax highlighting for 40+ languages, and the same viewer opens Markdown, PDFs, Word and Excel files, Jupyter notebooks, SQLite databases, 3D models and ML model files.

<p align="center">
  <img src="docs/assets/file-viewer.webp" width="800" alt="The file viewer next to the file tree" />
</p>

## Ask about the code

Cody, the built-in assistant, answers questions about the project you have open and links its answers to the files. Use any OpenAI-compatible model, or a local one if you want everything offline.

## Your code stays on your computer

Agentcity runs entirely on your machine. It needs no account, sends no analytics, and only reads your agents' logs; it never changes them.

## FAQ

<details>
<summary><strong>Is it free?</strong></summary>

Yes, for personal, educational, research and nonprofit use. Commercial use isn't allowed under the current [license](LICENSE).
</details>

<details>
<summary><strong>Can I use it at work?</strong></summary>

Not yet. The current license covers personal and non-commercial use only. If your team wants Agentcity, [open an issue and say so](https://github.com/omkarbhad/agentcity/issues/new/choose). That tells us a work license is worth offering.
</details>

<details>
<summary><strong>macOS says the app can't be opened. What do I do?</strong></summary>

The app isn't notarized by Apple yet. Open **System Settings → Privacy & Security**, scroll down, and click **Open Anyway** next to Agentcity. You only need to do this once. On Windows, click **More info → Run anyway** if SmartScreen appears.
</details>

<details>
<summary><strong>Does it work on Linux?</strong></summary>

Not as a download yet. You can [build it from source](docs/GETTING-STARTED.md) on Linux today.
</details>

<details>
<summary><strong>Can my agent use it too?</strong></summary>

Yes. Agentcity includes an MCP server, so Claude Code, Cursor and other MCP clients can ask it things like "who calls this function?" or "what's the shortest path between these two files?". There's also a command-line tool. See [CLI and MCP setup](docs/GETTING-STARTED.md#first-run--cli-codecity-cli).
</details>

<details>
<summary><strong>Which languages does it understand?</strong></summary>

40+, including TypeScript, JavaScript, Python, Rust, Go, Java, C, C++, C#, Ruby, PHP, Swift and Kotlin. The full list is in [Features](docs/FEATURES.md#bring-in-a-project).
</details>

## Like it?

Star the repo so more people find it. Post a screenshot of your own repo's city, because nobody's codebase looks like anyone else's. And [tell us what to build next](https://github.com/omkarbhad/agentcity/issues/new/choose).

---

<sub>**For developers:** [Build from source](docs/GETTING-STARTED.md) · [CLI and MCP server](docs/GETTING-STARTED.md#first-run--cli-codecity-cli) · [All features](docs/FEATURES.md) · [Architecture](docs/ARCHITECTURE.md) · [Development](docs/DEVELOPMENT.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [License](LICENSE) (PolyForm Noncommercial 1.0.0)</sub>
