import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import { ChromeTabs, type ChromeTabItem } from "./chrome-tabs"

const SAMPLE_TABS: ChromeTabItem[] = [
  { id: "pinned", name: "README.md", pinned: true },
  { id: "normal", name: "index.ts" },
  { id: "dirty", name: "notes.md", dirty: true },
]

describe("ChromeTabs drag-region isolation", () => {
  it("omits data-tauri-drag-region from role=tablist and every role=tab, keeping it only on an empty trailing spacer", () => {
    const html = renderToStaticMarkup(
      <ChromeTabs
        home={{ label: "City", icon: () => null, onActivate: vi.fn() }}
        items={SAMPLE_TABS}
        activeId="normal"
        onActivate={vi.fn()}
        onClose={vi.fn()}
      />,
    )

    const tablistTag = html.match(/<div[^>]*role="tablist"[^>]*>/)?.[0] ?? ""
    expect(tablistTag).not.toBe("")
    expect(tablistTag).not.toContain("data-tauri-drag-region")

    const tabTags = [...html.matchAll(/<div[^>]*role="tab"[^>]*>/g)].map((m) => m[0])
    expect(tabTags).toHaveLength(SAMPLE_TABS.length + 1)
    for (const tag of tabTags) {
      expect(tag).not.toContain("data-tauri-drag-region")
    }

    // Scroll wrapper must have h-full so the empty trailing flex spacer never collapses to 0px.
    const scrollWrapperTag = html.match(/<div[^>]*overflow-x-auto[^>]*>/)?.[0] ?? ""
    expect(scrollWrapperTag).toContain("h-full")

    // Empty trailing flex spacer div handles dragging on unused titlebar space.
    const spacerTag = html.match(/<div[^>]*data-tauri-drag-region(?:="true"|="")?[^>]*><\/div>/)?.[0] ?? ""
    expect(spacerTag).not.toBe("")
    expect(spacerTag).toContain("h-full")
    expect(spacerTag).toContain("self-stretch")
  })
})

describe("globals.css motion tokens and reduced-motion parity", () => {
  it("defines --ease-out-quart and disables all five utility animation classes under prefers-reduced-motion: reduce", () => {
    const cssPath = resolve(process.cwd(), "src/ui/styles/globals.css")
    const css = readFileSync(cssPath, "utf8")

    expect(css).toContain("--ease-out-quart: cubic-bezier(0.25, 1, 0.5, 1);")

    const reducedBlocks = [...css.matchAll(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*?)\n\}/g)].map(
      (m) => m[1] ?? "",
    )
    expect(reducedBlocks.length).toBeGreaterThan(0)
    const combinedReduced = reducedBlocks.join("\n")

    for (const cls of [".animate-fade-in", ".cc-fade-fast", ".cc-overlay-in", ".cc-pop-in", ".cc-drill-in"]) {
      expect(combinedReduced).toContain(cls)
    }
    expect(combinedReduced).toContain("animation: none;")
  })
})
