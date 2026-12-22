import { describe, expect, it } from "vitest"
import {
  countRows,
  isOpen,
  openOneLevel,
  pathText,
  rowAt,
  searchRows,
  setOpen,
  valueAt,
  type JsonValue,
  type OpenNode,
} from "./json-tree"

const data: JsonValue = {
  name: "city",
  tags: ["a", "b"],
  nested: { list: [1, { deep: true }], "odd key]": null },
  last: 9,
}

const shown = (root: JsonValue, open: OpenNode | null) =>
  Array.from({ length: countRows(root, open) }, (_, i) => pathText(root, rowAt(root, open, i).path))

describe("JSON tree", () => {
  it("lists only what is open, in document order", () => {
    expect(shown(data, null)).toEqual(["$"])
    let open = setOpen(null, [], true)
    expect(shown(data, open)).toEqual(["$", "$.name", "$.tags", "$.nested", "$.last"])
    open = setOpen(open, [2], true)
    open = setOpen(open, [2, 0], true)
    open = setOpen(open, [1], true)
    expect(shown(data, open)).toEqual([
      "$",
      "$.name",
      "$.tags",
      "$.tags[0]",
      "$.tags[1]",
      "$.nested",
      "$.nested.list",
      "$.nested.list[0]",
      "$.nested.list[1]",
      '$.nested["odd key]"]',
      "$.last",
    ])
    open = setOpen(open, [2], false)
    expect(shown(data, open)).toHaveLength(7)
    expect(isOpen(open, [1])).toBe(true)
    expect(isOpen(open, [2])).toBe(false)
  })

  it("finds the last of a million items without listing them", () => {
    const big = { items: Array.from({ length: 1_000_000 }, (_, i) => ({ id: i })) } as JsonValue
    let open = setOpen(setOpen(null, [], true), [0], true)
    open = setOpen(open, [0, 10], true)
    expect(countRows(big, open)).toBe(1_000_003)
    expect(pathText(big, rowAt(big, open, 13).path)).toBe("$.items[10].id")
    expect(pathText(big, rowAt(big, open, 1_000_002).path)).toBe("$.items[999999]")
  })

  it("opens one level", () => {
    expect(shown(data, openOneLevel(data))).toContain('$.nested["odd key]"]')
    expect(shown(data, openOneLevel(data))).not.toContain("$.nested.list[0]")
  })

  it("looks values up by path and copes with a document that changed", () => {
    expect(valueAt(data, [2, 0, 1, 0])).toBe(true)
    expect(valueAt(data, [7])).toBeUndefined()
  })

  it("searches keys and values and keeps the way to each match", () => {
    const paths = (query: string) => searchRows(data, query).rows.map((row) => pathText(data, row.path))
    expect(paths("DEEP")).toEqual(["$", "$.nested", "$.nested.list", "$.nested.list[1]", "$.nested.list[1].deep"])
    expect(paths("city")).toEqual(["$", "$.name"])
    expect(paths("nothing here")).toEqual(["$"])
    expect(searchRows(Array.from({ length: 50 }, () => "x"), "x", 10).truncated).toBe(true)
  })
})
