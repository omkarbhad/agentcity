// Windows CI smoke test for saved cities (vercel/next.js#85374).
// Safety guard: MUST run before anything else (no flag can disable it).
if (
  process.platform !== "win32" ||
  process.env.GITHUB_ACTIONS !== "true" ||
  process.env.RUNNER_ENVIRONMENT !== "github-hosted"
) {
  console.error(
    "Refusing to run: smoke-windows.mjs uninstalls Agentcity and deletes its app data, so it runs only on a github-hosted Windows Actions runner (win32, GITHUB_ACTIONS=true, RUNNER_ENVIRONMENT=github-hosted).",
  )
  process.exit(1)
}

import { spawn, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

function parseArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i]?.replace(/^--/, "")
    if (!key || argv[i + 1] === undefined) throw new Error(`Bad argument: ${argv[i]}`)
    out[key] = argv[i + 1]
  }
  if (!out.installer || !["open", "fail"].includes(out.expect) || !out.label || !out["out-dir"]) {
    throw new Error("Usage: node scripts/smoke-windows.mjs --installer <exe> --expect <open|fail> --label <name> --out-dir <dir>")
  }
  return out
}

const args = parseArgs(process.argv.slice(2))
const outDir = args["out-dir"]
mkdirSync(outDir, { recursive: true })
const logLines = []
const log = (msg) => { const line = `[${new Date().toISOString()}] ${msg}`; logLines.push(line); console.log(line) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const appData = process.env.APPDATA
const localAppData = process.env.LOCALAPPDATA
if (!appData || !localAppData) throw new Error("APPDATA and LOCALAPPDATA must be set.")

const dbDir = join(appData, "codecity")
const dbPath = join(dbDir, "codecity.db")
const webviewDir = join(localAppData, "com.codecity.desktop")
const FATAL_CITY_TEXTS = ["Scene failed to render", "This city can't be opened"]
const RM_OPTS = { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }

const ps = (cmd) => spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", cmd], { encoding: "utf8", windowsHide: true })
const killApp = () => { for (const n of ["codecity", "Agentcity", "msedgewebview2"]) ps(`Get-Process -Name '${n}' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue`) }

function uninstallExisting() {
  for (const dir of [join(localAppData, "Agentcity"), join(localAppData, "Programs", "Agentcity")]) {
    const uninstaller = join(dir, "uninstall.exe")
    if (existsSync(uninstaller)) {
      log(`Uninstalling previous copy via ${uninstaller}`)
      log(`Uninstaller exit: ${spawnSync(uninstaller, ["/S"], { stdio: "ignore", windowsHide: true }).status}`)
    }
  }
}

function findInstalledExe() {
  const candidates = [
    join(localAppData, "Agentcity", "codecity.exe"),
    join(localAppData, "Agentcity", "Agentcity.exe"),
    join(localAppData, "Programs", "Agentcity", "codecity.exe"),
    join(localAppData, "Programs", "Agentcity", "Agentcity.exe"),
  ]
  for (const p of candidates) if (existsSync(p)) return p
  const installLoc = ps(`Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like '*Agentcity*' } | Select-Object -First 1 -ExpandProperty InstallLocation`).stdout?.trim()
  if (installLoc && existsSync(installLoc)) {
    const hit = readdirSync(installLoc).find((f) => /^(codecity|agentcity)\.exe$/i.test(f))
    if (hit) return join(installLoc, hit)
  }
  throw new Error(`Could not locate installed exe. Checked: ${candidates.join(", ")}; registry: ${installLoc || "(none)"}`)
}

function dbTablesReady() {
  if (!existsSync(dbPath)) return false
  const py = "import sqlite3,sys;c=sqlite3.connect(sys.argv[1]);n=c.execute(\"SELECT count(*) FROM sqlite_master WHERE type='table' AND name IN ('projects','snapshots')\").fetchone()[0];c.close();sys.exit(0 if n==2 else 1)"
  return spawnSync("python", ["-c", py, dbPath], { encoding: "utf8" }).status === 0
}

function seedCity() {
  const network = { communities: [], entryPoints: [], hubs: [], nodes: [], edges: [], fileEdges: [] }
  const snapshot = {
    schemaVersion: 1,
    files: [{ path: "src/index.ts", lines: 24, sizeBytes: 512, extension: ".ts", language: "TypeScript", functions: [], types: [], classes: [], imports: [], importedBy: [], externalImports: [], decorators: [], complexity: 1, frontendFrameworks: [], isReactComponent: false, fileType: "other", position: { x: 0, z: 0 }, width: 1.5, district: "src", subFolder: "src", inDegree: 0, outDegree: 0, community: -1 }],
    districts: [{ name: "src", color: "#0ea5e9", files: ["src/index.ts"], bounds: { x: -2, z: -2, width: 4, depth: 4 } }],
    stats: { totalFiles: 1, totalFunctions: 0, totalClasses: 0, totalLines: 24, totalTypes: 0, totalImports: 0, externalImports: 0, totalComplexity: 1, averageComplexity: 1, maxComplexity: 1, languages: [{ language: "TypeScript", files: 1, lines: 24, symbols: 0 }] },
    sourceTree: [{ path: "src/index.ts", isFile: true, parsed: true }],
    warnings: null,
    network,
  }
  const payloadPath = join(outDir, `${args.label}-seed.json`)
  writeFileSync(payloadPath, JSON.stringify({ dbPath, snapshot, network }))
  const py = [
    "import gzip, json, sqlite3, sys",
    "d = json.load(open(sys.argv[1], 'r', encoding='utf-8'))",
    "c = sqlite3.connect(d['dbPath'])",
    "c.execute(\"DELETE FROM snapshots WHERE project_id='smoke-city'\")",
    "c.execute(\"DELETE FROM projects WHERE id='smoke-city'\")",
    "c.execute(\"INSERT INTO projects (id,name,repo_url,visibility,status,file_count,line_count,progress,progress_stage,progress_message,files_discovered,files_parsed,user_id) VALUES ('smoke-city','smoke-repo','https://example.invalid/smoke-repo','PRIVATE','COMPLETED',1,24,100.0,'complete','Analysis complete',1,1,'local')\")",
    "c.execute(\"INSERT INTO snapshots (id,project_id,name,data_compressed,network_compressed) VALUES ('smoke-snap','smoke-city','default',?,?)\", (gzip.compress(json.dumps(d['snapshot']).encode()), gzip.compress(json.dumps(d['network']).encode())))",
    "c.commit(); c.close()",
  ].join("\n")
  const res = spawnSync("python", ["-c", py, payloadPath], { encoding: "utf8" })
  if (res.status !== 0) throw new Error(`Python DB seed failed (${res.status}): ${res.stderr || res.stdout}`)
  rmSync(payloadPath, { force: true, maxRetries: 5, retryDelay: 500 })
  log(`Seeded smoke-city into ${dbPath}`)
}

async function waitForCdpTarget(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`)
      if (res.ok) {
        const target = (await res.json()).find((t) => t.type === "page" && t.webSocketDebuggerUrl && /localhost/.test(t.url || ""))
        if (target) return target
      }
    } catch {}
    await sleep(500)
  }
  throw new Error(`Timed out waiting for WebView2 CDP page target on port ${port}`)
}

function createCdpClient(wsUrl) {
  const ws = new WebSocket(wsUrl)
  let seq = 0
  const pending = new Map()
  const listeners = new Map()
  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(String(ev.data))
    if (msg.id && pending.has(msg.id)) {
      const { resolve: res, reject: rej } = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) rej(new Error(JSON.stringify(msg.error))); else res(msg.result)
    } else if (msg.method && listeners.has(msg.method)) {
      for (const fn of listeners.get(msg.method)) fn(msg.params)
    }
  })
  return {
    open: new Promise((res, rej) => { ws.addEventListener("open", res, { once: true }); ws.addEventListener("error", rej, { once: true }) }),
    on: (m, fn) => { if (!listeners.has(m)) listeners.set(m, []); listeners.get(m).push(fn) },
    send: (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { resolve: res, reject: rej }); ws.send(JSON.stringify({ id, method, params })) }),
    close: () => ws.close(),
  }
}

async function evalJs(cdp, expression) {
  const res = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })
  if (res.exceptionDetails) throw new Error(`Evaluate error: ${res.exceptionDetails.text} ${res.exceptionDetails.exception?.description || ""}`)
  return res.result?.value
}

async function saveScreenshot(cdp, name) {
  try {
    const { data } = await cdp.send("Page.captureScreenshot", { format: "png" })
    const p = join(outDir, `${args.label}-${name}.png`)
    writeFileSync(p, Buffer.from(data, "base64"))
    log(`Saved screenshot: ${p}`)
  } catch (err) { log(`Screenshot failed (${name}): ${err.message}`) }
}

const flushLog = () => writeFileSync(join(outDir, `${args.label}.log`), logLines.join("\n") + "\n")

async function main() {
  const installerPath = resolve(args.installer)
  const buf = readFileSync(installerPath)
  log(`Label=${args.label} Expect=${args.expect} Installer=${installerPath} Size=${buf.length} SHA256=${createHash("sha256").update(buf).digest("hex").toUpperCase()}`)

  killApp(); await sleep(1000)
  uninstallExisting(); await sleep(1000)
  rmSync(dbDir, RM_OPTS)
  rmSync(webviewDir, RM_OPTS)

  log(`Installing silently: ${installerPath} /S`)
  const install = ps(`$p = Start-Process -FilePath '${installerPath.replaceAll("'", "''")}' -ArgumentList '/S' -Wait -PassThru; exit $p.ExitCode`)
  if (install.status !== 0) throw new Error(`Silent install failed (exit ${install.status}): ${install.stderr || install.stdout}`)

  const exe = findInstalledExe()
  log(`Installed executable: ${exe}`)
  log("First launch to initialize database schema")
  const initProc = spawn(exe, [], { stdio: "ignore", windowsHide: false })
  try {
    const deadline = Date.now() + 30000
    while (!dbTablesReady() && Date.now() < deadline) await sleep(500)
    if (!dbTablesReady()) throw new Error(`Database tables (projects, snapshots) not created at ${dbPath} within 30s`)
    await sleep(1000)
  } finally { initProc.kill(); killApp(); await sleep(1500) }

  seedCity()

  const port = 9222
  log(`Launching app with WebView2 remote debugging on port ${port}`)
  const appProc = spawn(exe, [], { env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}` }, stdio: "ignore", windowsHide: false })
  let verdict = "FAILED", failureReason = "", state = null, cdp
  const badNextExports = [], netLogs = [], reqUrls = new Map()
  try {
    const target = await waitForCdpTarget(port, 30000)
    log(`CDP target: ${target.url}`)
    cdp = createCdpClient(target.webSocketDebuggerUrl)
    await cdp.open
    await cdp.send("Page.enable"); await cdp.send("Runtime.enable"); await cdp.send("Network.enable")

    cdp.on("Network.requestWillBeSent", (p) => { if (p.requestId && p.request?.url) reqUrls.set(p.requestId, p.request.url) })
    cdp.on("Network.responseReceived", (p) => {
      const url = p.response?.url || "", status = p.response?.status ?? 0, mime = p.response?.mimeType || ""
      if (/__next\.|\/project/.test(url)) { const e = `HTTP ${status} (${mime}) ${url}`; netLogs.push(e); log(e) }
      if (/__next\./.test(url)) {
        if (status < 200 || status >= 300) badNextExports.push(`non-2xx (${status}) ${url}`)
        else if (/text\/html/i.test(mime)) badNextExports.push(`html-fallback (${status}, ${mime}) ${url}`)
        else if (p.requestId) {
          cdp.send("Network.getResponseBody", { requestId: p.requestId }).then((b) => {
            if (/^<!doctype|^<html/i.test((b?.body || "").trimStart())) {
              const r = `html-body-fallback (${status}) ${url}`; badNextExports.push(r); log(`BAD EXPORT: ${r}`)
            }
          }).catch(() => {})
        }
      }
    })
    cdp.on("Network.loadingFailed", (p) => {
      const url = reqUrls.get(p.requestId) || ""
      if (/__next\./.test(url)) { const r = `loadingFailed (${p.errorText || "unknown"}) ${url}`; badNextExports.push(r); log(`BAD EXPORT: ${r}`) }
    })
    cdp.on("Runtime.exceptionThrown", (p) => log(`PAGE ERROR: ${p.exceptionDetails?.text} ${p.exceptionDetails?.exception?.description || ""}`))
    cdp.on("Runtime.consoleAPICalled", (p) => { if (p.type === "error") log(`CONSOLE ERROR: ${(p.args || []).map((a) => a.value ?? a.description ?? "").join(" ")}`) })

    let linkRect = null
    const linkDeadline = Date.now() + 30000
    while (Date.now() < linkDeadline) {
      try {
        linkRect = await evalJs(cdp, `(() => { const a = document.querySelector('a[aria-label="Open smoke-repo"]') || document.querySelector('a[href="/project?id=smoke-city"]'); if (!a) return null; a.scrollIntoView({ block: 'center' }); const r = a.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, href: location.href }; })()`)
        if (linkRect && linkRect.w > 0 && linkRect.h > 0) break
      } catch (err) { log(`Transient CDP error waiting for card: ${err.message}`) }
      await sleep(500)
    }
    if (!linkRect) { await saveScreenshot(cdp, "missing-card"); throw new Error("Saved city link a[href='/project?id=smoke-city'] did not appear") }

    log(`Start URL: ${linkRect.href}; clicking card at (${Math.round(linkRect.x)}, ${Math.round(linkRect.y)})`)
    await saveScreenshot(cdp, "start")
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: linkRect.x, y: linkRect.y, button: "left", clickCount: 1 })
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: linkRect.x, y: linkRect.y, button: "left", clickCount: 1 })

    const openDeadline = Date.now() + 15000
    while (Date.now() < openDeadline) {
      try {
        state = await evalJs(cdp, `(() => { const text = document.body?.innerText || ''; return { href: location.href, pathname: location.pathname, search: location.search, hasViewSwitcher: Boolean(document.querySelector('[aria-label="View"]')), fatalText: ${JSON.stringify(FATAL_CITY_TEXTS)}.find((t) => text.includes(t)) || null, textSample: text.slice(0, 240).replace(/\\s+/g, ' ') }; })()`)
        if (state.fatalText) { verdict = "FAILED"; failureReason = `fatal city banner: ${state.fatalText}`; break }
        if (state.pathname === "/project" && state.search.includes("id=smoke-city") && state.hasViewSwitcher) { verdict = "OPENED"; break }
      } catch (err) { log(`Transient CDP error waiting for city page: ${err.message}`) }
      await sleep(500)
    }
    await sleep(1000)
    if (verdict === "OPENED") {
      try {
        const lateFatal = await evalJs(cdp, `${JSON.stringify(FATAL_CITY_TEXTS)}.find((t) => (document.body?.innerText || '').includes(t)) || null`)
        if (lateFatal) { verdict = "FAILED"; failureReason = `fatal city banner after settle: ${lateFatal}` }
      } catch (err) { log(`Transient CDP error during settle check: ${err.message}`) }
    }
    await saveScreenshot(cdp, "after-click")
    log(`Final state: ${JSON.stringify(state)}`)
    log(`Relevant network responses: ${netLogs.length}; bad __next. exports: ${JSON.stringify(badNextExports)}`)
  } finally { cdp?.close(); appProc.kill(); killApp() }

  log(`VERDICT=${verdict} EXPECTED=${args.expect} REASON=${failureReason || "(none)"}`)
  if (badNextExports.length === 0 && (failureReason.includes("Scene failed to render") || state?.fatalText === "Scene failed to render")) {
    log("inconclusive: no graphics on the runner")
    flushLog()
    console.error("inconclusive: no graphics on the runner")
    process.exit(1)
  }
  flushLog()
  if (args.expect === "open" && verdict !== "OPENED") { console.error(`Smoke mismatch: expected open, got ${verdict} (${failureReason || "did not open"})`); process.exit(1) }
  if (args.expect === "fail" && (verdict !== "FAILED" || badNextExports.length === 0)) { console.error(`Smoke mismatch: expected fail due to bad __next. export, got verdict=${verdict}, badNextExports=${JSON.stringify(badNextExports)}`); process.exit(1) }
}

main().catch((err) => { log(`ERROR: ${err.stack || err.message}`); flushLog(); process.exit(1) })
