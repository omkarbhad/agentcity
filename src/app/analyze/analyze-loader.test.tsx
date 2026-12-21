import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import type { Project } from "@/lib/projects"

vi.mock("next/navigation", () => ({
  useRouter: () => ({ back: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock("@/lib/tauri", () => ({
  cancelProject: vi.fn(),
  getProject: vi.fn(),
  isTauri: () => false,
  findProjectIcon: vi.fn(),
}))
vi.mock("@/components/project-icon", () => ({
  ProjectIcon: ({ name }: { name: string }) => <div data-testid="project-icon">{name}</div>,
}))

import { AnalyzeLoaderCard } from "./page"

const baseProject: Project = {
  id: "proj-1",
  name: "agentcity",
  repoUrl: "https://github.com/example/agentcity",
  localPath: null,
  status: "ANALYZING",
  progress: 42,
  progressStage: "parse",
  progressMessage: "Parsing files…",
  filesDiscovered: 120,
  filesParsed: 50,
  error: null,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
} as Project

describe("AnalyzeLoaderCard", () => {
  it("renders running state with rounded-[18px], single percent readout, Running chip, and SpinnerGlyph", () => {
    const html = renderToStaticMarkup(
      <AnalyzeLoaderCard
        project={baseProject}
        percent={42}
        error={null}
        cancelling={false}
        onCancel={vi.fn()}
      />
    )
    expect(html).toContain("rounded-[18px]")
    expect(html).not.toContain("rounded-[20px]")
    expect(html.match(/>42%</g)?.length ?? 0).toBe(1)
    expect(html).toContain("Running")
    expect(html).toContain("animate-spin")
    expect(html).not.toContain("size-1.5 rounded-full bg-primary")
    expect(html).toContain('aria-label="Analysis progress"')
  })

  it("renders error state with Stopped, error message, Back to dashboard, and no ProgressBar or percent", () => {
    const html = renderToStaticMarkup(
      <AnalyzeLoaderCard
        project={baseProject}
        percent={42}
        error="Network failed"
        cancelling={false}
        onCancel={vi.fn()}
      />
    )
    expect(html).toContain("Stopped")
    expect(html).toContain("Network failed")
    expect(html).toContain("Back to dashboard")
    expect(html).not.toContain('aria-label="Analysis progress"')
    expect(html).not.toContain("%")
  })

  it("keeps all stages pending with zero active spinner when progressStage is unknown", () => {
    const html = renderToStaticMarkup(
      <AnalyzeLoaderCard
        project={{ ...baseProject, progressStage: "unknown-xyz" }}
        percent={42}
        error={null}
        cancelling={false}
        onCancel={vi.fn()}
      />
    )
    expect(html).not.toContain("animate-spin")
    expect(html).toContain("Pipeline stages")
  })

  it("disables Cancel when project is null and sets indeterminate progress for non-finite or <= 0 percent", () => {
    const startupHtml = renderToStaticMarkup(
      <AnalyzeLoaderCard
        project={null}
        percent={0}
        error={null}
        cancelling={false}
        onCancel={vi.fn()}
      />
    )
    expect(startupHtml).toMatch(/<button[^>]*disabled[^>]*>[\s\S]*?Cancel/)
    expect(startupHtml).toContain("bui-progress-sweep")

    const nanHtml = renderToStaticMarkup(
      <AnalyzeLoaderCard
        project={baseProject}
        percent={Number.NaN}
        error={null}
        cancelling={false}
        onCancel={vi.fn()}
      />
    )
    expect(nanHtml).toContain("bui-progress-sweep")
    expect(nanHtml).toContain("0%")
  })

  it("contains zero data-tauri-drag-region in src/app/analyze/page.tsx", () => {
    const source = readFileSync(resolve(process.cwd(), "src/app/analyze/page.tsx"), "utf8")
    expect(source).not.toContain("data-tauri-drag-region")
  })
})
