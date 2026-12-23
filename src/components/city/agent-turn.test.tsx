import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

vi.mock("@/lib/openui", () => ({ library: {} }))
vi.mock("@openuidev/react-lang", () => ({ Renderer: () => null }))

import { AgentTurn, splitOpenUiResponse, type AgentTurnData } from "./agent-turn"

const turn: AgentTurnData = { id: "1", question: "Which file is largest?", content: "", status: "running", startedAt: Date.now() - 75_000, tools: [] }
const show = (part: Partial<AgentTurnData>) => renderToStaticMarkup(<AgentTurn turn={{ ...turn, ...part }} latest onAction={vi.fn()} />)

describe("AgentTurn", () => {
  it("says what it is doing and for how long", () => {
    const html = show({ tools: [{ id: "a", name: "grep", args: '{"pattern":"TODO"}', status: "running" }] })
    expect(html).toContain("Searching file contents TODO")
    expect(html).toContain("1m 15s")
  })

  it("says how it ended", () => {
    expect(show({ status: "done", content: "App.tsx", elapsedMs: 4200 })).toContain("4s")
    expect(show({ status: "error", error: "Out of credit" })).toContain("Out of credit")
    const cut = show({ status: "error", content: "The first part", error: "The connection ended" })
    expect(cut).toContain("The first part")
    expect(cut).toContain("The connection ended")
    expect(show({ status: "stopped", elapsedMs: 2000 })).toContain("Stopped after 2s")
  })
})

describe("splitOpenUiResponse", () => {
  it("finds the drawn part between the text", () => {
    const { markdownBefore, openUiCode, markdownAfter } = splitOpenUiResponse('Look:\n\nroot = Stack([a])\na = TextContent("x")\n\n## Next')
    expect([markdownBefore, openUiCode, markdownAfter]).toEqual(["Look:", 'root = Stack([a])\na = TextContent("x")', "## Next"])
  })

  it("leaves plain text alone", () => {
    expect(splitOpenUiResponse("Just text").openUiCode).toBe("")
  })
})
