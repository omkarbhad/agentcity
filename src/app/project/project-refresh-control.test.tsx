import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import type { ProjectStatusResult } from "@/lib/tauri"

vi.mock("next/navigation", () => ({
  useRouter: () => ({ back: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}))
vi.mock("@/components/city/project-visualization", () => ({
  ProjectVisualization: () => null,
}))
vi.mock("@/lib/tauri", () => ({
  checkProjectStatus: vi.fn(),
  listenAutoRefresh: vi.fn(),
  setAutoRefreshProject: vi.fn(),
  getProject: vi.fn(),
  getProjectSnapshot: vi.fn(),
  pickFolderDialog: vi.fn(),
  refreshAnalysis: vi.fn(),
  updateProjectPath: vi.fn(),
}))

import { ProjectRefreshControl } from "./page"

type RefreshState = {
  status: "idle" | "running" | "failed"
  progress: number
  message: string
}

type ControlProps = {
  state: RefreshState
  repoStatus: ProjectStatusResult | null
  disabled: boolean
  autoRefresh: boolean
  autoRefreshDisabled: boolean
  onToggleAutoRefresh: () => void
  onRefresh: () => void
  onRelocate: () => void
}

const idleState: RefreshState = { status: "idle", progress: 0, message: "" }
const okRepoStatus: ProjectStatusResult = {
  exists: true,
  isLocal: true,
  stale: false,
  staleCheck: "clean",
  reason: null,
  resolvedPath: "/repo/demo",
  changedFiles: 0,
  dirtyCount: 0,
  headCommit: null,
  analyzedAt: "",
}

const baseProps: ControlProps = {
  state: idleState,
  repoStatus: okRepoStatus,
  disabled: false,
  autoRefresh: false,
  autoRefreshDisabled: false,
  onToggleAutoRefresh: vi.fn(),
  onRefresh: vi.fn(),
  onRelocate: vi.fn(),
}

describe("ProjectRefreshControl", () => {
  const render = (props: Partial<ControlProps>) => renderToStaticMarkup(<ProjectRefreshControl {...baseProps} {...props} />)
  const row = (props: Partial<ControlProps>) => render(props).match(/<button[^>]*>.*?<\/button>/)?.[0] ?? ""

  it("offers Auto as a switch, only for a folder that can be watched", () => {
    expect(render({ autoRefresh: true })).toMatch(/<input[^>]*role="switch"[^>]*checked/)
    expect(render({ autoRefresh: false })).not.toMatch(/<input[^>]*checked/)
    expect(render({ autoRefresh: true, autoRefreshDisabled: true })).not.toContain("Auto")
  })

  it("says what a running refresh is doing and how far it is", () => {
    const html = render({ state: { status: "running", progress: 42.6, message: "Parsing" } })
    expect(html).toContain("Parsing")
    expect(html).toContain("43%")
    expect(html).toContain('aria-label="Refreshing city"')
  })

  it("is one row that says how the city is and does what helps", () => {
    expect(row({})).toContain("Up to date")
    expect(row({ repoStatus: { ...okRepoStatus, stale: true, reason: "3 files changed" } })).toMatch(/3 files changed.*Refresh city/)
    expect(row({ repoStatus: { ...okRepoStatus, exists: false } })).toContain("Folder not found, find it")
    expect(row({ state: { status: "failed", progress: 0, message: "" } })).toContain("Refresh failed, try again")
  })

  it("cannot refresh a city without a source, and does not call it up to date before it knows", () => {
    const html = row({ repoStatus: null, disabled: true })
    expect(html).toMatch(/<button[^>]*disabled/)
    expect(html).toContain("Refresh city")
  })
})
