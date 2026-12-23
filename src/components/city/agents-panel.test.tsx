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

  it("lists the edits and lets them be replayed", () => {
    state.sessions = [session]
    const html = render()
    expect(html.match(/title="src\/[ab]\.ts"/g)).toEqual(['title="src/a.ts"', 'title="src/b.ts"'])
    expect(html).toMatch(/type="range"[^>]*max="2"[^>]*value="2"/)

    state.cursor = 1
    expect(render().replace(/<!-- -->/g, "")).toContain("1 of 2")
  })
})
