import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { AgentSession } from "@/lib/tauri"
import type { CitySnapshot } from "@/lib/types/city"

const state = vi.hoisted(() => ({ agentMode: true, cursor: null as number | null, sessions: [] as unknown[] }))

vi.mock("./use-city-store", () => ({
  useCityStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      agentMode: state.agentMode,
      agentTrailCursor: state.cursor,
      agentTrailIncludeReads: false,
      hiddenAgentIds: new Set<string>(),
      selectedAgentSessionId: null,
    }),
}))
vi.mock("./use-agent-activity", () => ({
  resolveAgentMeta: (id: string) => ({ name: id, color: "#ffffff" }),
  useAgentActivity: () => ({ sessions: state.sessions, profiles: [], uncommitted: new Set<string>(), isLoading: false }),
  useAgentHistory: () => ({ sessions: [], isLoading: false }),
}))

import { AgentsPanel } from "./agents-panel"

const event = (seq: number, kind: string, filePath: string | null) => ({ seq, tsMs: seq, at: "", kind, filePath, toolName: "tool" })
const session = {
  id: "s1",
  agent: "claude",
  active: false,
  idleSeconds: 300,
  files: [],
  events: [event(1, "read", "src/a.ts"), event(2, "edit", "src/a.ts"), event(3, "create", "src/b.ts")],
} as unknown as AgentSession

const render = () => renderToStaticMarkup(<AgentsPanel snapshot={{ files: [] } as unknown as CitySnapshot} />)

describe("AgentsPanel", () => {
  beforeEach(() => Object.assign(state, { agentMode: true, cursor: null, sessions: [] }))

  it("asks before it reads anything", () => {
    state.agentMode = false
    expect(render()).toContain(">Show agents<")
  })

  it("has nothing to replay before the first step", () => {
    expect(render()).toContain("No agent has worked in this project")
    expect(render()).not.toContain('type="range"')
  })

  it("starts with the latest steps and offers the rest", () => {
    const events = Array.from({ length: 30 }, (_, i) => event(i + 1, "edit", `src/${i + 1}.ts`))
    state.sessions = [{ ...session, events, title: "Fix the login", app: "T3 Code" }]
    const html = render().replace(/<!-- -->/g, "")
    expect(html).toContain("src/30.ts")
    expect(html).not.toContain("src/20.ts")
    expect(html).toContain("Show all 30 steps")
    expect(html).toContain("Fix the login")
    expect(html).toContain("claude in T3 Code")
  })

  it("lists the edits and lets them be replayed", () => {
    state.sessions = [session]
    const html = render()
    expect(html.match(/title="src\/[ab]\.ts"/g)).toEqual(['title="src/b.ts"', 'title="src/a.ts"'])
    expect(html).toMatch(/type="range"[^>]*max="2"[^>]*value="2"/)

    state.cursor = 1
    expect(render().replace(/<!-- -->/g, "")).toContain("1 of 2")
  })
})
