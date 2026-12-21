import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

const captured = vi.hoisted(() => ({
  extensions: [] as unknown[],
  basicSetup: {} as Record<string, unknown>,
}))

vi.mock("@uiw/react-codemirror", () => {
  const EditorView = {
    theme: () => [],
    lineWrapping: { __lineWrapping: true },
    scrollIntoView: () => ({}),
  }
  const CodeMirror = ({
    value,
    extensions,
    basicSetup,
  }: {
    value: string
    extensions?: unknown[]
    basicSetup?: Record<string, unknown>
  }) => {
    captured.extensions = extensions ?? []
    captured.basicSetup = basicSetup ?? {}
    return <pre data-codemirror-mock>{value.slice(0, 40)}</pre>
  }
  return { default: CodeMirror, EditorView }
})
vi.mock("@codemirror/language-data", () => ({ languages: [] }))
vi.mock("@codemirror/language", () => ({
  LanguageDescription: { matchFilename: () => null },
}))
vi.mock("./editor-syntax", () => ({ editorSyntax: [] }))

import { CodeEditorView } from "./code-editor-view"

const baseProps = {
  path: "src/app.ts",
  editable: true,
  revealLine: null,
  onRevealHandled: vi.fn(),
  onChange: vi.fn(),
}

describe("CodeEditorView lightweight mode", () => {
  it("omits lightweight status strip for small files", () => {
    const html = renderToStaticMarkup(
      <CodeEditorView {...baseProps} value="export const x = 1\n" />
    )
    expect(html).not.toContain("Lightweight mode")
    expect(html).toContain("data-codemirror-mock")
    expect(captured.basicSetup.foldGutter).toBe(true)
    expect(captured.basicSetup.highlightActiveLine).toBe(true)
    expect(
      captured.extensions.some(
        (e) => typeof e === "object" && e !== null && "__lineWrapping" in (e as Record<string, unknown>)
      )
    ).toBe(true)
  })

  it("shows lightweight mode strip with size reason for >= 200 KB files", () => {
    const big = "const line = 1;\n".repeat(15_000) // 240 KB
    const html = renderToStaticMarkup(
      <CodeEditorView {...baseProps} value={big} />
    )
    expect(html).toContain("Lightweight mode")
    expect(html).toContain("KB")
    expect(captured.basicSetup.foldGutter).toBe(false)
    expect(captured.basicSetup.highlightActiveLine).toBe(false)
    expect(
      captured.extensions.some(
        (e) => typeof e === "object" && e !== null && "__lineWrapping" in (e as Record<string, unknown>)
      )
    ).toBe(false)
  })

  it("shows lightweight mode strip with long line reason for minified single-line input", () => {
    const minified = "a".repeat(10_000)
    const html = renderToStaticMarkup(
      <CodeEditorView {...baseProps} value={minified} />
    )
    expect(html).toContain("Lightweight mode")
    expect(html).toContain("long line")
  })
})
