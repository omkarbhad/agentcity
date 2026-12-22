import { describe, expect, it } from "vitest"
import { logLevel, splitCells, splitRows } from "./text-rows"

describe("splitRows", () => {
  it("splits on every kind of line break and ignores the last one", () => {
    expect(splitRows("a\r\nb\n\nc\n", false)).toEqual(["a", "b", "", "c"])
    expect(splitRows("\uFEFFa", false)).toEqual(["a"])
    expect(splitRows("", false)).toEqual([])
  })

  it("keeps quoted cells whole, as records.rs does", () => {
    const csv = 'id,note\n1,"two\nlines"\n2,"says ""hi""\n"\n3,5" pipe\n4,""\n'
    expect(splitRows(csv, true)).toEqual(["id,note", '1,"two\nlines"', '2,"says ""hi""\n"', '3,5" pipe', '4,""'])
  })
})

describe("splitCells", () => {
  it("reads quotes, escaped quotes and delimiters inside cells", () => {
    expect(splitCells('1,"Doe, Jane","says ""hi"""', ",")).toEqual(["1", "Doe, Jane", 'says "hi"'])
    expect(splitCells('5" pipe,,x', ",")).toEqual(['5" pipe', "", "x"])
    expect(splitCells("a\tb", "\t")).toEqual(["a", "b"])
  })
})

describe("logLevel", () => {
  it("takes the first level word in the line", () => {
    expect(logLevel("2026-12-21 INFO no ERROR here")).toBe("info")
    expect(logLevel("[warning] low disk")).toBe("warn")
    expect(logLevel("errors were counted")).toBeNull()
  })
})
