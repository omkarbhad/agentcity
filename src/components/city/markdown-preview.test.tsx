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

it("lines up a table's columns as its author asked", () => {
  const html = renderToStaticMarkup(<MarkdownPreview source={"| Name | Lines |\n|---|---:|\n| core | 9,204 |"} />)
  expect(html).toMatch(/<th style="text-align:right"[^>]*>Lines/)
  expect(html).toMatch(/<td style="text-align:right"[^>]*>9,204/)
})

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
    expect(html).not.toContain("Highlighting is off")
    expect(html).not.toContain("Show all")
  })

  it("renders highlight-paused note for 150 KB markdown", () => {
    const medium = `${"word ".repeat(30_000)}`
    const html = renderToStaticMarkup(
      <MarkdownPreview source={medium} filePath="BIG.md" />
    )
    expect(html).toContain("Highlighting is off")
    expect(html).not.toContain("Show all")
  })

  it("renders capped banner with a Show all button for 350 KB markdown", () => {
    const large = "Paragraph text here.\n\n".repeat(16_000)
    const html = renderToStaticMarkup(
      <MarkdownPreview source={large} filePath="HUGE.md" />
    )
    expect(html).toContain("Show all")
    expect(html).toContain("without highlighting")
  })
})
