import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import type { Project } from "@/lib/projects"

vi.mock("@/lib/tauri", () => ({ getProject: vi.fn(), getProjectThumbnailData: vi.fn(), isTauri: () => false }))

import { shortNumber } from "@/lib/short-number"
import { CityCard, cityLabel } from "./city-card"

const project: Project = {
  id: "p1",
  name: "requests",
  repoUrl: "https://github.com/psf/requests",
  status: "COMPLETED",
  fileCount: 1240,
  lineCount: 41_200_000,
  createdAt: "2026-01-01T00:00:00Z",
}

function card(change: Partial<Project>, queued = false) {
  const nothing = () => {}
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <CityCard project={{ ...project, ...change }} queued={queued} view="grid" groups={[]} retrying={false} index={0} onRemove={nothing} onStop={nothing} onRetry={nothing} onToggleGroup={nothing} onNewGroup={nothing} />
    </QueryClientProvider>,
  )
}

describe("cityLabel", () => {
  it.each([
    ["https://github.com/psf/requests.git", { owner: "psf", repo: "requests", onGitHub: true }],
    ["/Users/you/Code/linux/", { owner: "Code", repo: "linux", onGitHub: false }],
    ["C:\\Code\\site", { owner: "Code", repo: "site", onGitHub: false }],
    ["", { owner: null, repo: "My city", onGitHub: false }],
  ])("names %s", (repoUrl, label) => {
    expect(cityLabel({ repoUrl, name: "My city" })).toEqual(label)
  })
})

describe("shortNumber", () => {
  it.each([[999, "999"], [1240, "1.2k"], [3000, "3k"], [346_020, "346k"], [999_700, "1M"], [41_200_000, "41.2M"]])("writes %i as %s", (n, text) => {
    expect(shortNumber(n)).toBe(text)
  })
})

describe("CityCard", () => {
  it("opens a finished city, and only that", () => {
    expect(card({})).toContain('href="/project?id=p1"')
    expect(card({})).toContain("1.2k files")
    for (const status of ["PROCESSING", "PENDING", "FAILED", "CANCELLED"]) expect(card({ status })).not.toContain('href="/project')
  })

  it("says what holds a city up, with the way on", () => {
    expect(card({ status: "FAILED", error: "No files" })).toMatch(/No files.*Retry/)
    expect(card({ status: "CANCELLED" })).toMatch(/Stopped.*Retry/)
    expect(card({ status: "PENDING" }, true)).toMatch(/Waits for the city being built.*Stop/)
    const building = card({ status: "PROCESSING", progress: 46, progressMessage: "Parsing files" })
    expect(building).toMatch(/Parsing files.*46%.*Stop/)
    expect(building).toContain('role="progressbar"')
  })
})
