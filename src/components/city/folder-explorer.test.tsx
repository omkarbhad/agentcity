import type { ComponentProps } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import { AppIcon } from "@/components/ui/app-icon"
import { FolderIcon } from "@/components/ui/icons"
import type { BrowseEntry } from "@/lib/tauri"
import {
  BROWSE_VIEW_MODE_KEY,
  FolderExplorer,
  readStoredViewMode,
  writeStoredViewMode,
} from "./folder-explorer"
import type { FileActions } from "./local-files"

function makeStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value)
    },
  }
}

const SAMPLE_ENTRIES: BrowseEntry[] = [
  { name: "agentcity", path: "/repo/agentcity", isDir: true, isRepo: true, isHidden: false, size: 0, modified: 0 },
  { name: "notes.md", path: "/repo/notes.md", isDir: false, isRepo: false, isHidden: false, size: 1024, modified: 1 },
]

describe("AppIcon", () => {
  it("draws in the colour of the text around it, or in the one its class asks for", () => {
    const html = renderToStaticMarkup(<AppIcon icon={FolderIcon} className="text-(--dim)" />)
    expect(html).toMatch(/class="[^"]*text-\(--dim\)"/)
    // A colour in the style attribute would win over the class
    expect(html).not.toMatch(/style="[^"]*color/)
    expect(html).toContain('stroke="currentColor"')
  })
})

const ACTIONS: FileActions = {
  clipboard: null, setClipboard: vi.fn(), paste: vi.fn(), transfer: vi.fn(), duplicate: vi.fn(),
  rename: vi.fn(), newFolder: vi.fn(), trash: vi.fn(), undo: vi.fn(), reveal: vi.fn(),
  createCity: vi.fn(), togglePin: vi.fn(), pinnedFolders: [],
}

describe("FolderExplorer", () => {
  it("persists and restores grid/list choice under codecity:browse-view-mode and falls back safely", () => {
    expect(BROWSE_VIEW_MODE_KEY).toBe("codecity:browse-view-mode")
    const storage = makeStorage()

    expect(readStoredViewMode(storage)).toBe("list")
    writeStoredViewMode("grid", storage)
    expect(readStoredViewMode(storage)).toBe("grid")
    writeStoredViewMode("list", storage)
    expect(readStoredViewMode(storage)).toBe("list")

    expect(readStoredViewMode(makeStorage({ [BROWSE_VIEW_MODE_KEY]: "tiles" }))).toBe("list")

    const broken = {
      getItem: () => {
        throw new Error("denied")
      },
      setItem: () => {
        throw new Error("quota")
      },
    }
    expect(readStoredViewMode(broken)).toBe("list")
    expect(() => writeStoredViewMode("grid", broken)).not.toThrow()
  })

  const render = (props: Partial<ComponentProps<typeof FolderExplorer>> = {}) =>
    renderToStaticMarkup(
      <FolderExplorer
        folderPath="/repo"
        homePath="/Users/demo"
        entries={SAMPLE_ENTRIES}
        loading={false}
        error={null}
        showHidden={false}
        onToggleHidden={vi.fn()}
        onOpenFolder={vi.fn()}
        onOpenFile={vi.fn()}
        actions={ACTIONS}
        onSubmitPath={async () => null}
        checkingCityPath={null}
        initialViewMode="list"
        {...props}
      />,
    )

  it.each(["list", "grid"] as const)("shows every item with its kind and size as a %s", (initialViewMode) => {
    const html = render({ initialViewMode })
    for (const text of ["agentcity", "Git", "notes.md", "Markdown", "1.0 KB"]) expect(html).toContain(text)
    expect(html).toContain("Build a city from agentcity")
    expect(html).not.toContain("Build a city from notes.md")
  })

  it("counts what it shows and offers what it hides", () => {
    expect(render()).toMatch(/1 folder<.*1 file</)
    expect(render({ entries: SAMPLE_ENTRIES.slice(1) })).not.toContain("0 folders")
    const hidden = render({ entries: SAMPLE_ENTRIES.map((e) => ({ ...e, isHidden: true })) })
    expect(hidden).toContain("Show 2 hidden items")
    expect(hidden).not.toContain("notes.md")
  })

  it("is headed by the folder it shows, and builds a city from it", () => {
    const html = render({ folderPath: "/Users/demo/Code/web" })
    expect(html).toMatch(/<h1>web<\/h1>/)
    expect(html).toContain('title="Build a city from /Users/demo/Code/web"')
  })

  it("has a column for the date and offers to paste what was copied", () => {
    expect(render()).toContain("Date modified")
    expect(render()).not.toContain("Paste")
    const waiting = { ...ACTIONS, clipboard: { mode: "copy" as const, paths: ["/x/a", "/x/b"] } }
    expect(render({ actions: waiting })).toMatch(/Paste.*2 items.*here/)
  })

  it("says why a folder cannot be opened", () => {
    const html = render({ entries: [], error: "Permission denied" })
    expect(html).toContain("Permission denied")
    expect(html).not.toContain("This folder is empty")
  })
})
