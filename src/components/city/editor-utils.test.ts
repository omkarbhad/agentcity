import { describe, expect, it } from "vitest"
import * as EditorUtils from "./editor-utils"

type MarkdownTier = "full" | "no-highlight" | "capped"
type MarkdownModeResult = {
  tier: MarkdownTier
  byteLength: number
  previewText: string
  truncatedBytes: number
}
type CodePerfResult = {
  lightweight: boolean
  reason: "size" | "long-line" | null
  byteLength: number
}

const utils = EditorUtils as Record<string, unknown>
const getMarkdownPreviewMode = utils.getMarkdownPreviewMode as
  | ((source: string) => MarkdownModeResult)
  | undefined
const getCodeEditorPerfMode = utils.getCodeEditorPerfMode as
  | ((value: string) => CodePerfResult)
  | undefined

describe("getMarkdownPreviewMode", () => {
  it("returns full tier for empty and small markdown", () => {
    expect(getMarkdownPreviewMode).toBeDefined()
    expect(getMarkdownPreviewMode!("")).toEqual({
      tier: "full",
      byteLength: 0,
      previewText: "",
      truncatedBytes: 0,
    })
    const small = "# Hello\n\nSome text."
    expect(getMarkdownPreviewMode!(small)).toEqual({
      tier: "full",
      byteLength: new TextEncoder().encode(small).byteLength,
      previewText: small,
      truncatedBytes: 0,
    })
  })

  it("uses UTF-8 byte length for multi-byte characters", () => {
    expect(getMarkdownPreviewMode).toBeDefined()
    const emoji = "😀".repeat(40_000) // 40k chars (80k UTF-16 units) = 160k UTF-8 bytes
    const res = getMarkdownPreviewMode!(emoji)
    expect(res.byteLength).toBe(160_000)
    expect(res.tier).toBe("no-highlight")
  })

  it("returns no-highlight tier between 120 KB and 300 KB", () => {
    expect(getMarkdownPreviewMode).toBeDefined()
    const medium = "a".repeat(150_000)
    const res = getMarkdownPreviewMode!(medium)
    expect(res.tier).toBe("no-highlight")
    expect(res.previewText).toBe(medium)
    expect(res.truncatedBytes).toBe(0)
  })

  it("caps very large markdown at a clean paragraph boundary above 300 KB", () => {
    expect(getMarkdownPreviewMode).toBeDefined()
    const para = "Paragraph line content.\n\n"
    const large = para.repeat(14_000) // 350,000 bytes
    const res = getMarkdownPreviewMode!(large)
    expect(res.tier).toBe("capped")
    expect(res.truncatedBytes).toBeGreaterThan(0)
    expect(res.previewText.length).toBeLessThan(large.length)
    expect(res.previewText.endsWith("Paragraph line content.")).toBe(true)
  })

  it("slices cleanly when no paragraph boundary exists in large markdown", () => {
    expect(getMarkdownPreviewMode).toBeDefined()
    const huge = "x".repeat(350_000)
    const res = getMarkdownPreviewMode!(huge)
    expect(res.tier).toBe("capped")
    expect(res.truncatedBytes).toBeGreaterThan(0)
    expect(res.previewText.length).toBeLessThan(huge.length)
  })

  it("never splits a UTF-16 surrogate pair when capping emoji-heavy markdown", () => {
    expect(getMarkdownPreviewMode).toBeDefined()
    const emojiHeavy = `a${"😀".repeat(80_000)}`
    const res = getMarkdownPreviewMode!(emojiHeavy)
    expect(res.tier).toBe("capped")
    const lastCode = res.previewText.charCodeAt(res.previewText.length - 1)
    expect(lastCode < 0xd800 || lastCode > 0xdbff).toBe(true)
  })
})

describe("getCodeEditorPerfMode", () => {
  it("keeps small normal files in full mode", () => {
    expect(getCodeEditorPerfMode).toBeDefined()
    expect(getCodeEditorPerfMode!("const x = 1\nconst y = 2\n")).toEqual({
      lightweight: false,
      reason: null,
      byteLength: 24,
    })
  })

  it("enables lightweight mode for files >= 200 KB with reason size", () => {
    expect(getCodeEditorPerfMode).toBeDefined()
    const big = "const a = 1;\n".repeat(20_000) // 260,000 bytes
    const res = getCodeEditorPerfMode!(big)
    expect(res.lightweight).toBe(true)
    expect(res.reason).toBe("size")
    expect(res.byteLength).toBe(big.length)
  })

  it("enables lightweight mode for minified single-line files under 200 KB", () => {
    expect(getCodeEditorPerfMode).toBeDefined()
    const minified = "a".repeat(10_000)
    const res = getCodeEditorPerfMode!(minified)
    expect(res.lightweight).toBe(true)
    expect(res.reason).toBe("long-line")
    expect(res.byteLength).toBe(10_000)
  })
})
