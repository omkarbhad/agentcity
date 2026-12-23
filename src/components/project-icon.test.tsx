import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { expect, it, vi } from "vitest"
import { ProjectIcon } from "./project-icon"

vi.mock("@/lib/tauri", () => ({ isTauri: () => false, findProjectIcon: vi.fn() }))

const draw = (name: string) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <ProjectIcon name={name} />
    </QueryClientProvider>
  )
const colorOf = (name: string) => draw(name).match(/background:([^;]+);/)?.[1]

it("shows the first letter of the repository, not of its owner", () => {
  expect(draw("acme/web")).toContain(">W</text>")
  expect(draw(".dotfiles")).toContain(">D</text>")
})

it("keeps the colour of a project, and gives projects different ones", () => {
  expect(colorOf("Linux")).toBe(colorOf("linux"))
  expect(new Set(["linux", "next.js", "warden", "excalidraw", "ripgrep", "vite", "deno"].map(colorOf)).size).toBeGreaterThan(2)
})
