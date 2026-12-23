import { describe, expect, it } from "vitest"
import type { GitChange } from "./tauri"
import { changePaths, changeRows, pathInProject, splitPath } from "./git-changes"

const change = (path: string, staged = false, oldPath: string | null = null): GitChange => ({
  path,
  oldPath,
  status: oldPath ? "R" : "M",
  staged,
  additions: 1,
  deletions: 0,
})

describe("changeRows", () => {
  it("lists staged files first, each group under its own heading", () => {
    const rows = changeRows([change("a.ts"), change("b.ts", true), change("c.ts")])
    expect(rows.map((row) => (row.kind === "group" ? `${row.staged}:${row.count}` : row.change.path))).toEqual([
      "true:1",
      "b.ts",
      "false:2",
      "a.ts",
      "c.ts",
    ])
  })

  it("leaves out a heading with no files", () => {
    expect(changeRows([change("a.ts")])).toHaveLength(2)
    expect(changeRows([])).toEqual([])
  })
})

describe("paths", () => {
  it("splits a path into its name and folder", () => {
    expect(splitPath("src/lib/a.ts")).toEqual({ name: "a.ts", folder: "src/lib" })
    expect(splitPath("README.md")).toEqual({ name: "README.md", folder: "" })
  })

  it("gives both names of a renamed file, so its patch is not a new file", () => {
    expect(changePaths(change("new.ts", true, "old.ts"))).toEqual(["old.ts", "new.ts"])
    expect(changePaths(change("a.ts"))).toEqual(["a.ts"])
  })

  it("places a nested repository's file inside the project", () => {
    expect(pathInProject("", "src/a.ts")).toBe("src/a.ts")
    expect(pathInProject("packages/api", "src/a.ts")).toBe("packages/api/src/a.ts")
  })
})
