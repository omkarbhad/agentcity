import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import type { ComponentProps } from "react"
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

import { BuildProgress } from "./page"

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

const render = (props: Partial<ComponentProps<typeof BuildProgress>> = {}) =>
  renderToStaticMarkup(
    <BuildProgress project={baseProject} error={null} cancelling={false} onCancel={vi.fn()} {...props} />,
  )

/** The steps, in order, with how far each one is. */
const steps = (html: string) =>
  [...html.matchAll(/<li[^>]*data-state="(\w+)"[^>]*>([\s\S]*?)<\/li>/g)].map(([, state, inner]) => [
    inner.replace(/<[^>]*>/g, ""),
    state,
  ])

describe("BuildProgress", () => {
  it("says what is built, how far it is and which step is running", () => {
    const html = render()
    expect(html).toContain("Building agentcity")
    expect(html).toContain("Parsing files…")
    expect(html).toContain("50 of 120 files read")
    expect(html.match(/>42%</g)).toHaveLength(1)
    expect(html).toContain('aria-label="Analysis progress"')
    expect(steps(html).map(([, state]) => state)).toEqual(["done", "done", "current", "pending", "pending", "pending"])
    expect(html).toContain('aria-current="step"')
  })

  it("downloads nothing for a folder of this computer", () => {
    const names = steps(render({ project: { ...baseProject, repoUrl: "/Users/me/agentcity" } })).map(([name]) => name)
    expect(names).toHaveLength(5)
    expect(names[0]).toBe("Find source files")
  })

  it("marks no step while the stage is not one it knows", () => {
    const html = render({ project: { ...baseProject, progressStage: "unknown-xyz" } })
    expect(steps(html).every(([, state]) => state === "pending")).toBe(true)
  })

  it("shows the reason and the way back instead of progress once it has stopped", () => {
    const html = render({ error: "Network failed" })
    expect(html).toContain("Network failed")
    expect(html).toContain("My cities")
    expect(html).not.toContain('aria-label="Analysis progress"')
    expect(html).not.toContain("%")
  })

  it("cannot be cancelled before the project is known", () => {
    expect(render({ project: null })).toMatch(/<button[^>]*disabled=""[^>]*>[\s\S]*?Cancel/)
    expect(render()).not.toMatch(/<button[^>]*disabled=""[^>]*>[\s\S]*?Cancel/)
  })

  it.each([0, -3, Number.NaN])("keeps moving, without a number, while progress is %s", (progress) => {
    const html = render({ project: { ...baseProject, progress } })
    expect(html).toContain("bui-progress-sweep")
    expect(html).not.toContain("%<")
  })

  it("leaves moving the window to the shared title bar", () => {
    const source = readFileSync(resolve(process.cwd(), "src/app/analyze/page.tsx"), "utf8")
    expect(source).not.toContain("data-tauri-drag-region")
    expect(source).toContain("<WindowDragArea />")
  })
})
