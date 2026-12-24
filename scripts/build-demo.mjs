// Builds the demo website, agentcity.magnova.ai/demo: the static export of the app in demo-out/demo.
import { execSync } from "node:child_process"
import { cpSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"

const base = "/demo"
const out = `demo-out${base}`
execSync("next build", { stdio: "inherit", env: { ...process.env, NEXT_PUBLIC_BASE_PATH: base } })
rmSync("demo-out", { recursive: true, force: true })
cpSync("out", out, { recursive: true, filter: (file) => !/^out\/dev-/.test(file) })
cpSync("demo", out, { recursive: true })
for (const page of readdirSync(out).filter((name) => name.endsWith(".html"))) {
  // The page asks for the fonts it uses by itself. The app names all it can use, which takes a phone 200 KB.
  const html = readFileSync(`${out}/${page}`, "utf8")
    .replace(/<link rel="preload"(?=[^>]*as="font")(?![^>]*instrument)[^>]*>/g, "")
    .replace(/:HL\[\\"(?![^\]]*instrument)[^\]]*\\"font\\"[^\]]*\]\\n/g, "")
  const viewport = html.match(/<meta name="viewport"[^>]*>/)?.[0]
  if (!viewport) throw new Error(`${page} has no viewport`)
  // Before every other script, as the app looks for its backend when it starts. After the viewport, or a phone reports a wide screen.
  writeFileSync(`${out}/${page}`, html.replace(viewport, `${viewport}<script src="${base}/demo.js"></script><link rel="stylesheet" href="${base}/demo.css">`))
}
