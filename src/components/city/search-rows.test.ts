import { describe, expect, it } from "vitest"
import type { ContentSearchHit } from "@/lib/tauri"
import { groupByFile, markMatch } from "./search-rows"

const hit = (path: string, line: number): ContentSearchHit => ({
  path,
  name: path.split("/").pop()!,
  dir: path.split("/").slice(0, -1).join("/"),
  line,
  column: 1,
  before: "",
  matched: "x",
  after: "",
})

describe("groupByFile", () => {
  it("puts the lines of one file together, files in the order of their best hit", () => {
    const groups = groupByFile([hit("src/a.ts", 9), hit("b.ts", 1), hit("src/a.ts", 3)])
    expect(groups.map(({ path, name, dir, hits }) => [path, name, dir, hits.map((h) => h.line)])).toEqual([
      ["src/a.ts", "a.ts", "src", [3, 9]],
      ["b.ts", "b.ts", "", [1]],
    ])
  })

  it("has nothing to show for no hits", () => {
    expect(groupByFile([])).toEqual([])
  })
})

describe("markMatch", () => {
  it("splits a name around what was typed", () => {
    expect(markMatch("SceneRenderer.ts", "render", false)).toEqual(["Scene", "Render", "er.ts"])
  })

  it("minds the case only when asked to", () => {
    expect(markMatch("Renderer.ts", "render", true)).toEqual(["Renderer.ts", "", ""])
  })

  it("marks nothing when the name does not hold the words as typed", () => {
    expect(markMatch("scene.ts", "scene render", false)).toEqual(["scene.ts", "", ""])
    expect(markMatch("scene.ts", " ", false)).toEqual(["scene.ts", "", ""])
  })
})
