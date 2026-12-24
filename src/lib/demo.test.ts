import { readdirSync, readFileSync } from "node:fs"
import { beforeAll, expect, it, vi } from "vitest"

const read = (name: string) => readFileSync(`demo/${name}`, "utf8")

const stored: Record<string, string> = {}

beforeAll(() => {
  vi.stubGlobal("fetch", async (url: string) => ({ json: async () => JSON.parse(read(url.replace("/demo/", ""))) }))
  vi.stubGlobal("window", globalThis)
  vi.stubGlobal("location", { search: "" })
  vi.stubGlobal("addEventListener", () => {})
  vi.stubGlobal("matchMedia", () => ({ matches: true }))
  vi.stubGlobal("localStorage", { getItem: (key: string) => stored[key] ?? null, setItem: (key: string, value: string) => { stored[key] = value } })
  stored["codecity-settings"] = JSON.stringify({ version: 7, state: { appearance: "light", sidebarOpen: true } })
  new Function(read("demo.js"))()
})

it.each(["excalidraw", "flask", "tokio"])("opens the recorded city of %s with its agents and Git history", async (name) => {
  const app = await import("./tauri")
  const project = (await app.getProjects()).find((p) => p.name === name)!
  const snapshot = await app.getProjectSnapshot(project.id)
  expect(snapshot).toHaveProperty("files.length", project.file_count)
  expect(await app.regroupProject(project.id, snapshot as never, "extension")).toHaveProperty("groupedBy", "extension")

  const { sessions } = await app.getAgentActivity(project.repo_url)
  expect(sessions.map((session) => session.agent)).toEqual(["claude", "codex"])
  const paths = new Set((snapshot as { files: { path: string }[] }).files.map((file) => file.path))
  const folders = { P: "packages/excalidraw/", F: "src/flask/", T: "tokio/src/" }
  const story = read("demo.js").split(`url: "/${name}"`)[1].split("url:")[0]
  const steps = [...story.matchAll(/\[\d+, "\w+", "\w+", (?:([PFT]) \+ )?"([^"]+)"\]/g)]
  expect(steps.length).toBeGreaterThan(8)
  for (const [, folder, file] of steps) expect(paths).toContain((folder ? folders[folder as "P"] : "") + file)

  const repo = { repoUrl: project.repo_url, dir: "" }
  const { commits } = await app.gitLog(repo, null, 0, 30)
  for (const { sha } of commits) {
    const { files } = await app.gitCommitDetail(repo, sha)
    expect((await app.gitPatch(repo, { kind: "commit", sha }, [])).text).toContain("diff --git")
    expect((await app.gitPatch(repo, { kind: "commit", sha }, [files[0].path])).text.match(/^diff --git /gm)).toHaveLength(1)
  }
  const { changes } = await app.gitOverview(repo)
  expect(changes.length).toBeGreaterThan(0)
  for (const { path } of changes) expect((await app.gitPatch(repo, { kind: "unstaged" }, [path])).text).toContain(path)
})

it("changes nothing and says why", async () => {
  const app = await import("./tauri")
  await expect(app.gitCommit({ repoUrl: "/excalidraw", dir: "" }, "x")).rejects.toThrow("desktop app")
})

it("holds no private path and no email address", () => {
  for (const name of readdirSync("demo").filter((file) => file.endsWith(".json"))) {
    expect(read(name)).not.toMatch(/\/(Users|private|home)\/\w+\/|[\w.]+@[\w-]+\.(com|hu|org|net|dev|io)\b/)
  }
})

it("is linked from the homepage and the README, and leads back to the download", async () => {
  const { SITE } = await import("../../homepage/src/lib/site")
  expect(readFileSync("README.md", "utf8")).toContain(`href="${SITE.demo}"`)
  expect(readFileSync("homepage/src/components/sections/Hero.astro", "utf8")).toContain("<Get />")
  expect(readFileSync("homepage/src/components/ui/Get.astro", "utf8")).toContain("href={SITE.demo}")
  expect(read("demo.js")).toContain(`${SITE.url}/#download`)
})

it("opens on a phone with the city in front, and keeps the visitor's other choices", () => {
  expect(JSON.parse(stored["codecity-settings"])).toEqual({ version: 7, state: { appearance: "light", sidebarOpen: false, detailsOpen: false } })
})

it("names one version everywhere", async () => {
  const { SITE } = await import("../../homepage/src/lib/site")
  const { version } = JSON.parse(readFileSync("package.json", "utf8"))
  expect(SITE.version).toBe(version)
  expect(JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8")).version).toBe(version)
  expect(readFileSync("Cargo.toml", "utf8")).toContain(`version = "${version}"`)
  expect(readFileSync("README.md", "utf8")).toContain(`v${version}`)
})

it("offers the same Terminal command for the Mac on the homepage and in the README", async () => {
  const { MAC_INSTALL } = await import("../../homepage/src/lib/site")
  expect(readFileSync("README.md", "utf8")).toContain(MAC_INSTALL)
})
