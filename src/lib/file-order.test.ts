import { describe, expect, it } from "vitest"
import type { BrowseEntry } from "@/lib/tauri"
import { DEFAULT_ORDER, dateGroup, groupEntries, orderBy, sortEntries } from "./file-order"

const file = (name: string, extra: Partial<BrowseEntry> = {}): BrowseEntry => ({
  name, path: `/d/${name}`, isDir: false, size: 1, isRepo: false, isHidden: false, modified: 1, ...extra,
})
const names = (entries: BrowseEntry[]) => entries.map((e) => e.name)
const now = new Date(2026, 5, 17, 12).getTime()
const ago = (days: number) => now - days * 86_400_000

describe("sortEntries", () => {
  const entries = [
    file("file 10.md", { size: 5, modified: ago(1) }),
    file("File 2.ts", { size: 50, modified: ago(9) }),
    file("zoo", { isDir: true, size: 0, modified: ago(3) }),
  ]

  it("sorts names like people do, folders on top", () => {
    expect(names(sortEntries(entries, DEFAULT_ORDER))).toEqual(["zoo", "File 2.ts", "file 10.md"])
    expect(names(sortEntries(entries, { ...DEFAULT_ORDER, foldersFirst: false }))).toEqual(["File 2.ts", "file 10.md", "zoo"])
  })

  it("starts with the newest and the largest, and turns around on a second press", () => {
    const byDate = orderBy({ ...DEFAULT_ORDER, foldersFirst: false }, "modified")
    expect(names(sortEntries(entries, byDate))).toEqual(["file 10.md", "zoo", "File 2.ts"])
    expect(names(sortEntries(entries, orderBy(byDate, "modified")))).toEqual(["File 2.ts", "zoo", "file 10.md"])
    expect(names(sortEntries(entries, orderBy(DEFAULT_ORDER, "size")))).toEqual(["zoo", "File 2.ts", "file 10.md"])
  })
})

describe("groupEntries", () => {
  it("names days, then months, then years", () => {
    expect([0, 1, 4, 20, 60, 500].map((days) => dateGroup(ago(days), now))).toEqual([
      "Today", "Yesterday", "Previous 7 days", "Previous 30 days",
      new Date(ago(60)).toLocaleDateString(undefined, { month: "long" }), "2025",
    ])
    expect(dateGroup(0, now)).toBe("No date")
  })

  it("puts the newest day first and keeps the order inside a group", () => {
    const groups = groupEntries([file("b", { modified: ago(4) }), file("a", { modified: ago(0) }), file("c", { modified: ago(5) })], "modified", now)
    expect(groups.map((g) => [g.label, names(g.entries)])).toEqual([["Today", ["a"]], ["Previous 7 days", ["b", "c"]]])
  })
})
