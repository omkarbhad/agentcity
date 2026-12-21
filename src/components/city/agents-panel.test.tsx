import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import type { CitySnapshot } from "@/lib/types/city"

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: new Set<string>(), isLoading: false }),
  useMutation: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}))

vi.mock("./use-city-store", () => ({
  useCityStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      agentMode: true,
      setAgentMode: vi.fn(),
      showAgentTrails: true,
      setShowAgentTrails: vi.fn(),
      hiddenAgentIds: new Set<string>(),
      toggleAgentVisibility: vi.fn(),
      selectFile: vi.fn(),
      repoUrl: "/repo/demo",
      selectedFile: null,
    }),
}))

vi.mock("./use-agent-activity", () => ({
  useAgentActivity: () => ({
    sessions: [],
    profiles: [],
    uncommitted: new Set<string>(),
    isLoading: false,
    refetch: vi.fn(),
  }),
  useAgentHistory: () => ({
    sessions: [],
    isLoading: false,
  }),
}))

vi.mock("@/lib/tauri", () => ({
  getAgentHistory: vi.fn(async () => []),
  getAgentProfiles: vi.fn(async () => []),
  getGitUncommittedPaths: vi.fn(async () => []),
  getIngestConfig: vi.fn(async () => ({ enabled: false, port: 0, token: "" })),
  setIngestEnabled: vi.fn(),
  isTauri: () => false,
}))

vi.mock("./agent-trails", () => ({
  AGENT_TRAIL_LEGEND: [],
}))

import { AgentsPanel } from "./agents-panel"

const emptySnapshot = {
  files: [],
  districts: [],
  metrics: { totalFiles: 0, totalLines: 0, totalFunctions: 0, totalTypes: 0 },
} as unknown as CitySnapshot

describe("AgentsPanel chrome parity", () => {
  it("renders unified h-10 header with border-b border-(--border-pixel) bg-(--bg) and empty state", () => {
    const html = renderToStaticMarkup(<AgentsPanel snapshot={emptySnapshot} onClose={vi.fn()} />)
    expect(html).toContain("h-10")
    expect(html).toContain("border-(--border-pixel)")
    expect(html).toContain("bg-(--bg)")
    expect(html).not.toContain("h-12 ")
    expect(html).not.toContain("border-separator-border bg-background-primary-default")
    expect(html).toContain("border-(--border-pixel) bg-(--bg-card)")
    expect(html).not.toContain("border-separator-border bg-background-secondary-default")
    expect(html).not.toContain('value="NaN"')
    expect(html).not.toMatch(/type="range"[^>]*NaN/)
    expect(html).toContain('value="0"')
    expect(html).toContain("Agents")
  })
})
