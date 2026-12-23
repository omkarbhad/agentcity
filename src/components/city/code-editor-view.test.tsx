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

describe("CodeEditorView with large files", () => {
  it("says nothing about size for small files", () => {
    const html = renderToStaticMarkup(
      <CodeEditorView {...baseProps} value="export const x = 1\n" />
    )
    expect(html).not.toContain("line wrapping and colours are off")
    expect(html).toContain("data-codemirror-mock")
    expect(captured.basicSetup.foldGutter).toBe(true)
    expect(captured.basicSetup.highlightActiveLine).toBe(true)
    expect(
      captured.extensions.some(
        (e) => typeof e === "object" && e !== null && "__lineWrapping" in (e as Record<string, unknown>)
      )
    ).toBe(true)
  })

  it("says why wrapping and colours are off for files of 200 KB and more", () => {
    const big = "const line = 1;\n".repeat(15_000) // 240 KB
    const html = renderToStaticMarkup(
      <CodeEditorView {...baseProps} value={big} />
    )
    expect(html).toContain("This file is large (")
    expect(html).toContain("KB")
    expect(captured.basicSetup.foldGutter).toBe(false)
    expect(captured.basicSetup.highlightActiveLine).toBe(false)
    expect(
      captured.extensions.some(
        (e) => typeof e === "object" && e !== null && "__lineWrapping" in (e as Record<string, unknown>)
      )
    ).toBe(false)
  })

  it("says why wrapping and colours are off for a minified single line", () => {
    const minified = "a".repeat(10_000)
    const html = renderToStaticMarkup(
      <CodeEditorView {...baseProps} value={minified} />
    )
    expect(html).toContain("This file has a very long line")
  })
})
