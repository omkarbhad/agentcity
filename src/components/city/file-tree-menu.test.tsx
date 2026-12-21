import type { ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const mockState = vi.hoisted(() => ({
  editable: true,
  pinnedByRepo: {} as Record<string, string[]>,
  repoUrl: "/local/repo",
  clipboard: null as { mode: "cut" | "copy"; paths: string[] } | null,
}))

vi.mock("next/dynamic", () => ({
  default: () => () => null,
}))

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: { editable: mockState.editable, reason: "" } }),
}))

vi.mock("radix-ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("radix-ui")>()
  const pass = ({ children }: { children?: ReactNode }) => <>{children}</>
  return {
    ...actual,
    DropdownMenu: {
      ...actual.DropdownMenu,
      Root: pass,
      Trigger: pass,
      Portal: pass,
      Content: pass,
      Item: ({ children }: { children?: ReactNode }) => <div role="menuitem">{children}</div>,
      Separator: () => <hr />,
    },
    ContextMenu: {
      ...actual.ContextMenu,
      Root: pass,
      Trigger: pass,
      Portal: pass,
      Content: pass,
      Item: ({ children }: { children?: ReactNode }) => <div role="menuitem">{children}</div>,
      Separator: () => <hr />,
    },
  }
})

vi.mock("./use-editor-store", () => ({
  isDirty: () => false,
  useEditorStore: (selector: (s: unknown) => unknown) =>
    selector({
      repoUrl: mockState.repoUrl,
      pinnedByRepo: mockState.pinnedByRepo,
      clipboard: mockState.clipboard,
      requestDialog: vi.fn(),
      open: vi.fn(),
      togglePin: vi.fn(),
      setClipboard: vi.fn(),
      duplicate: vi.fn(),
      pasteInto: vi.fn(),
    }),
}))

vi.mock("./use-city-store", () => ({
  useCityStore: (selector: (s: unknown) => unknown) => selector({}),
}))

vi.mock("./editor-syntax", () => ({ editorSyntax: {} }))
vi.mock("./file-icons", () => ({ FileIcon: () => null }))
vi.mock("./speak-button", () => ({ SpeakButton: () => null }))
vi.mock("./viewer-bar", () => ({ ViewerBarProvider: ({ children }: { children?: ReactNode }) => <>{children}</> }))
vi.mock("./chrome-tabs", () => ({ ChromeTabs: () => null }))
vi.mock("./path-bar", () => ({ PathBar: () => null }))
vi.mock("@/lib/tauri", () => ({
  fileCapabilities: vi.fn(),
  revealInOS: vi.fn(),
}))

import * as EditorPane from "./editor-pane"

describe("FileRowDropdownItems", () => {
  beforeEach(() => {
    mockState.editable = true
    mockState.pinnedByRepo = {}
  })

  it("omits Rename…, Hide from city, and Copy path for root path === ''", () => {
    const FileRowDropdownItems = (EditorPane as Record<string, unknown>).FileRowDropdownItems as
      | React.ComponentType<{
          path: string
          isFile: boolean
          isHidden: boolean
          onToggleVisibility: () => void
        }>
      | undefined
    expect(typeof FileRowDropdownItems).toBe("function")
    const Cmp = FileRowDropdownItems!
    const html = renderToStaticMarkup(
      <Cmp path="" isFile={false} isHidden={false} onToggleVisibility={vi.fn()} />
    )
    expect(html).toContain("New file")
    expect(html).toContain("New folder")
    expect(html).toContain("Reveal in Finder")
    expect(html).not.toContain("Rename…")
    expect(html).not.toContain("Duplicate")
    expect(html).not.toContain(">Cut<")
    expect(html).not.toContain("Hide from city")
    expect(html).not.toContain("Show in city")
    expect(html).not.toContain("Copy path")
    expect(html).not.toContain("Copy absolute path")
  })

  it("keeps Rename…, Duplicate, Cut, Copy, Reveal, Hide from city, and Copy paths for non-empty paths", () => {
    const FileRowDropdownItems = (EditorPane as Record<string, unknown>).FileRowDropdownItems as
      | React.ComponentType<{
          path: string
          isFile: boolean
          isHidden: boolean
          onToggleVisibility: () => void
        }>
      | undefined
    expect(typeof FileRowDropdownItems).toBe("function")
    const Cmp = FileRowDropdownItems!
    const html = renderToStaticMarkup(
      <Cmp path="src/a.ts" isFile={true} isHidden={false} onToggleVisibility={vi.fn()} />
    )
    expect(html).toContain("Rename…")
    expect(html).toContain("Duplicate")
    expect(html).toContain("Cut")
    expect(html).toContain("Copy")
    expect(html).toContain("Hide from city")
    expect(html).toContain("Reveal in Finder")
    expect(html).toContain("Copy path")
    expect(html).toContain("Copy absolute path")
  })

  it("hides mutating actions on read-only repositories", () => {
    mockState.editable = false
    const html = renderToStaticMarkup(
      <EditorPane.FileRowDropdownItems
        path="src/a.ts"
        isFile={true}
        isHidden={false}
        onToggleVisibility={vi.fn()}
      />
    )
    expect(html).not.toContain("New file")
    expect(html).not.toContain("New folder")
    expect(html).not.toContain("Duplicate")
    expect(html).not.toContain("Cut")
    expect(html).not.toContain("Move to Trash")
    expect(html).toContain("Copy path")
    expect(html).toContain("Copy absolute path")
  })

  it("shows Paste when clipboard is populated and renders FileContextMenu items", () => {
    mockState.editable = true
    mockState.clipboard = { mode: "copy", paths: ["src/other.ts"] }
    const dropdownHtml = renderToStaticMarkup(
      <EditorPane.FileRowDropdownItems
        path="src/dir"
        isFile={false}
        isHidden={false}
        onToggleVisibility={vi.fn()}
      />
    )
    expect(dropdownHtml).toContain("Paste")

    const contextHtml = renderToStaticMarkup(
      <EditorPane.FileContextMenu path="src/dir" isFile={false}>
        <span>row</span>
      </EditorPane.FileContextMenu>
    )
    expect(contextHtml).toContain("Paste")
    expect(contextHtml).toContain("New folder")
    expect(contextHtml).toContain("Copy absolute path")
    mockState.clipboard = null
  })
})

describe("NewFileButton", () => {
  beforeEach(() => {
    mockState.editable = true
  })

  it("renders nothing when the repository is read-only", () => {
    mockState.editable = false
    const html = renderToStaticMarkup(<EditorPane.NewFileButton />)
    expect(html).toBe("")
  })

  it("NewFolderButton renders nothing when read-only and button when editable", () => {
    mockState.editable = false
    expect(renderToStaticMarkup(<EditorPane.NewFolderButton />)).toBe("")
    mockState.editable = true
    expect(renderToStaticMarkup(<EditorPane.NewFolderButton />)).toContain('aria-label="New folder"')
  })

  it("renders an icon-only button when editable", () => {
    mockState.editable = true
    const html = renderToStaticMarkup(<EditorPane.NewFileButton />)
    expect(html).toContain('aria-label="New file"')
  })
})
