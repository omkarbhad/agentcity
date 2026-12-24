# Features

What Agentcity does today, grouped the way the app is laid out. Items marked
**Beta** work but are still being improved.

## See the shape of a codebase

- **3D city.** Every file is a building. Height is its line count, and the footprint grows with its functions and its height. Each folder is an island, and the parts inside it have their own colour, plot and name. The bar above the city can split islands by deeper folders or put everything on one. The Infinite style stands the same plots on open ground that runs to the horizon.
- **2D map.** The same files as a treemap: folders are blocks, and a bigger tile is a longer file.
- **A folder as its own city.** Right-click a folder and choose "Show as its own city". It opens in a tab beside the city with only that folder's files, in all three views. It is a view of the same project, so nothing is copied or analysed again.
- **Three ways to group files.** By folder, by file type, or by clusters of files that import each other; files without links stay together.
- **Five colour modes.** Group (folder, file type or cluster), complexity, unused exports, file size and type count. Keys `1` to `5` switch between them, and a legend shows what the colours mean.
- **Trees on or off.** A button in the bar above the city hides the trees when you want only the buildings.
- **A city that builds itself.** The ground appears first, then the buildings rise from the middle outwards. When you group the files another way, every building flies to its new place, so you can follow where your files went. With "Reduce motion" on, the city changes without the show.
- **Light and dark themes.** Day and night versions of the same city. The switch is beside Settings, at the bottom of the sidebar.
- **Very large repositories.** The Linux kernel, with 85,000 files on the map, takes about half a minute to analyse, then opens in seconds and stays smooth.

## Discover how files connect

- **Network view.** Files and their functions as a graph of imports and calls. The more connected a file is, the larger its dot, and the best-connected files are labelled.
- **Entry points, hubs and clusters.** Lists of the files nothing imports, the files most others import, and the groups that import each other. Picking one zooms to it.
- **Trace.** From an entry point, highlight everything it reaches, to a chosen depth.
- **Dependencies of one file.** Select a building to see what it imports and what imports it, drawn as arcs in the city and listed in the file panel.

## Read and edit the files

- **File panel.** For the selected file: lines, functions and complexity, then lists of its functions, types, imports, the files that use it and the packages it needs.
- **Built-in file viewer and editor.** Open any file in a tab beside the city, with syntax highlighting for 40+ languages. Markdown opens as a preview that follows GitHub: alerts, footnotes, math, emoji and tables included. Jump straight to a function.
- **Diagrams.** Mermaid blocks and `.mmd` files are drawn in the app's colours: every group of a flowchart has its own, and decisions, stores and ends stand out. Pinch, or hold ⌘ and scroll, to zoom at the pointer.
- **Translate a Markdown file.** One click writes it in another language with your own model. The language and the model are in Settings, under Cody, and the file itself stays as it is.
- **Read a file aloud.** With a voice of your computer, a speech model of your provider (OpenAI, Gemini, Groq, OpenRouter), or a speech server of your own such as Kokoro. Voice and speed are in Settings, under Cody.
- **Files of any length.** Databases, CSV tables, logs and JSONL traces with millions of rows open in place: scroll, jump to a row, search or filter without loading the file into memory.
- **Edit local projects.** Save, create, rename, copy, move and delete files and folders in projects opened from a folder. Select several with ⌘ or Shift, drag them onto a folder (with ⌥ to copy), or press ⌘⌫. Deleted files go to the system Trash.
- **Search.** `⌘K` or `/` finds files, folders and lines of code in one list, with switches for names only, content only and upper and lower case.
- **Explorer.** A file tree with search and per-file and per-folder hide switches. Sidebars you close stay closed, also in the next project.

## Watch coding agents work

- **Chronological agent trails.** Tracks ordered reads, edits, file creations/deletions, searches, shell commands, subagent branches, and file revisits across sessions, persisted locally in SQLite with incremental cursors for historical replay.
- **What each agent is doing.** The label in the city and the panel say it in words, with the time it has taken: "Run the login tests", "Searching renderScene", "Thinking", "Waiting for your answer", "Failed: pnpm lint", "Done". Claude Code and Codex write all of this in their logs. The logs of the other agents do not say when a turn ends, so for those you see the latest step. An agent that waits for a permission still shows as running, because no log records that.
- **A face for each agent.** Every built-in agent is a small glowing face drawn after its own logo: Claude Code's orange crab, Codex's blue prompt, Copilot's goggles, and so on; other agents get a robot in their colour. Settings → Agents gives any agent another name, face or colour. The face jumps to the file being worked on and leaves a glowing trail. Its look shows what it is doing there: its eyes run along the lines when it reads, look down when it edits, look up when it thinks and laugh when it is done, and it shakes its head when a command fails. With "Reduce motion" on, it stays still.
- **3D Sky-Arc trails & playback scrubber.** Rainbow glass stands around the building each agent works on right now, and one Sky-Arc shows how it got there. Choose a session or start a replay to see its whole trail, with a playback scrubber to play, pause, step through hops, or toggle read-only hops. Steps are numbered (`#1`, `#2`, …) during a replay and when one session is selected.
- **2D map & Network trail overlays.** The same mascots and trails on the 2D map and Network canvas, with repeated hops merged and revisits kept.
- **Agents found for you.** Settings → Agents lists the coding agents installed on your computer: Claude Code, Codex, Cursor, OpenCode, Antigravity, Gemini CLI, Cline, Roo Code, Windsurf, GitHub Copilot CLI, Aider, Goose, Amp, and Zed. Threads in T3 Code are read as well, with their titles, for every agent it runs. Each has a switch and its number of sessions.
- **Your own agents.** Add any other agent in Settings → Agents using declarative **JSONL** pointer mappings, **Regex** log tailers, or guarded read-only **SQLite** queries, and try them on a file with **Test** before saving.
- **Hooks, OTLP, drop folder & MCP.** Stream live trails over a loopback-only `127.0.0.1` HTTP & OTLP/HTTP (`/v1/traces`) receiver protected by a bearer token, pipe host agent hooks through `agentcity-cli hook` (with automatic drop-folder fallback), append JSONL lines to `~/.agentcity/trails/<agent-id>/<session-id>.jsonl`, or let MCP-connected agents self-report via `agentcity-mcp`'s `report_activity` tool.
- **Private by design.** Reads transcripts and databases read-only on your computer, redacts common secrets from command summaries, and binds optional ingest strictly to `127.0.0.1`. Nothing is sent off your machine.

