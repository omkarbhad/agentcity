import { renderToStaticMarkup } from "react-dom/server"
import rehypeHighlight from "rehype-highlight"
import rehypeSanitize from "rehype-sanitize"
import { describe, expect, it, vi } from "vitest"

vi.mock("./mermaid-diagram", () => ({ MermaidDiagram: () => null }))
vi.mock("./use-city-store", () => ({
  useCityStore: (selector: (s: unknown) => unknown) => selector({}),
}))
vi.mock("@/lib/opened-files", () => ({
  openExternalUrl: vi.fn(),
  resolveProjectImageUrl: (url: string) => url,
}))

import * as MarkdownModule from "./markdown-preview"

const { MarkdownPreview } = MarkdownModule
const noHighlightPlugins = (MarkdownModule as Record<string, unknown>)
  .REHYPE_PLUGINS_NO_HIGHLIGHT as unknown[] | undefined

describe("MarkdownPreview size tiers", () => {
  it("exports REHYPE_PLUGINS_NO_HIGHLIGHT preserving rehypeSanitize without rehypeHighlight", () => {
    expect(noHighlightPlugins).toBeDefined()
    expect(Array.isArray(noHighlightPlugins)).toBe(true)
    const hasSanitize = noHighlightPlugins!.some(
      (entry) => Array.isArray(entry) && entry[0] === rehypeSanitize
    )
    const hasHighlight = noHighlightPlugins!.some(
      (entry) => entry === rehypeHighlight || (Array.isArray(entry) && entry[0] === rehypeHighlight)
    )
    expect(hasSanitize).toBe(true)
    expect(hasHighlight).toBe(false)
  })

  it("renders small markdown without any large-file banner", () => {
    const html = renderToStaticMarkup(
      <MarkdownPreview source="# Title\n\nHello world." filePath="README.md" />
    )
    expect(html).toContain("Hello world.")
    expect(html).not.toContain("Syntax highlighting paused")
    expect(html).not.toContain("Render full preview")
  })

  it("renders highlight-paused note for 150 KB markdown", () => {
    const medium = `${"word ".repeat(30_000)}`
    const html = renderToStaticMarkup(
      <MarkdownPreview source={medium} filePath="BIG.md" />
    )
    expect(html).toContain("Syntax highlighting paused")
    expect(html).not.toContain("Render full preview")
  })

  it("renders capped banner with Render full preview button for 350 KB markdown", () => {
    const large = "Paragraph text here.\n\n".repeat(16_000)
    const html = renderToStaticMarkup(
      <MarkdownPreview source={large} filePath="HUGE.md" />
    )
    expect(html).toContain("Render full preview")
    expect(html).toContain("Showing first")
  })
})
