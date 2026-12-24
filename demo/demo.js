// Lets the app run as a web page: answers its requests from a recording, instead of the Rust backend.
// The cities, the Git history and the changes are the projects' own. The order of the agents' steps is made up.
(() => {
  const load = (name) => fetch(`/demo/${name}.json`).then((r) => r.json())
  // The homepage shows only the turning city, and its agents start again when they are done.
  const preview = new URLSearchParams(location.search).has("preview")
  if (preview) document.documentElement.classList.add("preview")
  const P = "packages/excalidraw/"
  const F = "src/flask/"
  const T = "tokio/src/"
  // Steps are [seconds from the start, agent, kind, file]
  const DEMOS = [{
    id: "demo", url: "/excalidraw", city: "city", network: "network",
    raw: "excalidraw/excalidraw/c2afe49b0c37eef1983e65fc6a4a15d873a1fd0c/",
    title: { claude: "Draw the lasso as one smooth outline", codex: "Test the new lasso" },
    steps: [
      [0, "claude", "read", P + "lasso/index.ts"],
      [3, "codex", "read", P + "tests/lasso.test.tsx"],
      [6, "claude", "read", P + "animatedTrail.ts"],
      [10, "claude", "create", P + "lasso/LassoPath.ts"],
      [13, "codex", "read", P + "tests/remoteSelection.test.tsx"],
      [17, "claude", "edit", P + "lasso/index.ts"],
      [21, "codex", "read", "packages/laser-pointer/src/state.ts"],
      [25, "claude", "edit", P + "animatedTrail.ts"],
      [29, "codex", "edit", "packages/laser-pointer/src/state.ts"],
      [33, "claude", "edit", P + "components/App.tsx"],
      [37, "codex", "edit", P + "tests/lasso.test.tsx"],
      [42, "codex", "edit", P + "tests/remoteSelection.test.tsx"],
    ],
  }, {
    id: "flask", url: "/flask", city: "flask-city", network: "flask-network",
    raw: "pallets/flask/89992954ec71b594b1b911f98977cdc8ad46a057/",
    title: { claude: "Add a decorator for QUERY requests", codex: "Test the new decorator" },
    steps: [
      [0, "claude", "read", F + "app.py"],
      [3, "codex", "read", "tests/test_basic.py"],
      [6, "claude", "read", F + "sansio/scaffold.py"],
      [10, "claude", "edit", F + "sansio/scaffold.py"],
      [14, "codex", "read", F + "views.py"],
      [18, "claude", "read", F + "sansio/app.py"],
      [22, "codex", "read", F + "sansio/scaffold.py"],
      [27, "codex", "edit", "tests/test_basic.py"],
      [33, "claude", "edit", "CHANGES.rst"],
    ],
  }, {
    id: "tokio", url: "/tokio", city: "tokio-city", network: "tokio-network",
    raw: "tokio-rs/tokio/78acf807505db99cf405a6df0f65163f9fbbb5a2/",
    title: { claude: "Keep a split stream usable after a panic", codex: "Test the split after a panic" },
    steps: [
      [0, "claude", "read", T + "io/split.rs"],
      [3, "codex", "read", "tokio/tests/io_split.rs"],
      [6, "claude", "read", T + "loom/std/mutex.rs"],
      [10, "claude", "edit", T + "loom/std/mutex.rs"],
      [14, "codex", "read", T + "io/util/split.rs"],
      [18, "claude", "edit", T + "loom/std/parking_lot.rs"],
      [22, "claude", "edit", T + "loom/mocked.rs"],
      [27, "codex", "read", T + "io/split.rs"],
      [31, "claude", "edit", T + "io/split.rs"],
      [37, "codex", "edit", "tokio/tests/io_split.rs"],
    ],
  }]
  // A request names its project by id or by path. Others are about the one on the page.
  const demoOf = ({ id, projectId, repoUrl } = {}) => {
    const named = id ?? projectId ?? repoUrl ?? new URLSearchParams(location.search).get("id")
    return DEMOS.find((d) => named === d.id || named === d.url) ?? DEMOS[0]
  }
  const dataOf = (params) => { const d = demoOf(params); return (d.data ??= load(d.city)) }
  dataOf()
  const TOOL = { read: "Read", edit: "Edit", create: "Write" }
  // Each city has its own start. The first steps are already done when it opens.
  const past = ({ steps, start = Infinity }) => steps.map((step, seq) => ({ step, seq })).filter(({ step }) => start + step[0] * 1000 <= Date.now())
  const session = (demo, agent) => {
    const { start, steps, title } = demo
    const mine = past(demo).filter(({ step }) => step[1] === agent)
    const events = mine.map(({ step: [at, , kind, filePath], seq }) => ({
      seq, tsMs: start + at * 1000, at: new Date(start + at * 1000).toISOString(), kind, filePath, toolName: TOOL[kind],
    }))
    const last = events.at(-1)
    const files = [...new Set(events.map((e) => e.filePath))].reverse().map((path) => {
      const touches = events.filter((e) => e.filePath === path)
      const edits = touches.filter((e) => e.kind !== "read").length
      return { path, edited: edits > 0, edits, at: touches.at(-1).at }
    })
    const done = steps.filter((s) => s[1] === agent).length === events.length && Date.now() - (last?.tsMs ?? 0) > 6000
    return {
      agent, id: `${agent}-${demo.id}`, active: !done, idleSeconds: last ? Math.round((Date.now() - last.tsMs) / 1000) : 0,
      currentFile: last?.filePath ?? null, files, events, title: title[agent],
      turn: done ? { state: "done", sinceMs: last.tsMs, tool: null } : null,
    }
  }
  const sessions = (params) => ["claude", "codex"].map((agent) => session(demoOf(params), agent))
  const edited = (demo) => [...new Set(past(demo).filter(({ step }) => step[2] !== "read").map(({ step }) => step[3]))]
  const sourceOf = async ({ filePath, ...params }) => {
    const r = await fetch("https://raw.githubusercontent.com/" + demoOf(params).raw + filePath.split("/").map(encodeURIComponent).join("/"))
    if (!r.ok) throw new Error("This file could not be loaded")
    return r
  }
  const rpc = {
    "projects.list": () => load("projects"),
    "projects.get": async (params) => (await dataOf(params)).project,
    "projects.getThumbnailData": async (params) => (await dataOf(params)).thumb,
    "projects.checkStatus": async (params) => ({ ...(await dataOf(params)).status, stale: false }),
    "projects.newerCommit": () => null,
    "files.capabilities": () => ({ editable: true, reason: null }),
    "files.findProjectIcon": async (params) => (await dataOf(params)).icon,
    "files.search": async ({ query, mode, maxFiles = 50, ...params }) => {
      const all = (await dataOf(params)).snapshot.files
      const q = query.toLowerCase()
      const files = mode === "content" ? [] : all.filter((f) => f.path.toLowerCase().includes(q)).slice(0, maxFiles)
      return { folders: [], files: files.map((f) => ({ path: f.path, name: f.path.split("/").pop(), score: 1 })), content: [], scannedFiles: all.length, truncated: false, elapsedMs: 1 }
    },
    "analysis.getSourceFile": (params) => sourceOf(params).then((r) => r.text()),
    "agents.activity": async (params) => { const demo = demoOf(params); begin(demo); return { sessions: sessions(params), uncommitted: edited(demo), profiles: (await dataOf(params)).profiles } },
    "agents.sessions.history": sessions,
    "agents.profiles.list": async () => (await dataOf()).profiles,
    "agents.discover": () => [],
    "git.repos": () => [""],
    "git.overview": async (params) => { const o = (await dataOf(params)).overview; const e = new Set(edited(demoOf(params))); const changes = o.changes.filter((c) => e.has(c.path)); return { ...o, changes, totalChanges: changes.length } },
    "git.log": async ({ skip, ...params }) => { const l = (await dataOf(params)).log; return skip ? { ...l, commits: [] } : l },
    "git.commitDetail": async ({ sha, ...params }) => (await dataOf(params)).details[sha],
    "git.patch": async ({ source, paths, ...params }) => {
      const { patches } = await dataOf(params)
      if (source.kind !== "commit") return patches[`${source.kind}:${paths.at(-1) ?? ""}`]
      const patch = patches[source.sha + ":"]
      if (!paths.length) return patch
      const files = patch.text.split(/^(?=diff --git )/m)
      const text = files.filter((file) => paths.some((path) => file.split("\n", 1)[0].endsWith(" b/" + path))).join("")
      return { text, truncated: patch.truncated && !text }
    },
    "openui.status": () => ({ configured: false, provider: "none", baseUrl: "", model: "", router: null, hasRouterKey: false, routers: [], hasGatewayKey: false, hasDirectKey: false, keySource: "none", defaultModel: "", models: [] }),
    "openui.threads.list": () => [],
    "openui.threads.messages": () => [],
    "errors.report": () => null,
    "files.takeOpened": () => [],
    "github.status": () => ({ connected: false, login: null }),
  }
  const command = {
    rpc: async ({ request }) => {
      const answer = rpc[request.method]
      const base = { jsonrpc: "2.0", id: request.id }
      if (!answer) { return { ...base, error: { code: -32000, message: "This needs the desktop app" } } }
      try { return { ...base, result: await answer(request.params ?? {}) } } catch (e) { return { ...base, error: { code: -32000, message: e.message } } }
    },
    get_project_snapshot: async (params) => (await dataOf(params)).snapshot,
    get_project_network: (params) => load(demoOf(params).network),
    regroup_project: async ({ mode, folder, ...params }) => { if (folder) throw new Error("This needs the desktop app"); return (await dataOf(params)).groups[mode] },
    "plugin:event|listen": ({ event, handler }) => { (listeners[event] ??= []).push(handler); return handler },
    "plugin:event|unlisten": () => null,
    "plugin:updater|check": () => null,
    "plugin:app|version": () => "0.2.3",
    "plugin:shell|open": ({ path }) => { window.open(path, "_blank", "noopener") },
  }
  const listeners = {}, callbacks = {}
  let next = 0
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: (event, id) => { listeners[event] = (listeners[event] ?? []).filter((h) => h !== id) } }
  window.__TAURI_INTERNALS__ = {
    invoke: async (name, args) => { const run = command[name]; if (!run) { throw new Error("This needs the desktop app") } return run(args ?? {}) },
    transformCallback: (f) => { callbacks[++next] = f; return next },
    unregisterCallback: (id) => { delete callbacks[id] },
    convertFileSrc: (path) => path,
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
  }
  // The agents start when the app first asks for them, with their first steps already done.
  function begin(demo) {
    if (demo.start) return
    demo.start = Date.now() - 11000
    if (preview) setTimeout(() => { demo.start = undefined; begin(demo) }, 45000)
    for (const [at] of demo.steps) {
      const wait = demo.start + at * 1000 - Date.now()
      if (wait > 0) setTimeout(() => (listeners["agents:event"] ?? []).forEach((id) => callbacks[id]?.({ event: "agents:event", id, payload: null })), wait + 20)
    }
  }
  // On a phone the city comes first, and the files open over it.
  const phone = matchMedia("(max-width: 767px)")
  if (phone.matches && !preview) {
    const saved = JSON.parse(localStorage.getItem("codecity-settings") ?? '{"version":7}')
    localStorage.setItem("codecity-settings", JSON.stringify({ ...saved, state: { ...saved.state, sidebarOpen: false, detailsOpen: false } }))
  }
  const PANEL = 'section.\\@container ~ :is(aside, div):not([role="separator"])'
  const closePanel = () => {
    const close = document.querySelector(`:is(${PANEL}) [aria-label^="Close"]`)
    close?.click()
    return Boolean(close)
  }
  const openTab = () => document.querySelector('[role="tab"][aria-selected="true"]')?.innerText
  addEventListener("click", ({ target }) => {
    if (!phone.matches || !target.closest("div:has(+ [role=separator] + section), " + PANEL)) return
    const before = openTab()
    // One tap opens a file, as phones have no double click.
    target.closest('[role="treeitem"]:not([aria-expanded])')?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))
    setTimeout(() => {
      // The city shows the step or file that was chosen in the agents' list.
      if (openTab() === before && !target.closest("aside button.min-h-8.w-full")) return
      document.querySelector('[aria-label="Hide sidebar"]')?.click()
      closePanel()
    }, 300)
  }, true) // before the app, which may open the file at once
  // A graphics chip stops while it prepares the city. The picture stays until it has drawn without a stop for 1.5 seconds.
  function whenSteady(done) {
    const begun = performance.now()
    let last = begun, since = begun
    requestAnimationFrame(function frame(now) {
      if (now - last > 150) since = now
      last = now
      if (now - since > 1500 && document.querySelector(".cc-agent-label") || now - begun > 10000) return done()
      requestAnimationFrame(frame)
    })
  }
  addEventListener("DOMContentLoaded", () => {
    // Open the agents once the city stands.
    const steps = ["Agents", "Show agents"]
    // On a phone their panel closes again, unseen, so the city has the whole screen.
    const cityOnly = phone.matches && !preview
    if (cityOnly) {
      steps.push("Agents")
      document.documentElement.classList.add("opening")
    }
    const timer = setInterval(() => {
      if (!steps.length || !location.pathname.includes("/project")) return clearInterval(timer)
      if (!document.querySelector("canvas")) return
      const button = [...document.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent.trim()) === steps[0])
      if (!button) return
      button.click()
      steps.shift()
      if (!steps.length) document.documentElement.classList.remove("opening")
      if (preview && !steps.length) whenSteady(() => parent.postMessage("city-ready", location.origin))
    }, 100)
    if (preview) return
    const note = document.createElement("div")
    note.className = "demo-note"
    note.innerHTML = '<span class="long">Demo with sample agents</span><button type="button"></button> <a href="https://agentcity.magnova.ai/#download">Get the app</a>'
    note.querySelector("button").onclick = () => { if (!closePanel()) document.querySelector('header [aria-label="Agents"]')?.click() }
    document.body.append(note)
  })
})()
