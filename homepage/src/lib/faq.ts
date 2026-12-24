// FAQ content, shared by the FAQ section and the FAQPage schema. Every answer is checked against the code.
export const FAQ = [
  {
    q: "Is Agentcity free?",
    a: "Yes. Agentcity is open source under the MIT License, so you can use it at home or at work, change it, and share it.",
  },
  {
    q: "Does my code leave my computer?",
    a: "Not by default. Agentcity downloads the repository to your machine and analyzes it there, and the app has no analytics. It talks to GitHub to download repositories, list yours if you connect an account, and check for updates. The optional AI assistant and Markdown translation are the exception: if you set up a cloud model, they send the text they work on to the provider you chose. With a local model, that stays on your computer too.",
  },
  {
    q: "Which languages does it understand?",
    a: "It reads functions, types and imports from 31 languages with tree-sitter grammars, including TypeScript, JavaScript, Python, Rust, Go, Java, C, C++, C#, Ruby, PHP, Swift, Kotlin, Scala, Dart and Zig.",
  },
  {
    q: "Which file formats can I open in the viewer?",
    a: "Beyond syntax highlighting for 143 languages in CodeMirror, Agentcity includes built-in viewers for GitHub-flavored Markdown, Mermaid diagrams, PDFs, Office documents (DOCX/PPTX/XLSX), Jupyter notebooks (.ipynb), ML tensors (.gguf, .safetensors, .npy, .parquet), 3D models, CSV/TSV tables, JSON/JSONL, SQLite databases, ZIP/TAR archives, and media files inside a city or in the standalone File Explorer.",
  },
  {
    q: "Which coding agents can Agentcity track?",
    a: "Agentcity detects 14 local coding agents (Claude Code, Codex, Cursor, OpenCode, Antigravity, Gemini CLI, Cline, Roo Code, Windsurf, GitHub Copilot CLI, Aider, Goose, Amp, and Zed), supports custom JSONL, Regex, and read-only SQLite profiles, and accepts live events over loopback HTTP/OTLP, agentcity-cli hook, and MCP report_activity.",
  },
  {
    q: "Can I analyze private repositories?",
    a: "Yes. Connect GitHub from the sidebar and your private repositories appear in the list. The access token is stored in the keychain of your system. You can also pick a folder on your disk instead.",
  },
  {
    q: "What do height, width and color mean?",
    a: "Height is lines of code and width is the number of functions. Color shows the folder a file belongs to, or the mode you pick: dependencies, complexity, unused exports, file size or type definitions.",
  },
  {
    q: "How large a repository can it open?",
    a: "The Linux kernel, with 85,000 files on the map, takes about half a minute to analyze and then opens in seconds. Large repositories load folder by folder, so you can look around while the rest appears.",
  },
  {
    q: "Do I need a fast graphics card?",
    a: "No. A city also runs on the graphics built into your processor, and Agentcity lowers the sharpness when drawing is slow. On a Windows laptop with two graphics cards it uses the faster one if the laptop is plugged in when you start the app.",
  },
  {
    q: "Can I use it from the terminal or with an AI agent?",
    a: "Yes. The repository includes a command line tool that writes a JSON snapshot of any folder, and an MCP server that lets agents ask for hubs, entry points, callers, callees and paths between files.",
  },
  {
    q: "Which platforms are supported?",
    a: "macOS 11 or newer on Apple silicon and Intel; Windows on x64, ARM64 and 32-bit x86; and Linux on x64 and ARM64, from Ubuntu 22.04 on. For Linux there is an AppImage that runs on any distribution, and a .deb for Debian and Ubuntu.",
  },
  {
    q: "Why does my computer warn me the first time?",
    a: "The app is not notarized by Apple or signed for Windows yet. On macOS, click Done, open System Settings, Privacy & Security, and click Open Anyway. The Terminal command beside the Mac download installs the app without this warning. On Windows, click More info, then Run anyway. You only do this once. If Smart App Control is on, Windows 11 blocks the app and offers no such button, because Agentcity is not signed yet. You can still use the browser demo there.",
  },
  {
    q: "How can I check a download is genuine?",
    a: "Every release file is attested by GitHub, a signed record that it was built from the Agentcity repository by its release workflow. Run gh attestation verify with the file name and the repository omkarbhad/agentcity to check it.",
  },
  {
    q: "How do updates work?",
    a: "The app checks GitHub Releases for new versions. When there is one, the sidebar offers it. Nothing is downloaded or installed until you click, and the download is verified against a signing key first. You can switch the check off in the settings.",
  },
  {
    q: "What happened to Codecity?",
    a: "Agentcity was formerly called Codecity. The repository moved from omkarbhad/codecity to omkarbhad/agentcity, and GitHub redirects the old link. The command-line tools are now agentcity-cli and agentcity-mcp. The desktop app keeps its ID (com.codecity.desktop) and its data folder, so your saved cities stay where they are.",
  },
] as const
