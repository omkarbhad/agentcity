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
  it("renders Auto as a matching h-6 rounded-full active pill with live dot when enabled and on", () => {
    const html = renderToStaticMarkup(<ProjectRefreshControl {...baseProps} autoRefresh />)
    expect(html).toContain('aria-pressed="true"')
    expect(html).toContain("h-6")
    expect(html).toContain("rounded-full")
    expect(html).toContain("bg-primary/12")
    expect(html).toContain("text-text-primary")
    expect(html).toContain("bg-primary")
    expect(html).not.toContain("h-7 ")
    expect(html).not.toContain("h-3.5 w-px")
    expect(html).toContain('aria-hidden="true"')
  })

  it("omits active tint and live dot when Auto is off", () => {
    const html = renderToStaticMarkup(<ProjectRefreshControl {...baseProps} autoRefresh={false} />)
    expect(html).toContain('aria-pressed="false"')
    expect(html).toContain("h-6")
    expect(html).toContain("rounded-full")
    expect(html).not.toContain("bg-primary/12")
    expect(html).not.toContain("size-1.5 rounded-full bg-primary")
  })

  it("forces disabled and inactive state when autoRefreshDisabled is true even if autoRefresh is true", () => {
    const html = renderToStaticMarkup(
      <ProjectRefreshControl {...baseProps} autoRefresh autoRefreshDisabled />
    )
    expect(html).toContain('aria-pressed="false"')
    expect(html).toContain("disabled")
    expect(html).not.toContain("bg-primary/12")
    expect(html).not.toContain("size-1.5 rounded-full bg-primary")
  })

  it("renders running progress pill at h-6 rounded-full with tabular-nums and size-6 spinner", () => {
    const html = renderToStaticMarkup(
      <ProjectRefreshControl
        {...baseProps}
        state={{ status: "running", progress: 42.6, message: "Parsing" }}
      />
    )
    expect(html).toContain("h-6")
    expect(html).toContain("rounded-full")
    expect(html).toContain("tabular-nums")
    expect(html).toContain("43%")
    expect(html).toContain("size-6")
    expect(html).not.toContain("h-7")
  })

  it("renders failed fallback message inside h-6 rounded-full", () => {
    const html = renderToStaticMarkup(
      <ProjectRefreshControl {...baseProps} state={{ status: "failed", progress: 0, message: "" }} />
    )
    expect(html).toContain("Refresh failed")
    expect(html).toContain("h-6")
    expect(html).toContain("rounded-full")
    expect(html).not.toContain("h-7")
  })

  it("renders Path missing and Stale pills at h-6 rounded-full", () => {
    const missingHtml = renderToStaticMarkup(
      <ProjectRefreshControl {...baseProps} repoStatus={{ ...okRepoStatus, exists: false }} />
    )
    expect(missingHtml).toContain("Path missing")
    expect(missingHtml).toContain("h-6")
    expect(missingHtml).not.toContain("h-7")

    const staleHtml = renderToStaticMarkup(
      <ProjectRefreshControl {...baseProps} repoStatus={{ ...okRepoStatus, stale: true, reason: "Changed" }} />
    )
    expect(staleHtml).toContain("Stale")
    expect(staleHtml).toContain("h-6")
    expect(staleHtml).not.toContain("h-7")
  })

  it("omits status and path-change controls when repoStatus is null and preserves disabled manual refresh", () => {
    const html = renderToStaticMarkup(
      <ProjectRefreshControl {...baseProps} repoStatus={null} disabled />
    )
    expect(html).not.toContain("Path missing")
    expect(html).not.toContain("Stale")
    expect(html).not.toContain('aria-label="Change repository path"')
    expect(html).toContain('aria-label="City is up to date · Click to refresh"')
    expect(html).toContain("size-6")
    expect(html).not.toContain("h-3.5 w-px")
  })
})
