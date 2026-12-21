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
  { name: "agentcity", path: "/repo/agentcity", isDir: true, isRepo: true, isHidden: false, size: 0 },
  { name: "notes.md", path: "/repo/notes.md", isDir: false, isRepo: false, isHidden: false, size: 1024 },
]

describe("AppIcon weight default", () => {
  it("defaults to bold weight, switches to fill when active, and respects explicit weight override", () => {
    const defaultHtml = renderToStaticMarkup(<AppIcon icon={FolderIcon} />)
    const activeHtml = renderToStaticMarkup(<AppIcon icon={FolderIcon} active />)
    const regularHtml = renderToStaticMarkup(<AppIcon icon={FolderIcon} weight="regular" />)

    // Phosphor emits distinct SVG paths per weight (bold != regular != fill).
    expect(defaultHtml).not.toBe(regularHtml)
    expect(defaultHtml).not.toBe(activeHtml)
    expect(activeHtml).not.toBe(regularHtml)
  })
})

describe("FolderExplorer viewMode persistence and clean tile layout", () => {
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

  it("renders grid tiles without floating -right-2 -top-1.5 badge or heavy boxed icon wrapper", () => {
    const html = renderToStaticMarkup(
      <FolderExplorer
        folderPath="/repo"
        rootPath="/repo"
        rootLabel="repo"
        homePath="/Users/demo"
        entries={SAMPLE_ENTRIES}
        loading={false}
        error={null}
        shortcuts={[]}
        showHidden={false}
        onToggleHidden={vi.fn()}
        onOpenFolder={vi.fn()}
        onOpenRoot={vi.fn()}
        onOpenFile={vi.fn()}
        onCreateCity={vi.fn()}
        onSubmitPath={async () => null}
        checkingCityPath={null}
        initialViewMode="grid"
      />,
    )

    expect(html).not.toContain("-right-2")
    expect(html).not.toContain("-top-1.5")
    expect(html).not.toContain("size-12 items-center justify-center rounded-2xl bg-background-secondary-default")
    expect(html).toContain("Git")
    expect(html).toContain("agentcity")
  })

  it("renders a single unified h-11 chrome header bar with kind chips inside the scroll area", () => {
    const html = renderToStaticMarkup(
      <FolderExplorer
        folderPath="/repo"
        rootPath="/repo"
        rootLabel="repo"
        homePath="/Users/demo"
        entries={SAMPLE_ENTRIES}
        loading={false}
        error={null}
        shortcuts={[]}
        showHidden={false}
        onToggleHidden={vi.fn()}
        onOpenFolder={vi.fn()}
        onOpenRoot={vi.fn()}
        onOpenFile={vi.fn()}
        onCreateCity={vi.fn()}
        onSubmitPath={async () => null}
        checkingCityPath={null}
        initialViewMode="list"
      />,
    )

    expect(html).toContain("h-11 shrink-0 items-center gap-2 border-b border-separator-border px-3")
    expect(html).not.toContain("min-h-10 shrink-0")
    expect(html).toContain("w-[160px]")
    expect(html).toContain("px-3 pt-2.5 pb-1")
    expect(html).toContain('aria-label="Filter by kind"')
    expect(html).toContain("group-focus-within/path:opacity-100")
  })
})
