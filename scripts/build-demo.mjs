// Turns the static export of the app into the demo website: demo-out/.
import { cpSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"

const out = "demo-out"
rmSync(out, { recursive: true, force: true })
cpSync("out", out, { recursive: true, filter: (file) => !/^out\/dev-/.test(file) })
cpSync("demo", `${out}/demo`, { recursive: true })
for (const page of readdirSync(out).filter((name) => name.endsWith(".html"))) {
  const html = readFileSync(`${out}/${page}`, "utf8")
  if (!html.includes("<head>")) throw new Error(`${page} has no <head>`)
  // Before every other script: the app looks for its backend as it starts.
  writeFileSync(`${out}/${page}`, html.replace("<head>", '<head><script src="/demo/demo.js"></script><link rel="stylesheet" href="/demo/demo.css">'))
}
