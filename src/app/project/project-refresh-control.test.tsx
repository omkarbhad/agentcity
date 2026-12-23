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
  const auto = (props: Partial<ControlProps>) =>
    renderToStaticMarkup(<ProjectRefreshControl {...baseProps} {...props} />).match(/<button[^>]*>(?=<span[^>]*>Auto)/)?.[0] ?? ""

  it("shows Auto pressed only while the folder is watched", () => {
    expect(auto({ autoRefresh: true })).toContain('aria-pressed="true"')
    expect(auto({ autoRefresh: false })).toContain('aria-pressed="false"')
    const remote = auto({ autoRefresh: true, autoRefreshDisabled: true })
    expect(remote).toContain('aria-pressed="false"')
    expect(remote).toContain("disabled")
  })

  it("says what a running refresh is doing and how far it is", () => {
    const html = renderToStaticMarkup(
      <ProjectRefreshControl {...baseProps} state={{ status: "running", progress: 42.6, message: "Parsing" }} />
    )
    expect(html).toContain("Parsing")
    expect(html).toContain("43%")
    expect(html).toContain('aria-label="Refreshing city"')
  })

  it("always says something when a refresh failed", () => {
    const html = renderToStaticMarkup(
      <ProjectRefreshControl {...baseProps} state={{ status: "failed", progress: 0, message: "" }} />
    )
    expect(html).toContain("Refresh failed")
  })

  it("says on a line of its own when the folder is gone or the city is out of date", () => {
    const missingHtml = renderToStaticMarkup(
      <ProjectRefreshControl {...baseProps} repoStatus={{ ...okRepoStatus, exists: false }} />
    )
    expect(missingHtml).toMatch(/<button[^>]*order-first col-span-full[^>]*>.*Folder not found.*Find it/)

    const staleHtml = renderToStaticMarkup(
      <ProjectRefreshControl {...baseProps} repoStatus={{ ...okRepoStatus, stale: true, reason: "Changed" }} />
    )
    expect(staleHtml).toMatch(/<button[^>]*order-first col-span-full[^>]*>.*City is out of date.*Refresh/)
  })

  it("keeps to a refresh button, disabled when there is nothing to refresh from", () => {
    const html = renderToStaticMarkup(<ProjectRefreshControl {...baseProps} repoStatus={null} disabled />)
    expect(html).not.toContain("order-first")
    expect(html).not.toContain('aria-label="Change folder"')
    expect(html).toMatch(/<button[^>]*disabled[^>]*aria-label="City is up to date\. Click to refresh"/)
  })
})
