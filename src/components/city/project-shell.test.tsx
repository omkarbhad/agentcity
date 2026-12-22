import type { ComponentProps } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

vi.mock("next/dynamic", () => ({ default: () => () => null }))
vi.mock("next/link", () => ({ default: ({ children, ...props }: ComponentProps<"a">) => <a {...props}>{children}</a> }))
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }))
vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: undefined, isLoading: false }),
}))
vi.mock("@/lib/tauri", () => ({ checkProjectStatus: vi.fn(), isTauri: () => false }))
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
vi.mock("./settings-panel", () => ({
  SettingsDialog: () => null,
}))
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
vi.mock("@/components/window-frame", () => ({
  FrameNav: () => null,
  ThemeToggle: () => null,
  useReserveTrafficLights: () => false,
}))

import {
  PILL_DOCK_CLASS,
  ProjectShellPillDock,
  shouldShowSyncDivider,
} from "./project-shell"

describe("ProjectShellPillDock", () => {
  const countDividers = (html: string) => (html.match(/h-3\.5 w-px/g) ?? []).length

  it("renders rounded-full gap-1 px-1 py-0.5 and exactly 2 hairline dividers with valid navbarActions", () => {
    expect(PILL_DOCK_CLASS).toContain("rounded-full")
    expect(PILL_DOCK_CLASS).toContain("gap-1")
    expect(PILL_DOCK_CLASS).toContain("px-1")
    expect(PILL_DOCK_CLASS).toContain("py-0.5")
    expect(PILL_DOCK_CLASS).not.toContain("gap-0.5")
    expect(PILL_DOCK_CLASS).not.toContain("p-0.5")

    const html = renderToStaticMarkup(
      <ProjectShellPillDock
        navbarActions={<button type="button">Sync</button>}
        assistantOpen={false}
        agentsOpen={false}
        onAssistantClick={() => {}}
        onAgentsClick={() => {}}
      />,
    )
    expect(html).toContain("gap-1")
    expect(html).toContain("px-1 py-0.5")
    expect(html).not.toContain("gap-0.5")
    expect(html).not.toContain("p-0.5")
    expect(countDividers(html)).toBe(2)
  })

  it("returns false from shouldShowSyncDivider and renders exactly 1 divider for empty/falsy/blank navbarActions", () => {
    const emptyCases = [undefined, null, false, "", "   ", <></>, [null, false]]
    for (const value of emptyCases) {
      expect(shouldShowSyncDivider(value)).toBe(false)
      const html = renderToStaticMarkup(
        <ProjectShellPillDock
          navbarActions={value}
          assistantOpen={false}
          agentsOpen={false}
          onAssistantClick={() => {}}
          onAgentsClick={() => {}}
        />,
      )
      expect(countDividers(html)).toBe(1)
    }
    expect(shouldShowSyncDivider(<span />)).toBe(true)
    expect(shouldShowSyncDivider([<span key="a" />])).toBe(true)
  })
})
