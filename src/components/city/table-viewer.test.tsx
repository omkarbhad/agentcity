import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { nextSort } from "./data-grid"
import { TableViewer } from "./table-viewer"

function buildCsv(rowCount: number): string {
  const rows = Array.from({ length: rowCount }, (_, i) => `${i + 1},item-${i + 1},${i % 2 ? "pass" : "pending"}`)
  return ["id,name,status", ...rows].join("\n")
}

const render = (text: string) => renderToStaticMarkup(<TableViewer source={{ text }} fileName="data.csv" />)

describe("TableViewer", () => {
  it("draws only the first rows of a long table but counts them all", () => {
    const html = render(buildCsv(50_000))
    expect(html).toContain("item-1<")
    expect(html).toContain("item-20<")
    expect(html).not.toContain("item-200<")
    expect(html).toContain("50,000 × 3")
    expect(html).toContain('aria-rowcount="50001"')
  })

  it("has no pages or load buttons", () => {
    const html = render(buildCsv(500))
    expect(html).not.toMatch(/Load next|Next page|Previous page/)
  })

  it("draws a short table whole, with sortable headers", () => {
    const html = render(buildCsv(3))
    expect(html).toContain("item-3<")
    expect(html).toMatch(/aria-sort="none"[^>]*><button type="button"[^>]*><span[^>]*>name</)
  })

  it("keeps quoted commas and line breaks inside one cell", () => {
    const html = render('id,note\n1,"a, b\nc"\n2,x')
    expect(html).toContain("2 × 2")
    expect(html).toContain("a, b\nc")
  })

  it("says so when there is nothing to show", () => {
    expect(render("id,name,status")).toContain("No rows in this table.")
    expect(render("")).toContain("Empty table.")
  })
})

describe("nextSort", () => {
  it("cycles ascending, descending, off", () => {
    const up = nextSort(null, "a")
    const down = nextSort(up, "a")
    expect([up, down, nextSort(down, "a")]).toEqual([
      { column: "a", descending: false },
      { column: "a", descending: true },
      null,
    ])
    expect(nextSort(down, "b")).toEqual({ column: "b", descending: false })
  })
})
