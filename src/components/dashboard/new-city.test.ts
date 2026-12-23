import { describe, expect, it } from "vitest"
import type { BrowseEntry } from "@/lib/tauri"
import { detectInput, fullPath, matchFolders, shortPath, splitPath, startFolders } from "./new-city"

const entry = (name: string, extra: Partial<BrowseEntry> = {}): BrowseEntry => ({
  name,
  path: `/Users/dev/${name}`,
  isDir: true,
  modified: 0,
  size: 0,
  isRepo: false,
  isHidden: name.startsWith("."),
  ...extra,
})

const names = (entries: BrowseEntry[]) => entries.map((e) => e.name)

describe("detectInput", () => {
  it.each([
    ["", "empty"],
    ["  ", "empty"],
    ["vercel/next.js", "repo"],
    ["https://github.com/vercel/next.js/tree/canary", "repo"],
    ["git@github.com:vercel/next.js.git", "repo"],
    ["github.com/vercel/next.js", "repo"],
    ["~", "folder"],
    ["~/Code/app", "folder"],
    ["/Users/dev/Code", "folder"],
    ["C:\\Code\\app", "folder"],
    ["react charts", "search"],
    ["zustand", "search"],
  ])("reads %j as %s", (text, kind) => {
    expect(detectInput(text)).toBe(kind)
  })
})

describe("fullPath", () => {
  it.each([
    ["Code/app/", "/Users/dev", "/Users/dev/Code/app"],
    ["~/Code", "/Users/dev/Code", "/Users/dev/Code"],
    ["/opt/app", "/Users/dev", "/opt/app"],
    ["/", "/Users/dev", "/"],
    ["C:\\Code\\app\\", "C:/Users/dev", "C:/Code/app"],
    ["C:/Code/app", "C:/Users/dev", "C:/Code/app"],
    ["Code", "C:/Users/dev", "C:/Users/dev/Code"],
  ])("reads %j typed in %j", (typed, root, path) => {
    expect(fullPath(typed, root, "/Users/dev")).toBe(path)
  })
})

describe("splitPath", () => {
  it.each([
    ["~/Code/ap", "~/Code/", "ap"],
    ["~/Code/", "~/Code/", ""],
    ["~", "~/", ""],
    ["/Users", "/", "Users"],
    ["C:\\Code\\ap", "C:\\Code\\", "ap"],
  ])("%s is the folder %s and %j in it", (path, dir, name) => {
    expect(splitPath(path)).toEqual({ dir, name })
  })
})

describe("matchFolders", () => {
  const entries = [entry("agent-notes.txt", { isDir: false }), entry(".config"), entry("my-app"), entry("App"), entry("apple", { isRepo: true }), entry("docs")]

  it("offers folders, repositories first, without the hidden ones", () => {
    expect(names(matchFolders(entries, ""))).toEqual(["apple", "my-app", "App", "docs"])
  })

  it("puts names that start with the typed text before names that only hold it", () => {
    expect(names(matchFolders(entries, " AP"))).toEqual(["apple", "App", "my-app"])
  })

  it("finds hidden folders when the text starts with a dot", () => {
    expect(names(matchFolders(entries, ".co"))).toEqual([".config"])
  })

  it("finds nothing among no folders", () => {
    expect(matchFolders([], "app")).toEqual([])
    expect(matchFolders(entries, "zzz")).toEqual([])
  })
})

describe("startFolders", () => {
  it("leaves out the folders a computer comes with", () => {
    expect(names(startFolders([entry("Applications"), entry("Code"), entry("Library"), entry("Music"), entry("Desktop")]))).toEqual(["Code", "Desktop"])
  })
})

describe("shortPath", () => {
  it("writes the home folder as ~", () => {
    expect(shortPath("/Users/dev/Code/app", "/Users/dev")).toBe("~/Code/app")
    expect(shortPath("/Users/dev", "/Users/dev")).toBe("~")
  })

  it("keeps other folders as they are", () => {
    expect(shortPath("/Users/devon/app", "/Users/dev")).toBe("/Users/devon/app")
    expect(shortPath("/Volumes/disk", undefined)).toBe("/Volumes/disk")
  })
})
