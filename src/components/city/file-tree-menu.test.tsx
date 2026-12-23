import type { ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const mockState = vi.hoisted(() => ({
  editable: true,
  hidden: false,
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
      openCity: vi.fn(),
      togglePin: vi.fn(),
      pinPaths: vi.fn(),
      setFileError: vi.fn(),
      setClipboard: vi.fn(),
      duplicate: vi.fn(),
      pasteInto: vi.fn(),
    }),
}))

vi.mock("./use-city-store", () => ({
  isPathHidden: () => mockState.hidden,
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

import { DropdownMenu } from "radix-ui"
import * as EditorPane from "./editor-pane"

const rows = (...items: { path: string; isFile: boolean }[]) =>
  [
    ...renderToStaticMarkup(
      <EditorPane.FileMenuItems menu={DropdownMenu} visibility={{ hidden: false, onToggle: vi.fn() }} items={items} />,
    ).matchAll(/<div role="menuitem"><span[^>]*>([^<]*)<\/span>/g),
  ].map((row) => row[1])

describe("FileMenuItems", () => {
  beforeEach(() => {
    // What the row is called depends on the system the tests run on
    vi.stubGlobal("navigator", { platform: "MacIntel" })
    mockState.editable = true
    mockState.pinnedByRepo = {}
    mockState.clipboard = null
    mockState.hidden = false
  })

  it("shows one folder as its own city, unless it is hidden from the city", () => {
    const label = "Show as its own city"
    expect(rows({ path: "src/dir", isFile: false })[0]).toBe(label)
    expect(rows({ path: "src/a", isFile: false }, { path: "src/b", isFile: false })).not.toContain(label)
    mockState.hidden = true
    expect(rows({ path: "src/dir", isFile: false })).not.toContain(label)
  })

  it("offers for the project itself only what a project can do", () => {
    expect(rows({ path: "", isFile: false })).toEqual(["New file…", "New folder…", "Reveal in Finder"])
  })

  it("offers everything for a file in a folder that can be written", () => {
    expect(rows({ path: "src/a.ts", isFile: true })).toEqual([
      "Open", "Pin file and tab", "Add to a group…",
      "New file…", "New folder…",
      "Rename…", "Duplicate", "Cut", "Copy",
      "Copy path", "Copy absolute path", "Reveal in Finder", "Hide from the city",
      "Move to Trash…",
    ])
  })

  it("deletes folders too, and works on everything that is selected", () => {
    expect(rows({ path: "src/dir", isFile: false })).toContain("Move to Trash…")
    expect(rows({ path: "src/a.ts", isFile: true }, { path: "src/b.ts", isFile: true }, { path: "lib", isFile: false })).toEqual([
      "Open 2 files", "Pin files and tabs", "Add to a group…",
      "Duplicate 3 items", "Cut", "Copy",
      "Copy paths", "Copy absolute paths", "Hide from the city",
      "Move 3 items to Trash…",
    ])
  })

  it("leaves out what needs a folder of your own for a GitHub project", () => {
    mockState.editable = false
    expect(rows({ path: "src/a.ts", isFile: true })).toEqual([
      "Open", "Pin file and tab", "Add to a group…",
      "Copy",
      "Copy path", "Hide from the city",
    ])
  })

  it("offers Paste once something was copied, in the right-click menu too", () => {
    expect(rows({ path: "src/dir", isFile: false })).not.toContain("Paste")
    mockState.clipboard = { mode: "copy", paths: ["src/other.ts"] }
    expect(rows({ path: "src/dir", isFile: false })).toContain("Paste")
    const context = renderToStaticMarkup(
      <EditorPane.FileContextMenu getItems={() => [{ path: "src/dir", isFile: false }]}>
        <span>row</span>
      </EditorPane.FileContextMenu>,
    )
    expect(context).toContain("Paste")
    expect(context).not.toContain("from the city")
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
