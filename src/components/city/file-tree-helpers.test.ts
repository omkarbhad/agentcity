import { describe, expect, it } from "vitest"
import { EXPAND_ALL_LIMIT, getExpandCollapseState, getHiddenItemsSummary } from "./file-tree-helpers"

describe("getHiddenItemsSummary", () => {
  it("merges hidden paths and extensions into sorted entries with counts", () => {
    const summary = getHiddenItemsSummary(
      new Set(["src/legacy.ts", "dist/bundle.js"]),
      new Set([".log", ".map"])
    )
    expect(summary.totalCount).toBe(4)
    expect(summary.pathCount).toBe(2)
    expect(summary.extensionCount).toBe(2)
    expect(summary.items).toEqual([
      { kind: "extension", value: ".log", label: "*.log" },
      { kind: "extension", value: ".map", label: "*.map" },
      { kind: "path", value: "dist/bundle.js", label: "dist/bundle.js" },
      { kind: "path", value: "src/legacy.ts", label: "src/legacy.ts" },
    ])
  })

  it("returns an empty summary when nothing is hidden", () => {
    const summary = getHiddenItemsSummary(new Set(), new Set())
    expect(summary.totalCount).toBe(0)
    expect(summary.items).toEqual([])
  })

  it("lists paths alone when only paths are hidden", () => {
    const summary = getHiddenItemsSummary(new Set(["vendor/lib.ts"]), new Set())
    expect(summary.pathCount).toBe(1)
    expect(summary.extensionCount).toBe(0)
    expect(summary.items).toEqual([
      { kind: "path", value: "vendor/lib.ts", label: "vendor/lib.ts" },
    ])
  })

  it("lists extensions alone when only extensions are hidden", () => {
    const summary = getHiddenItemsSummary(new Set(), new Set(["png"]))
    expect(summary.extensionCount).toBe(1)
    expect(summary.items).toEqual([{ kind: "extension", value: "png", label: "*.png" }])
  })
})

describe("getExpandCollapseState", () => {
  it("is disabled in both directions on an empty tree", () => {
    const state = getExpandCollapseState([], new Set(), false)
    expect(state).toEqual({
      canExpandAll: false,
      canCollapseAll: false,
      overLimit: false,
      disabledReason: null,
    })
  })

  it("enables both actions on a partly expanded tree", () => {
    const folders = ["src", "src/components", "tests"]
    const state = getExpandCollapseState(folders, new Set(["src"]), true)
    expect(state).toEqual({
      canExpandAll: true,
      canCollapseAll: true,
      overLimit: false,
      disabledReason: null,
    })
  })

  it("disables Expand all when every folder is already open", () => {
    const folders = ["src", "src/components", "tests"]
    const state = getExpandCollapseState(folders, new Set(folders), true)
    expect(state.canExpandAll).toBe(false)
    expect(state.canCollapseAll).toBe(true)
  })

  it("still offers Expand all with the root collapsed but folders loaded", () => {
    const state = getExpandCollapseState(["src", "tests"], new Set(), false)
    expect(state.canExpandAll).toBe(true)
    expect(state.canCollapseAll).toBe(false)
  })

  it("disables Expand all above the loaded-folder limit", () => {
    const many = Array.from({ length: EXPAND_ALL_LIMIT + 1 }, (_, i) => `dir-${i}`)
    const state = getExpandCollapseState(many, new Set(), true)
    expect(state.overLimit).toBe(true)
    expect(state.canExpandAll).toBe(false)
    expect(state.canCollapseAll).toBe(true)
    expect(state.disabledReason).toContain(String(EXPAND_ALL_LIMIT))
  })
})
