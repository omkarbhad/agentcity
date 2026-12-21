import { describe, expect, it } from "vitest"
import type { BrowseEntry } from "@/lib/tauri"
import { filterLocalFolders, getSearchQueryState } from "./new-analysis-dialog"

const entry = (name: string, path: string, isDir: boolean): BrowseEntry => ({
  name,
  path,
  isDir,
  size: 0,
  isRepo: false,
  isHidden: false,
})

const SAMPLE_ENTRIES: BrowseEntry[] = [
  entry("AgentCity", "/Users/dev/Code/AgentCity", true),
  entry("web-app", "/Users/dev/Projects/web-app", true),
  entry("README.md", "/Users/dev/Code/agent-notes/README.md", false),
  entry("agent-notes.txt", "/Users/dev/Code/agent-notes.txt", false),
]

describe("filterLocalFolders", () => {
  it("returns all directories when query is blank or whitespace", () => {
    expect(filterLocalFolders(SAMPLE_ENTRIES, "")).toEqual([SAMPLE_ENTRIES[0], SAMPLE_ENTRIES[1]])
    expect(filterLocalFolders(SAMPLE_ENTRIES, "   ")).toEqual([SAMPLE_ENTRIES[0], SAMPLE_ENTRIES[1]])
  })

  it("matches directory name or path case-insensitively with trimmed query", () => {
    expect(filterLocalFolders(SAMPLE_ENTRIES, "  AGENT  ")).toEqual([SAMPLE_ENTRIES[0]])
    expect(filterLocalFolders(SAMPLE_ENTRIES, "  PROJECTS/WEB ")).toEqual([SAMPLE_ENTRIES[1]])
  })

  it("excludes non-directory file entries even when name or path matches", () => {
    const filesOnly = SAMPLE_ENTRIES.filter((e) => !e.isDir)
    expect(filterLocalFolders(filesOnly, "agent")).toEqual([])
    expect(filterLocalFolders(filesOnly, "")).toEqual([])
  })

  it("returns an empty array for empty entries or zero matches", () => {
    expect(filterLocalFolders([], "agent")).toEqual([])
    expect(filterLocalFolders(SAMPLE_ENTRIES, "nonexistent-folder")).toEqual([])
  })
})

describe("getSearchQueryState", () => {
  it("enables GitHub search only when open, in github mode, and trimmed length >= 3", () => {
    expect(getSearchQueryState("github", true, "abc")).toEqual({ githubEnabled: true, localEnabled: false })
    expect(getSearchQueryState("github", true, "  ab  ")).toEqual({ githubEnabled: false, localEnabled: false })
    expect(getSearchQueryState("github", true, "  abc  ")).toEqual({ githubEnabled: true, localEnabled: false })
  })

  it("switches exclusively to local search in local mode", () => {
    expect(getSearchQueryState("local", true, "agent")).toEqual({ githubEnabled: false, localEnabled: true })
    expect(getSearchQueryState("local", true, "")).toEqual({ githubEnabled: false, localEnabled: true })
  })

  it("disables both queries when dialog is closed", () => {
    expect(getSearchQueryState("github", false, "agentcity")).toEqual({ githubEnabled: false, localEnabled: false })
    expect(getSearchQueryState("local", false, "agentcity")).toEqual({ githubEnabled: false, localEnabled: false })
  })
})
