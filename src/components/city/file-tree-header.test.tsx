import type { ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import type { HiddenItemsSummary } from "./file-tree-helpers"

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
  }
})

vi.mock("./editor-pane", () => ({
  FileContextMenu: ({ children }: { children?: ReactNode }) => <>{children}</>,
  NewFileButton: ({ className }: { className?: string }) => (
    <button type="button" aria-label="New file" className={className} />
  ),
  NewFolderButton: ({ className }: { className?: string }) => (
    <button type="button" aria-label="New folder" className={className} />
  ),
  FileRowActionsMenu: ({ name, extraItems }: { name: string; extraItems?: ReactNode }) => (
    <div data-actions-menu={name}>
      <button type="button" aria-label={`Actions for ${name}`} />
      {extraItems}
    </div>
  ),
  useFileCapabilities: () => ({ editable: true, reason: "" }),
}))

vi.mock("./file-icons", () => ({ FileIcon: () => null }))
vi.mock("./use-editor-store", () => ({
  useEditorStore: (selector: (s: unknown) => unknown) => selector({}),
}))
vi.mock("./use-city-store", () => ({
  isPathHidden: () => false,
  useCityStore: (selector: (s: unknown) => unknown) => selector({}),
}))
vi.mock("@/lib/opened-files", () => ({ listProjectDir: vi.fn() }))
vi.mock("@/lib/settings", () => ({ useSettings: () => ({}) }))

import * as FileTreeModule from "./file-tree"

const emptyHidden: HiddenItemsSummary = {
  totalCount: 0,
  pathCount: 0,
  extensionCount: 0,
  items: [],
}

const oneHidden: HiddenItemsSummary = {
  totalCount: 2,
  pathCount: 1,
  extensionCount: 1,
  items: [
    { kind: "extension", value: ".log", label: "*.log" },
    { kind: "path", value: "dist/out.js", label: "dist/out.js" },
  ],
}

type HeaderProps = {
  rootName: string
  rootExpanded: boolean
  hiddenSummary: HiddenItemsSummary
  headerModel: { showHiddenBadge: boolean; toolbarSticky: boolean }
  toggleAction: { action: "expand" | "collapse"; disabled: boolean; title: string }
  multiSelectMode: boolean
  multiSelectedCount: number
  onToggleRoot: () => void
  onToggleExpandCollapse: () => void
  onExpandAll: () => void
  onCollapseAll: () => void
  onToggleMultiSelect: () => void
  onUnhideItem: (item: HiddenItemsSummary["items"][number]) => void
  onShowAll: () => void
}

function getHeader() {
  return (FileTreeModule as Record<string, unknown>).FileTreeRootHeader as
    | React.ComponentType<HeaderProps>
    | undefined
}

const baseProps: HeaderProps = {
  rootName: "agentcity",
  rootExpanded: true,
  hiddenSummary: emptyHidden,
  headerModel: { showHiddenBadge: false, toolbarSticky: false },
  toggleAction: { action: "collapse", disabled: false, title: "Collapse all folders" },
  multiSelectMode: false,
  multiSelectedCount: 0,
  onToggleRoot: vi.fn(),
  onToggleExpandCollapse: vi.fn(),
  onExpandAll: vi.fn(),
  onCollapseAll: vi.fn(),
  onToggleMultiSelect: vi.fn(),
  onUnhideItem: vi.fn(),
  onShowAll: vi.fn(),
}

describe("FileTreeRootHeader", () => {
  it("renders sticky tabular-nums hidden badge when hiddenCount > 0 and omits it when 0", () => {
    const Header = getHeader()
    expect(typeof Header).toBe("function")
    const Cmp = Header!

    const htmlZero = renderToStaticMarkup(<Cmp {...baseProps} />)
    expect(htmlZero).not.toContain("Inspect ")
    expect(htmlZero).not.toContain("Show all hidden")

    const htmlHidden = renderToStaticMarkup(
      <Cmp
        {...baseProps}
        hiddenSummary={oneHidden}
        headerModel={{ showHiddenBadge: true, toolbarSticky: false }}
      />
    )
    expect(htmlHidden).toContain("tabular-nums")
    expect(htmlHidden).toContain("Inspect 2 hidden items")
    expect(htmlHidden).toContain("Show all hidden")
  })

  it("renders hover/focus toolbar with New file, smart toggle, multi-select, and menu", () => {
    const Header = getHeader()
    expect(typeof Header).toBe("function")
    const Cmp = Header!
    const html = renderToStaticMarkup(<Cmp {...baseProps} />)
    expect(html).toContain('aria-label="New file"')
    expect(html).toContain('aria-label="New folder"')
    expect(html).toContain("h-8")
    expect(html).toContain("border-b")
    expect(html).toContain('title="Collapse all folders"')
    expect(html).toContain('aria-label="Multi-select files"')
    expect(html).toContain('aria-label="Actions for agentcity"')
    expect(html).toContain("group-focus-within:opacity-100")
  })

  it("propagates disabled and title when expand toggle is overLimit", () => {
    const Header = getHeader()
    expect(typeof Header).toBe("function")
    const Cmp = Header!
    const html = renderToStaticMarkup(
      <Cmp
        {...baseProps}
        toggleAction={{
          action: "expand",
          disabled: true,
          title: "Expand all is disabled above 1500 folders",
        }}
      />
    )
    expect(html).toContain("disabled")
    expect(html).toContain('title="Expand all is disabled above 1500 folders"')
  })
})
