import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { describe, expect, it } from "vitest"

/** Writes the files, runs the step of the build on them and returns what is there afterwards. */
function afterBuildStep(files: string[]) {
  const out = mkdtempSync(join(tmpdir(), "export-"))
  for (const file of files) {
    mkdirSync(dirname(join(out, file)), { recursive: true })
    writeFileSync(join(out, file), file)
  }
  execFileSync("node", ["scripts/fix-windows-export.mjs", out])
  const left = readdirSync(out, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
  return Object.fromEntries(left.map((entry) => [
    join(entry.parentPath, entry.name).slice(out.length + 1).replaceAll("\\", "/"),
    readFileSync(join(entry.parentPath, entry.name), "utf8"),
  ]))
}

describe("the files Next exports for each page", () => {
  it("get the names the app asks for when Next has nested them, as it does on Windows", () => {
    expect(afterBuildStep(["project.html", "project/__next._tree.txt", "project/__next.project/__PAGE__.txt", "a/__next.a/b/__PAGE__.txt"])).toEqual({
      "project.html": "project.html",
      "project/__next._tree.txt": "project/__next._tree.txt",
      "project/__next.project.__PAGE__.txt": "project/__next.project/__PAGE__.txt",
      "a/__next.a.b.__PAGE__.txt": "a/__next.a/b/__PAGE__.txt",
    })
  })

  it("stay as they are on a Mac and on Linux", () => {
    const files = ["index.html", "__next._tree.txt", "__next.__PAGE__.txt", "project.txt", "project/__next._tree.txt", "project/__next.project.__PAGE__.txt"]
    expect(afterBuildStep(files)).toEqual(Object.fromEntries(files.map((file) => [file, file])))
  })

  it("are corrected in the build that makes the installers", () => {
    const read = (file: string) => JSON.parse(readFileSync(file, "utf8"))
    expect(read("src-tauri/tauri.conf.json").build.beforeBuildCommand).toBe("pnpm build")
    expect(read("package.json").scripts.build).toBe("next build && node scripts/fix-windows-export.mjs")
  })
})
