// Lets the app run as a web page: answers its requests from a recording, instead of the Rust backend.
// The city, the Git history and the changes are Excalidraw's own. The order of the agents' steps is made up.
(() => {
  const RAW = "https://raw.githubusercontent.com/excalidraw/excalidraw/c2afe49b0c37eef1983e65fc6a4a15d873a1fd0c/"
  const load = (name) => fetch(name).then((r) => r.json())
  const data = load("/demo/city.json")
  let network
  // The homepage shows only the turning city, and its agents start again when they are done.
  const preview = new URLSearchParams(location.search).has("preview")
  if (preview) document.documentElement.classList.add("preview")
  const P = "packages/excalidraw/"
  // [seconds from the start, agent, kind, file]
  const STEPS = [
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
  ]
  const TOOL = { read: "Read", edit: "Edit", create: "Write" }
  const TITLE = { claude: "Draw the lasso as one smooth outline", codex: "Test the new lasso" }
  // The first steps are already done when the city opens.
  let start = Infinity
  const past = () => STEPS.map((step, seq) => ({ step, seq })).filter(({ step }) => start + step[0] * 1000 <= Date.now())
  const session = (agent) => {
    const mine = past().filter(({ step }) => step[1] === agent)
    const events = mine.map(({ step: [at, , kind, filePath], seq }) => ({
      seq, tsMs: start + at * 1000, at: new Date(start + at * 1000).toISOString(), kind, filePath, toolName: TOOL[kind],
    }))
    const last = events.at(-1)
    const files = [...new Set(events.map((e) => e.filePath))].reverse().map((path) => {
      const touches = events.filter((e) => e.filePath === path)
      const edits = touches.filter((e) => e.kind !== "read").length
      return { path, edited: edits > 0, edits, at: touches.at(-1).at }
    })
    const done = STEPS.filter((s) => s[1] === agent).length === events.length && Date.now() - (last?.tsMs ?? 0) > 6000
    return {
      agent, id: agent + "-demo", active: !done, idleSeconds: last ? Math.round((Date.now() - last.tsMs) / 1000) : 0,
      currentFile: last?.filePath ?? null, files, events, title: TITLE[agent],
      turn: done ? { state: "done", sinceMs: last.tsMs, tool: null } : null,
    }
  }
  const edited = () => [...new Set(past().filter(({ step }) => step[2] !== "read").map(({ step }) => step[3]))]
  const sourceOf = async (path) => {
    const r = await fetch(RAW + path.split("/").map(encodeURIComponent).join("/"))
    if (!r.ok) throw new Error("This file could not be loaded")
    return r
  }
  const project = async (id) => { const p = (await data).project; return !id || id === p.id ? p : null }
  const rpc = {
    "projects.list": async () => [await project()],
    "projects.get": ({ id }) => project(id),
    "projects.getThumbnailData": async () => (await data).thumb,
    "projects.checkStatus": async () => ({ ...(await data).status, stale: false }),
    "projects.newerCommit": () => null,
    "files.capabilities": () => ({ editable: true, reason: null }),
    "files.findProjectIcon": async () => (await data).icon,
    "files.search": async ({ query, mode, maxFiles = 50 }) => {
      const q = query.toLowerCase()
      const files = mode === "content" ? [] : (await data).snapshot.files.filter((f) => f.path.toLowerCase().includes(q)).slice(0, maxFiles)
      return { folders: [], files: files.map((f) => ({ path: f.path, name: f.path.split("/").pop(), score: 1 })), content: [], scannedFiles: 1137, truncated: false, elapsedMs: 1 }
    },
    "analysis.getSourceFile": ({ filePath }) => sourceOf(filePath).then((r) => r.text()),
    "agents.activity": async () => { begin(); const uncommitted = edited(); return { sessions: [session("claude"), session("codex")], uncommitted, profiles: (await data).profiles } },
    "agents.sessions.history": () => [session("claude"), session("codex")],
    "agents.profiles.list": async () => (await data).profiles,
    "agents.discover": () => [],
    "git.repos": () => [""],
    "git.overview": async () => { const o = (await data).overview; const e = new Set(edited()); const changes = o.changes.filter((c) => e.has(c.path)); return { ...o, changes, totalChanges: changes.length } },
    "git.log": async ({ skip }) => { const l = (await data).log; return skip ? { ...l, commits: [] } : l },
    "git.commitDetail": async ({ sha }) => (await data).details[sha],
    "git.patch": async ({ source, paths }) => {
      const { patches } = await data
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
    get_project_snapshot: async () => (await data).snapshot,
    get_project_network: () => (network ??= load("/demo/network.json")),
    regroup_project: async ({ mode, folder }) => { if (folder) throw new Error("This needs the desktop app"); return (await data).groups[mode] },
    "plugin:event|listen": ({ event, handler }) => { (listeners[event] ??= []).push(handler); return handler },
    "plugin:event|unlisten": () => null,
    "plugin:updater|check": () => null,
    "plugin:app|version": () => "0.2.2",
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
  function begin() {
    if (start !== Infinity) return
    start = Date.now() - 11000
    if (preview) setTimeout(() => { start = Infinity; begin() }, 45000)
    for (const [at] of STEPS) {
      const wait = start + at * 1000 - Date.now()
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
    note.innerHTML = '<span class="long">Demo: Excalidraw with a sample agent session</span><button type="button"></button> <a href="https://agentcity.magnova.ai/#download">Get the app for your own code</a>'
    note.querySelector("button").onclick = () => { if (!closePanel()) document.querySelector('header [aria-label="Agents"]')?.click() }
    document.body.append(note)
  })
})()
