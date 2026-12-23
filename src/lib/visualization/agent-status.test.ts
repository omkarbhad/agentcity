import { describe, expect, it } from "vitest"
import type { AgentEvent, AgentSession, AgentTurn } from "@/lib/tauri"
import { agentStatus, commandWords } from "./agent-status"

const event = (tsMs: number, over: Partial<AgentEvent>): AgentEvent => ({
  seq: tsMs,
  tsMs,
  at: "",
  kind: "read",
  filePath: null,
  toolName: "",
  ...over,
})

const EDIT = event(1, { kind: "edit", filePath: "src/app/App.tsx" })
const TEST = event(2, { kind: "command", summary: "cd /work/shop && pnpm test", toolName: "Bash" })

const session = (turn: AgentTurn | null, events: AgentEvent[], active = true): AgentSession => ({
  agent: "claude",
  id: "s1",
  active,
  idleSeconds: 0,
  currentFile: null,
  files: [],
  events,
  turn,
})

describe("agentStatus", () => {
  it("names the running step and when it began", () => {
    expect(agentStatus(session({ state: "running", sinceMs: 2, tool: "Bash" }, [EDIT, TEST]))).toEqual({
      action: "command",
      text: "Running pnpm test",
      sinceMs: 2,
    })
    expect(agentStatus(session({ state: "running", sinceMs: 1, tool: "Edit" }, [EDIT])).text).toBe("Editing App.tsx")
  })

  it("names a tool that is not a step of the trail instead of the step before it", () => {
    const text = (tool: string) => agentStatus(session({ state: "running", sinceMs: 9, tool }, [EDIT])).text
    expect(text("WebSearch")).toBe("Searching the web")
    expect(text("mcp__issue_tracker__list")).toBe("Using issue tracker")
    expect(text("Skill")).toBe("Using Skill")
  })

  it("tells thinking, asking, failing and being done apart", () => {
    const at = (state: AgentTurn["state"], active = true) => {
      const { action, text } = agentStatus(session({ state, sinceMs: 5, tool: null }, [EDIT, TEST], active))
      return [action, text]
    }
    expect(at("thinking")).toEqual(["think", "Thinking"])
    expect(at("asking")).toEqual(["ask", "Waiting for your answer"])
    expect(at("failed")).toEqual(["error", "Failed: pnpm test"])
    expect(at("done", false)).toEqual(["celebrate", "Done"])
    expect(at("running", false)).toEqual(["idle", "Stopped"])
  })

  it("claims no more than the latest step when the log says nothing about turns", () => {
    expect(agentStatus(session(null, [EDIT])).text).toBe("Edited App.tsx")
    expect(agentStatus(session(null, [EDIT], false)).text).toBe("")
    expect(agentStatus(session(null, [])).text).toBe("")
  })
})

describe("commandWords", () => {
  it("keeps the part that says what the command does", () => {
    expect(commandWords('cd "/my work" && CI=1 NODE_ENV=test pnpm test\necho done')).toBe("pnpm test")
    expect(commandWords("cd src")).toBe("cd src")
    expect(commandWords("git log --format=%h")).toBe("git log --format=%h")
  })
})
