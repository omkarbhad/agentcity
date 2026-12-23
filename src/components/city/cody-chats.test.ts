import { describe, expect, it } from "vitest"
import { isToolError, chatTitle, messagesToTurns, transcript } from "./cody-chats"

describe("chatTitle", () => {
  it("is the question on one line, cut to fit a list", () => {
    expect(chatTitle("  How does\n the   parser work? ")).toBe("How does the parser work?")
    expect(chatTitle("x".repeat(80))).toBe(`${"x".repeat(47)}…`)
    expect(chatTitle(" \n ")).toBe("New chat")
  })
})

describe("messagesToTurns", () => {
  const stored = [
    { role: "system", content: "rules" },
    { role: "user", content: [{ text: "Which file " }, { text: "is largest?" }] },
    { role: "assistant", content: "", tool_calls: [{ id: "a", function: { name: "hubs", arguments: '{"limit":1}' } }, { id: "b", function: { name: "grep" } }] },
    { role: "tool", tool_call_id: "a", content: "App.tsx" },
    { role: "tool", tool_call_id: "b", content: '{"error":"no match"}' },
    { role: "assistant", content: "App.tsx." },
    { role: "user", content: "Thanks" },
  ]

  it("puts each question with its tool calls and its answer", () => {
    const turns = messagesToTurns(stored)
    expect(turns.map((t) => [t.question, t.content])).toEqual([["Which file is largest?", "App.tsx."], ["Thanks", ""]])
    expect(turns[0].tools.map((t) => [t.name, t.status, t.output])).toEqual([
      ["hubs", "done", "App.tsx"],
      ["grep", "error", '{"error":"no match"}'],
    ])
  })

  it("does not invent how long a stored answer took", () => {
    expect(messagesToTurns(stored).every((t) => t.elapsedMs === undefined)).toBe(true)
  })

  it("skips messages it cannot read", () => {
    expect(messagesToTurns([null, "text", { role: "assistant", content: "no question" }])).toEqual([])
  })
})

describe("transcript", () => {
  const turn = { id: "1", startedAt: 0, tools: [], question: " Hi ", content: "" }

  it("writes the questions and answers as Markdown, under the name the user gave", () => {
    expect(
      transcript(
        [
          { ...turn, content: " Hello ", status: "done" },
          { ...turn, status: "error", error: "Out of credit" },
          { ...turn, status: "stopped" },
          { ...turn, status: "running" },
        ],
        "Ada",
      ),
    ).toBe(
      [
        "**You:**\nHi\n\n**Ada:**\nHello",
        "**You:**\nHi\n\n**Ada:**\n_Error: Out of credit_",
        "**You:**\nHi\n\n**Ada:**\n_Stopped before answering._",
        "**You:**\nHi",
      ].join("\n\n---\n\n"),
    )
  })
})

describe("isToolError", () => {
  it("finds the error wherever it stands in the answer", () => {
    expect(isToolError('{"didYouMean":["a.ts"],"error":"File not found"}')).toBe(true)
    expect(isToolError('{"error":"cut off')).toBe(true)
    expect(isToolError('{"files":[{"path":"a.ts","error":"unreadable"}]}')).toBe(false)
  })
})
