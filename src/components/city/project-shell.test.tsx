import type { ComponentProps } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

vi.mock("radix-ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("radix-ui")>()
  const Pass = ({ children, ...props }: ComponentProps<"div">) => <div {...props}>{children}</div>
  return {
    ...actual,
    Dialog: {
      Root: Pass,
      Trigger: Pass,
      Portal: Pass,
      Close: Pass,
      Overlay: Pass,
      Content: Pass,
      Title: Pass,
      Description: Pass,
    },
  }
})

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
  SETTINGS_DIALOG_MAX_WIDTH: "sm:max-w-[920px]",
  SETTINGS_TABS: [],
  SettingsPanel: () => null,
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

import { DialogContent } from "@codecity/ui/components/dialog"
import {
  PILL_DOCK_CLASS,
  ProjectShellPillDock,
  SETTINGS_DIALOG_CLASSNAME,
  shouldShowSyncDivider,
} from "./project-shell"

describe("ProjectShell Settings DialogContent className", () => {
  it("merges SETTINGS_DIALOG_CLASSNAME with w-[92vw], sm:max-w-[920px], max-w-[calc(100%-2rem)], and flex-col gap-0", () => {
    const html = renderToStaticMarkup(
      <DialogContent className={SETTINGS_DIALOG_CLASSNAME}>
        <span>settings</span>
      </DialogContent>,
    )
    const match = html.match(/data-slot="dialog-content" class="([^"]*)"/)
    expect(match).not.toBeNull()
    const classes = (match?.[1] ?? "").split(/\s+/)
    expect(classes).toContain("w-[92vw]")
    expect(classes).toContain("sm:max-w-[920px]")
    expect(classes).toContain("max-w-[calc(100%-2rem)]")
    expect(classes).toContain("flex-col")
    expect(classes).toContain("gap-0")
    expect(classes).not.toContain("sm:max-w-lg")
    expect(classes).not.toContain("max-w-[920px]")
  })
})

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
