import { describe, expect, it } from "vitest"
import { canDropInto, DROP_HIGHLIGHT, parentPath } from "./drag-move"

describe("drag-move helpers", () => {
  it("resolves parentPath across nested, root, trailing-slash, and relative paths", () => {
    expect(parentPath("/a/b/c.ts")).toBe("/a/b")
    expect(parentPath("/a/b/")).toBe("/a")
    expect(parentPath("/top")).toBe("/")
    expect(parentPath("src/index.ts")).toBe("src")
    expect(parentPath("README.md")).toBe("")
  })

  it("allows valid single and multi-path moves to another directory", () => {
    expect(canDropInto(["/a/file.ts"], "/b")).toBe(true)
    expect(canDropInto(["/a/dir"], "/b/nested")).toBe(true)
    expect(canDropInto(["/a/one.ts", "/b/two.ts"], "/b")).toBe(true)
  })

  it("rejects empty, self, descendant, and same-parent no-op drops", () => {
    expect(canDropInto([], "/b")).toBe(false)
    expect(canDropInto(["/a/dir"], "/a/dir")).toBe(false)
    expect(canDropInto(["/a/dir"], "/a/dir/sub")).toBe(false)
    expect(canDropInto(["/a/file.ts"], "/a")).toBe(false)
  })

  it("defines an animated primary ring highlight for drop targets", () => {
    expect(DROP_HIGHLIGHT).toContain("ring-2")
    expect(DROP_HIGHLIGHT).toContain("ring-primary")
    expect(DROP_HIGHLIGHT).toContain("scale-")
  })
})
