import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { TopLight, windowSize } from "./top-light"

describe("windowSize", () => {
  const row = (y: number, seconds = 0) =>
    Array.from({ length: 60 }, (_, i) => windowSize(i * 7, y, 260, seconds))
  const sum = (sizes: number[]) => sizes.reduce((a, b) => a + b, 0)

  it("is largest at the top and gone at the bottom edge", () => {
    expect(sum(row(0))).toBeGreaterThan(sum(row(130)))
    expect(sum(row(130))).toBeGreaterThan(sum(row(240)))
    expect(Math.max(...row(260))).toBe(0)
  })

  it("never goes below nothing or into the next window", () => {
    for (let t = 0; t < 40; t += 3) {
      for (const size of row(0, t)) {
        expect(size).toBeGreaterThanOrEqual(0)
        expect(size).toBeLessThan(3.5)
      }
    }
  })

  it("moves with time", () => {
    expect(row(20, 2)).not.toEqual(row(20, 0))
  })
})

describe("TopLight", () => {
  it("is decoration, and says whether it is lit", () => {
    expect(renderToStaticMarkup(<TopLight on />)).toMatch(/data-on="".*aria-hidden="true"/)
    expect(renderToStaticMarkup(<TopLight on={false} />)).not.toContain("data-on")
  })
})
