import type { AgentEvent, AgentEventKind, AgentSession } from "@/lib/tauri"

/** What a face on the map can show. */
export type WorkerAction =
  | "idle"
  | "think"
  | "read"
  | "edit"
  | "command"
  | "subagent"
  | "ask"
  | "celebrate"
  | "error"
  | "move"

const STEP: Record<AgentEventKind, { action: WorkerAction; now: string; done: string }> = {
  read: { action: "read", now: "Reading", done: "Read" },
  search: { action: "read", now: "Searching", done: "Searched" },
  edit: { action: "edit", now: "Editing", done: "Edited" },
  create: { action: "edit", now: "Writing", done: "Wrote" },
  delete: { action: "edit", now: "Deleting", done: "Deleted" },
  command: { action: "command", now: "Running", done: "Ran" },
  subagent: { action: "subagent", now: "Sub-agent:", done: "Sub-agent:" },
  error: { action: "error", now: "Failed:", done: "Failed:" },
}

export const stepAction = (kind: AgentEventKind): WorkerAction => STEP[kind]?.action ?? "idle"

/** Tools that are not a step of the trail, in words. */
const TOOL_WORDS: Record<string, string> = {
  WebSearch: "Searching the web",
  WebFetch: "Reading a web page",
  TodoWrite: "Planning",
  update_plan: "Planning",
}

function toolWords(tool: string): string {
  if (TOOL_WORDS[tool]) return TOOL_WORDS[tool]
  // "mcp__github__search_code" is the server "github".
  const [prefix, server] = tool.split("__")
  return `Using ${prefix === "mcp" && server ? server.replace(/_/g, " ") : tool}`
}

/** The part of a command that says what it does: no `cd` in front, no variables, one line. */
export function commandWords(command: string): string {
  const line = command.trim().split("\n")[0]
  return line.replace(/^cd\s+("[^"]*"|'[^']*'|\S+)\s*(&&|;)\s*/, "").replace(/^(\w+=\S*\s+)+(?=\S)/, "")
}

function subject(event: AgentEvent): string {
  if (event.filePath) return event.filePath.split("/").pop() ?? event.filePath
  if (event.summary) return event.kind === "command" ? commandWords(event.summary) : event.summary
  return event.kind === "command" ? "a command" : event.toolName
}

const words = (event: AgentEvent, tense: "now" | "done") => `${(STEP[event.kind] ?? STEP.read)[tense]} ${subject(event)}`.trim()

/** A step of a replay, in words. */
export const stopWords = (kind: AgentEventKind, path: string) => `${(STEP[kind] ?? STEP.read).now} ${path.split("/").pop()}`

export interface AgentStatus {
  action: WorkerAction
  text: string
  /** When this began, for as long as it goes on. */
  sinceMs: number | null
}

/**
 * What a session is doing, in words. Claude Code and Codex write down when a turn
 * starts and ends and when a tool returns. For other agents only their latest step
 * is known, so that is all this says.
 */
export function agentStatus({ turn, active, events }: AgentSession): AgentStatus {
  const last = events[events.length - 1]
  if (!turn) {
    if (!active || !last) return { action: "idle", text: "", sinceMs: null }
    return { action: stepAction(last.kind), text: words(last, "done"), sinceMs: last.tsMs }
  }
  if (turn.state === "done") return { action: "celebrate", text: "Done", sinceMs: null }
  // The log goes quiet without an end when an agent is stopped by force.
  if (!active) return { action: "idle", text: "Stopped", sinceMs: null }
  const sinceMs = turn.sinceMs
  switch (turn.state) {
    case "thinking":
      return { action: "think", text: "Thinking", sinceMs }
    case "asking":
      return { action: "ask", text: "Waiting for your answer", sinceMs }
    case "failed":
      return { action: "error", text: last ? `Failed: ${subject(last)}` : "Failed", sinceMs }
    case "running": {
      // A call and its step come from the same line of the log, so they share a time.
      const steps = events.filter((event) => event.tsMs === sinceMs)
      const step = steps[steps.length - 1]
      if (step) return { action: stepAction(step.kind), text: words(step, "now"), sinceMs }
      return { action: "command", text: toolWords(turn.tool ?? "a tool"), sinceMs }
    }
  }
}
