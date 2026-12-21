import { describe, expect, it } from "vitest"
import {
  EXPAND_ALL_LIMIT,
  getExpandCollapseState,
  getHiddenItemsSummary,
  getRootHeaderModel,
  getRootToggleAction,
  shouldShowPathActions,
} from "./file-tree-helpers"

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

describe("getRootToggleAction", () => {
  it("returns collapse when any folder is expanded", () => {
    const state = getExpandCollapseState(["src", "tests"], new Set(["src"]), true)
    expect(getRootToggleAction(state)).toEqual({
      action: "collapse",
      disabled: false,
      title: "Collapse all folders",
    })
  })

  it("returns expand when all folders are collapsed and expandable", () => {
    const state = getExpandCollapseState(["src", "tests"], new Set(), false)
    expect(getRootToggleAction(state)).toEqual({
      action: "expand",
      disabled: false,
      title: "Expand all folders",
    })
  })

  it("returns disabled expand above the folder limit when collapsed", () => {
    const many = Array.from({ length: EXPAND_ALL_LIMIT + 1 }, (_, i) => `dir-${i}`)
    const state = getExpandCollapseState(many, new Set(), false)
    expect(getRootToggleAction(state)).toEqual({
      action: "expand",
      disabled: true,
      title: `Expand all is disabled above ${EXPAND_ALL_LIMIT} folders`,
    })
  })

  it("returns disabled expand when no folders are loaded", () => {
    const state = getExpandCollapseState([], new Set(), false)
    expect(getRootToggleAction(state)).toEqual({
      action: "expand",
      disabled: true,
      title: "No folders to expand",
    })
  })
})

describe("shouldShowPathActions", () => {
  it("returns false for empty or whitespace-only paths", () => {
    expect(shouldShowPathActions("")).toBe(false)
    expect(shouldShowPathActions("   ")).toBe(false)
  })

  it("returns true for non-empty folder and file paths", () => {
    expect(shouldShowPathActions("src")).toBe(true)
    expect(shouldShowPathActions("src/a.ts")).toBe(true)
  })
})

describe("getRootHeaderModel", () => {
  it("hides the badge and keeps toolbar unpinned when idle with zero hidden items", () => {
    expect(
      getRootHeaderModel({
        hiddenCount: 0,
        multiSelectMode: false,
        multiSelectedCount: 0,
        hiddenMenuOpen: false,
      })
    ).toEqual({ showHiddenBadge: false, toolbarSticky: false })
  })

  it("shows the hidden badge when hiddenCount > 0 without forcing toolbar sticky", () => {
    expect(
      getRootHeaderModel({
        hiddenCount: 3,
        multiSelectMode: false,
        multiSelectedCount: 0,
        hiddenMenuOpen: false,
      })
    ).toEqual({ showHiddenBadge: true, toolbarSticky: false })
  })

  it("marks toolbarSticky true for multiSelectMode, multiSelectedCount > 0, or hiddenMenuOpen", () => {
    expect(
      getRootHeaderModel({
        hiddenCount: 0,
        multiSelectMode: true,
        multiSelectedCount: 0,
        hiddenMenuOpen: false,
      })
    ).toEqual({ showHiddenBadge: false, toolbarSticky: true })
    expect(
      getRootHeaderModel({
        hiddenCount: 0,
        multiSelectMode: false,
        multiSelectedCount: 2,
        hiddenMenuOpen: false,
      })
    ).toEqual({ showHiddenBadge: false, toolbarSticky: true })
    expect(
      getRootHeaderModel({
        hiddenCount: 1,
        multiSelectMode: false,
        multiSelectedCount: 0,
        hiddenMenuOpen: true,
      })
    ).toEqual({ showHiddenBadge: true, toolbarSticky: true })
  })
})

import * as Helpers from "./file-tree-helpers"

describe("compareTreeEntries & getRevealLabel", () => {
  it("always sorts folders before files across name-asc, name-desc, and type", () => {
    const compare = (Helpers as Record<string, unknown>).compareTreeEntries as
      | ((a: { name: string; isFile: boolean }, b: { name: string; isFile: boolean }, mode: "name-asc" | "name-desc" | "type") => number)
      | undefined
    expect(compare).toBeDefined()
    const items = [
      { name: "z.ts", isFile: true },
      { name: "b", isFile: false },
      { name: "a.css", isFile: true },
      { name: "a", isFile: false },
    ]
    expect([...items].sort((x, y) => compare!(x, y, "name-asc")).map((i) => i.name)).toEqual([
      "a",
      "b",
      "a.css",
      "z.ts",
    ])
    expect([...items].sort((x, y) => compare!(x, y, "name-desc")).map((i) => i.name)).toEqual([
      "b",
      "a",
      "z.ts",
      "a.css",
    ])
    expect([...items].sort((x, y) => compare!(x, y, "type")).map((i) => i.name)).toEqual([
      "a",
      "b",
      "a.css",
      "z.ts",
    ])
  })

  it("returns platform-appropriate reveal labels", () => {
    const getRevealLabel = (Helpers as Record<string, unknown>).getRevealLabel as
      | ((platform?: string) => string)
      | undefined
    expect(getRevealLabel).toBeDefined()
    expect(getRevealLabel!("MacIntel")).toBe("Reveal in Finder")
    expect(getRevealLabel!("macOS")).toBe("Reveal in Finder")
    expect(getRevealLabel!("Win32")).toBe("Show in Explorer")
    expect(getRevealLabel!("Linux x86_64")).toBe("Show in folder")
  })
})
