import type { AgentTurnData } from "./agent-turn"

const TITLE_LENGTH = 48

/** What a new chat is called in the list: its first question, on one line. */
export function chatTitle(question: string): string {
  const line = question.replace(/\s+/g, " ").trim()
  if (!line) return "New chat"
  return line.length > TITLE_LENGTH ? `${line.slice(0, TITLE_LENGTH - 1)}…` : line
}

/** As much of an answer as the chat keeps (see the preview in src-tauri/src/openui.rs). */
const KEPT_OUTPUT = 60_000

/** Tools answer with JSON; one that failed has an error in it. */
export function isToolError(output: string): boolean {
  try {
    const answer: unknown = JSON.parse(output)
    return typeof answer === "object" && answer !== null && "error" in answer
  } catch {
    return output.trimStart().startsWith('{"error"')
  }
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content.map((part) => (part && typeof part === "object" && "text" in part ? String(part.text ?? "") : "")).join("")
}

/** The stored messages of a chat as questions, each with its tool calls and its answer. */
export function messagesToTurns(raw: unknown[]): AgentTurnData[] {
  const turns: AgentTurnData[] = []
  raw.forEach((item, i) => {
    if (!item || typeof item !== "object") return
    const message = item as Record<string, unknown>
    const text = textOf(message.content)
    if (message.role === "user") {
      turns.push({ id: `msg-${i}`, question: text, content: "", status: "done", startedAt: 0, tools: [] })
      return
    }
    const turn = turns[turns.length - 1]
    if (!turn) return
    if (message.role === "assistant") {
      if (text) turn.content = turn.content ? `${turn.content}\n${text}` : text
      for (const call of Array.isArray(message.tool_calls) ? message.tool_calls : []) {
        if (!call || typeof call !== "object") continue
        const { id, function: fn } = call as { id?: unknown; function?: { name?: unknown; arguments?: unknown } }
        turn.tools.push({
          id: String(id ?? `${i}-${turn.tools.length}`),
          name: String(fn?.name ?? "tool"),
          args: typeof fn?.arguments === "string" ? fn.arguments : undefined,
          status: "done",
        })
      }
    } else if (message.role === "tool") {
      const step = turn.tools.find((t) => t.id === message.tool_call_id)
      if (!step) return
      step.output = text.slice(0, KEPT_OUTPUT)
      step.outputBytes = text.length
      step.status = isToolError(text) ? "error" : "done"
    }
  })
  return turns
}

function answerText(turn: AgentTurnData): string {
  if (turn.content.trim()) return turn.content.trim()
  if (turn.status === "error") return `_Error: ${turn.error || "No answer came back."}_`
  return turn.status === "stopped" ? "_Stopped before answering._" : ""
}

/** The whole chat as Markdown, for the clipboard. */
export function transcript(turns: AgentTurnData[], name: string): string {
  return turns
    .map((turn) => {
      const answer = answerText(turn)
      return `**You:**\n${turn.question.trim()}${answer ? `\n\n**${name}:**\n${answer}` : ""}`
    })
    .join("\n\n---\n\n")
}
