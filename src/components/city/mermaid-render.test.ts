import { describe, expect, it } from "vitest"
import { normalizeMermaidCode, sanitizeMermaidFallback, textOn, tintFlowchart } from "./mermaid-render"

const plain = (id: string, type?: string) => ({ id, type, classes: [], styles: [] })

describe("mermaid text", () => {
  it("takes the diagram out of a fence and one line of JSON", () => {
    expect(normalizeMermaidCode("```mermaid\ngraph TD\nA-->B\n```")).toBe("graph TD\nA-->B")
    expect(normalizeMermaidCode("graph TD\\nA-->B")).toBe("graph TD\nA-->B")
  })

  it("quotes labels that Mermaid cannot read and leaves shapes alone", () => {
    expect(sanitizeMermaidFallback("a[src/lib (RPC)] --> b[(Store)]")).toBe('a["src/lib (RPC)"] --> b[(Store)]')
    expect(sanitizeMermaidFallback("  subgraph Web [Window (Next.js)]")).toBe('  subgraph Web["Window (Next.js)"]')
    expect(sanitizeMermaidFallback("subgraph Foo (Bar)")).toBe('subgraph "Foo (Bar)"')
    expect(sanitizeMermaidFallback("a[[x]] --> b[/y/]")).toBe("a[[x]] --> b[/y/]")
  })
})

describe("colours of a flowchart", () => {
  it("gives the nodes of a group one colour, the innermost group first", () => {
    const groups = [{ id: "in", nodes: ["b"] }, { id: "out", nodes: ["a", "b", "in"] }]
    const code = tintFlowchart("graph TD", { vertices: [plain("a"), plain("b"), plain("c")], groups, hasOwnClasses: false }, "light")
    expect(code).toContain("class b ccNode0")
    expect(code).toContain("class a ccNode1")
    expect(code).toContain("class in ccArea0")
    expect(code).not.toMatch(/class [^\n]*\bc\b/)
  })

  it("tells decisions and stores apart without groups", () => {
    const code = tintFlowchart("graph TD", { vertices: [plain("a"), plain("q", "diamond"), plain("s", "cylinder")], groups: [], hasOwnClasses: false }, "dark")
    expect(code).toContain("class q ccNode2")
    expect(code).toContain("class s ccNode1")
  })

  it("leaves the colours of the author", () => {
    const styled = { ...plain("a", "diamond"), styles: ["fill:#f9f"] }
    expect(tintFlowchart("graph TD", { vertices: [styled], groups: [], hasOwnClasses: false }, "light")).toBe("graph TD")
    expect(tintFlowchart("graph TD", { vertices: [plain("a", "diamond")], groups: [], hasOwnClasses: true }, "light")).toBe("graph TD")
  })
})

it("writes dark on light and light on dark", () => {
  expect(textOn("#f9f")).toBe("#171717")
  expect(textOn("rgb(20, 20, 40)")).toBe("#fafafa")
  expect(textOn("url(#x)")).toBeNull()
})
