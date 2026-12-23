import { readFileSync } from "node:fs"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

vi.mock("./markdown-preview", () => ({ MarkdownPreview: ({ source }: { source: string }) => <pre>{source}</pre> }))

import { runningLabel, ToolResult, ToolStepRow, TOOLS, type AgentToolStep } from "./tool-steps"

const step = (name: string, args: object, output?: object, status: AgentToolStep["status"] = "done"): AgentToolStep => ({
  id: "1",
  name,
  args: JSON.stringify(args),
  output: output && JSON.stringify(output),
  status,
})
const answer = (name: string, args: object, output: object) => renderToStaticMarkup(<ToolResult step={step(name, args, output)} />)

describe("TOOLS", () => {
  it("draws every tool that Cody has", () => {
    const rust = readFileSync("src-tauri/src/openui.rs", "utf8")
    const declared = rust.slice(rust.indexOf("fn tool_declarations"), rust.indexOf("fn find_file"))
    const names = [...declared.matchAll(/^ {16}"name": "(\w+)"/gm)].map(([, name]) => name)
    expect(names.length).toBeGreaterThan(5)
    // Saved chats also show tools that Cody had before
    expect(Object.keys(TOOLS)).toEqual(expect.arrayContaining(names))
  })

  it("survives an answer without what it looks for", () => {
    for (const name of Object.keys(TOOLS)) {
      expect(() => renderToStaticMarkup(<ToolStepRow step={step(name, {}, {})} />)).not.toThrow()
      expect(() => answer(name, {}, {})).not.toThrow()
      expect(() => answer(name, {}, { files: [null, 3], matches: "x", path: 4 })).not.toThrow()
    }
  })
})

describe("ToolResult", () => {
  it("groups the lines a search found by file and marks the words", () => {
    const matches = [
      { path: "src/a.ts", line: 4, text: "// todo: one" },
      { path: "src/a.ts", line: 9, text: "x() // TODO two" },
    ]
    const html = answer("grep", { pattern: "TODO" }, { pattern: "TODO", matches })
    expect(html.match(/title="Open src\/a\.ts"/g)).toHaveLength(1)
    expect(html).toMatch(/<mark[^>]*>todo<\/mark>: one/)
    expect(html).toMatch(/<mark[^>]*>TODO<\/mark> two/)
  })

  it("shows source without the line numbers the model gets", () => {
    const html = answer("get_source", {}, { path: "a.ts", startLine: 3, endLine: 4, totalLines: 90, content: "3: const a = 1\n4: a()" })
    expect(html).toContain("const a = 1\na()")
    expect(html).toContain("lines 3 to 4 of 90")
  })

  it("says what went wrong and which files come close", () => {
    const html = answer("explain", { path: "ap.ts" }, { didYouMean: ["src/app.ts"], error: "File not found in snapshot: ap.ts" })
    expect(html).toContain("File not found")
    expect(html).toContain('title="Open src/app.ts"')
  })

  it("shows what went in and out of a tool it does not know", () => {
    const html = answer("weather", { city: "Pune" }, { sky: "clear" })
    expect(html).toContain("Pune")
    expect(html).toContain("clear")
  })
})

describe("ToolStepRow", () => {
  it("says what came out before it is opened", () => {
    const html = renderToStaticMarkup(<ToolStepRow step={step("find_callers", { path: "src/lib/tauri.ts" }, { callerCount: 12, callers: [] })} />)
    expect(html).toContain("Found callers")
    expect(html).toContain("tauri.ts")
    expect(html).toContain("12 files")
  })

  it("names both ends of a path while it looks", () => {
    expect(runningLabel(step("find_path", { from: "src/a.ts", to: "lib/b.ts" }, undefined, "running"))).toBe("Tracing dependency path a.ts to b.ts")
  })
})
