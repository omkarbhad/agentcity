import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { BATCH_STEP, getNextVisibleCount, INITIAL_BATCH_SIZE, TableViewer } from "./table-viewer"

function buildCsv(rowCount: number): string {
  const lines = ["id,name,status"]
  for (let i = 1; i <= rowCount; i++) {
    lines.push(`${i},item-${i},${i % 2 === 0 ? "pass" : "pending"}`)
  }
  return lines.join("\n")
}

describe("TableViewer scroll-to-load-next batching", () => {
  it("exports INITIAL_BATCH_SIZE=100, BATCH_STEP=100, and clamps getNextVisibleCount edge cases", () => {
    expect(INITIAL_BATCH_SIZE).toBe(100)
    expect(BATCH_STEP).toBe(100)
    expect(getNextVisibleCount(100, 250)).toBe(200)
    expect(getNextVisibleCount(200, 250)).toBe(250)
    expect(getNextVisibleCount(250, 250)).toBe(250)
    expect(getNextVisibleCount(0, 0)).toBe(0)
    expect(getNextVisibleCount(50, 30)).toBe(30)
    expect(getNextVisibleCount(-10, 50, 25)).toBe(25)
    expect(getNextVisibleCount(10, -5, 25)).toBe(0)
    expect(getNextVisibleCount(10, 50, 0)).toBe(11)
  })

  it("renders first 100 rows of a 250-row CSV with exact footer status, Load next 100, keyboard sort buttons, and no Prev/Next pagination", () => {
    const html = renderToStaticMarkup(<TableViewer source={buildCsv(250)} fileName="data.csv" />)

    expect(html).toContain("item-1")
    expect(html).toContain("item-100")
    expect(html).not.toContain("item-101")
    expect(html).toContain('role="status"')
    expect(html).toContain("Load next 100")
    expect(html).toContain("Scroll down for next 100")
    expect(html).not.toContain("Previous page")
    expect(html).not.toContain("Next page")
    expect(html).toMatch(/<th[^>]*data-allows-sorting=""[^>]*><button type="button"/)
    expect(html).toMatch(/Showing\s*<strong[^>]*>100<\/strong>\s*of\s*<strong[^>]*>250<\/strong>\s*rows/)
  })

  it("handles exact 100 and 101 row boundaries accurately", () => {
    const exact100 = renderToStaticMarkup(<TableViewer source={buildCsv(100)} fileName="exact.csv" />)
    expect(exact100).toContain("All 100 rows loaded")
    expect(exact100).not.toContain("Load next")

    const plus1 = renderToStaticMarkup(<TableViewer source={buildCsv(101)} fileName="plus1.csv" />)
    expect(plus1).toContain("item-100")
    expect(plus1).not.toContain("item-101")
    expect(plus1).toContain("Load next 1")
    expect(plus1).toContain("Scroll down for next 1")
  })

  it("renders all rows of a 20-row CSV without a Load next button", () => {
    const html = renderToStaticMarkup(<TableViewer source={buildCsv(20)} fileName="small.csv" />)

    expect(html).toContain("item-20")
    expect(html).toContain("All 20 rows loaded")
    expect(html).not.toContain("Load next")
    expect(html).not.toContain("Previous page")
    expect(html).not.toContain("Next page")
  })

  it("renders header-only CSV with explicit empty message and disabled select-all checkbox", () => {
    const html = renderToStaticMarkup(<TableViewer source="id,name,status" fileName="headers.csv" />)

    expect(html).toContain("No rows in this table.")
    expect(html).toMatch(/aria-label="Select all loaded rows"[^>]*disabled=""/)
    expect(html).not.toContain("Load next")
  })

  it("renders empty CSV cleanly with no Load next button or pagination controls", () => {
    const html = renderToStaticMarkup(<TableViewer source="" fileName="empty.csv" />)

    expect(html).toContain("Empty table.")
    expect(html).not.toContain("Load next")
    expect(html).not.toContain("Previous page")
    expect(html).not.toContain("Next page")
  })
})
