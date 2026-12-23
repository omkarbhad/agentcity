import type { ComponentProps } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

vi.mock("next/dynamic", () => ({ default: () => () => null }))
vi.mock("next/link", () => ({ default: ({ children, ...props }: ComponentProps<"a">) => <a {...props}>{children}</a> }))
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }))
vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: undefined, isLoading: false }),
}))
vi.mock("@/lib/tauri", () => ({ isTauri: () => false }))
vi.mock("@/lib/projects", () => ({ fetchProjects: vi.fn(async () => []) }))
vi.mock("./use-city-store", () => ({
  useCityStore: (selector?: (s: Record<string, unknown>) => unknown) =>
    selector ? selector({ agentMode: false }) : {},
}))
vi.mock("./use-agent-activity", () => ({ useAgentActivity: () => ({ sessions: [] }) }))
vi.mock("./use-editor-store", () => ({ useEditorStore: () => ({}) }))
vi.mock("./agents-panel", () => ({ AgentsPanel: () => null }))
vi.mock("./file-tree", () => ({ FileTree: () => null }))
vi.mock("./search-modal", () => ({ SearchModal: () => null }))
vi.mock("./side-panel", () => ({ SidePanel: () => null }))
vi.mock("./help-dialog", () => ({ HelpDialog: () => null }))
vi.mock("./city-tooltip", () => ({ CityTooltip: () => null }))
vi.mock("./editor-pane", () => ({
  EditorPane: () => null,
  EditorTabStrip: () => null,
  FileDialogs: () => null,
  useEditorBridge: () => ({}),
}))
vi.mock("@/components/project-icon", () => ({ ProjectIcon: () => null }))
vi.mock("@/components/logo", () => ({
  AssistantMascot: () => null,
  LogoMark: () => null,
}))
import { ColorLegend, TitleBarTools } from "./project-shell"
import { SidebarFooter } from "./shell-parts"

describe("TitleBarTools", () => {
  it("says on the title bar whether file details open with a building", () => {
    const button = (detailsOpen: boolean) =>
      renderToStaticMarkup(
        <TitleBarTools
          assistantOpen={false}
          agentsOpen={false}
          detailsOpen={detailsOpen}
          onAssistantClick={() => {}}
          onAgentsClick={() => {}}
          onDetailsClick={() => {}}
        />,
      ).match(/<button[^>]*aria-label="File details panel"[^>]*>/)?.[0]
    expect(button(true)).toContain('aria-pressed="true"')
    expect(button(false)).toContain('aria-pressed="false"')
  })
})

describe("SidebarFooter", () => {
  it("holds Settings, the actions of the page and the theme, in that order", () => {
    const html = renderToStaticMarkup(<SidebarFooter actions={<button type="button">Refresh</button>} />)
    const at = ["Settings</span>", "Refresh", "Switch to"].map((text) => html.indexOf(text))
    expect(at).not.toContain(-1)
    expect(at).toEqual([...at].sort((a, b) => a - b))
  })
})

describe("ColorLegend", () => {
  it("names both ends of the scale while colours stand for something else than folders", () => {
    expect(renderToStaticMarkup(<ColorLegend mode="complexity" />)).toMatch(/Simple.*Complex/)
    expect(renderToStaticMarkup(<ColorLegend mode="unused" />)).toMatch(/Imported.*Nothing imports it/)
    expect(renderToStaticMarkup(<ColorLegend mode="dependencies" />)).toBe("")
  })
})