## Ask Cody

Cody is the assistant in the panel beside the city:

- **Questions about the open project.** Cody starts with a map of the project, searches it in plain words, reads the files it needs and shows each step. Answers are short text, with a diagram or a table only where it helps. File names in the answer open the file.
- **Quick questions.** `/overview`, `/hubs`, `/startup` and `/risks`, or type `@` to add a file.
- **Your choice of model.** One of more than 35 providers with your own key, among them OpenAI, Anthropic, Gemini, Mistral, Groq, OpenRouter and Amazon Bedrock, or your own server (llama-server, LM Studio, Ollama or anything that speaks the OpenAI API). Without a model, Cody gives ready-made answers from the project's own data and works offline.
- **Your own assistant.** Settings → Cody changes the name, the face (cat, beetle, drop, bear, sprout or bunny) and the colour, which is also the colour of the light in the panel.

## Follow the Git history

For projects opened from a local folder, in the sidebar's **Git** tab:

- **Branch graph.** Commits of every branch, or one branch, with tags and what is not pushed yet. Older commits load as you scroll.
- **Commits in the city.** Select a commit to see its message and files. The buildings it changed stay lit while the rest of the city dims, in 3D, 2D and Network.
- **Diffs in a tab.** Open a whole commit or one file next to the city.
- **Stage and commit.** Stage files one by one or all at once (files with conflicts wait until you stage them yourself), write a message and commit with `⌘Enter`. It runs your own Git, so hooks and signing work as in the terminal, and a failing hook's output is shown.
- **Repositories inside folders.** When a project holds several repositories, a menu switches between them.

## Find problems

- **Complexity and unused code.** Colour the city by complexity, or by files nothing imports, to see where to look first. Tests, scripts, configuration and other files that start on their own do not count as unused.

## Bring in a project

- **New city.** One field for everything: paste a GitHub link, type a folder such as `~/Code/app`, or type words to search your folders and GitHub. A repository shows its files before you build it.
- **A dashboard of cities.** Every project is a picture of its own city that you click to open, as tiles or as a list. Put cities in coloured groups. A city that is being built rises in its tile while you wait.
- **File explorer.** Works like the Finder: select with ⌘, Shift or a box, drag to move, cut, copy, duplicate, rename in place, undo a move, delete many at once. Sort by any column, group by kind, date or size. Open files in the same viewers and build a city from any folder.
- **Trending and your repositories.** Browse what is popular on GitHub, or sign in with GitHub's device flow to list your own repositories.
- **Your folder for GitHub copies.** Settings → Appearance → Files chooses where repositories are saved. The app replaces a copy only if nothing in it was changed.
- **Ignored files in or out.** The project menu switches "Respect .gitignore" for each city.
- **Automatic updates of a city.** With Auto on, a folder is followed as it changes, and a GitHub repository is checked for new commits every five minutes.
- **31 languages.** Functions, types and imports are read with tree-sitter grammars from TypeScript, JavaScript, Python, Rust, Go, Java, C, C++, C#, Ruby, PHP, Swift, Kotlin, Bash, Zig, Lua, Haskell, Dart, Elixir, Scala, R, Julia, Perl, Erlang, Nix, GLSL, CUDA, OCaml, Groovy, Emacs Lisp and CSS. Other files, such as HTML, JSON, YAML, Markdown and Dockerfiles, stand in the city with their size and language.

## For terminals and agents

- **Command line.** `agentcity-cli` analyses a project and writes the full snapshot as JSON, prints its network of entry points, hubs and communities, or ingests coding-agent hook payloads via `agentcity-cli hook` (posting to the local loopback listener with automatic drop-folder fallback).
- **MCP server.** `agentcity-mcp` gives an LLM agent the same snapshot over MCP, with tools to find callers, callees, paths between files, and `report_activity` to self-report live agent trail events to `~/.agentcity/trails/`.

## Built to stay on your machine

- **Runs locally.** Analysis happens on your computer. No account is needed for local folders or public repositories.
- **No data is collected.** No analytics and no tracking. GitHub is asked for the repositories you open and for updates, and a cloud model you choose for Cody gets your messages and the code it reads, and the files you ask it to translate or read aloud. Settings → About says the same.
- **Errors stay with you.** Crashes and failed requests are recorded on your computer and never sent. Settings → Diagnostics lists them and copies them for a bug report, and shows where the full log is. If macOS stops the window because memory ran out, it loads again by itself.
- **Open source.** Free to use, change and share under the MIT License.
- **Updates you decide on.** The app looks for a newer version on GitHub and offers it in the sidebar. It downloads and installs only when you say so, and never restarts over a file you have not saved. Settings → About checks by hand and switches the search off.
- **macOS, Windows and Linux.** A desktop app with verified updates. On Linux it is an AppImage that updates itself, or a .deb.
