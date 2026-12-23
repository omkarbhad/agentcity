import { describe, expect, it } from "vitest"
import { clickSelection, NOTHING, topPaths, type ClickKeys, type FileSelection } from "./file-selection"
import { fileCommand } from "./file-shortcuts"

const order = ["a", "b", "c", "d", "e"]
const after = (...clicks: [string, ClickKeys?][]) =>
  [...clicks.reduce<FileSelection>((s, [path, keys]) => clickSelection(s, path, keys ?? {}, order), NOTHING).paths].sort()

describe("clickSelection", () => {
  it("selects one, a range from it, and turns the range around", () => {
    expect(after(["b"])).toEqual(["b"])
    expect(after(["b"], ["d", { range: true }])).toEqual(["b", "c", "d"])
    expect(after(["b"], ["d", { range: true }], ["a", { range: true }])).toEqual(["a", "b"])
  })

  it("adds and removes single ones, and adds a range to them", () => {
    expect(after(["a"], ["c", { toggle: true }])).toEqual(["a", "c"])
    expect(after(["a"], ["c", { toggle: true }], ["a", { toggle: true }])).toEqual(["c"])
    expect(after(["a"], ["c", { toggle: true }], ["e", { toggle: true, range: true }])).toEqual(["a", "c", "d", "e"])
  })

  it("starts with the row that was opened before, but not with one that was taken out", () => {
    const opened: FileSelection = { paths: new Set(), anchor: "b" }
    expect([...clickSelection(opened, "d", { toggle: true }, order).paths]).toEqual(["b", "d"])
    expect(after(["a", { toggle: true }], ["a", { toggle: true }], ["c", { toggle: true }])).toEqual(["c"])
  })
})

describe("topPaths", () => {
  it("leaves out what lies in a folder that goes along", () => {
    expect(topPaths(["/a", "/a/b.ts", "/ab"])).toEqual(["/a", "/ab"])
  })
})

describe("fileCommand", () => {
  const key = (k: string, extra = {}) => ({ key: k, code: `Key${k.toUpperCase()}`, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...extra })

  it("follows the keys of the system", () => {
    expect(fileCommand(key("a", { metaKey: true }), true)).toBe("selectAll")
    expect(fileCommand(key("a", { ctrlKey: true }), true)).toBeNull()
    expect(fileCommand(key("a", { ctrlKey: true }), false)).toBe("selectAll")
    expect(fileCommand(key("Backspace", { metaKey: true }), true)).toBe("trash")
    expect(fileCommand(key("Delete"), false)).toBe("trash")
    expect(fileCommand({ ...key("√", { metaKey: true, altKey: true }), code: "KeyV" }, true)).toBe("moveHere")
    expect(fileCommand(key("n", { metaKey: true, shiftKey: true }), true)).toBe("newFolder")
    expect(fileCommand(key("a"), true)).toBeNull()
  })
})
