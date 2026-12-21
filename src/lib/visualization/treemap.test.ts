import { describe, expect, it } from "vitest"
import { squarify } from "./treemap"

const area = { x: 10, y: 20, w: 600, h: 400 }

describe("squarify", () => {
  it("gives each value its share of the area, inside the bounds", () => {
    const values = [60, 60, 40, 30, 20, 20, 10]
    const rects = squarify(values, area)
    rects.forEach((r, i) => {
      expect(r.w * r.h).toBeCloseTo((values[i] / 240) * area.w * area.h, 3)
      expect(r.x).toBeGreaterThanOrEqual(area.x - 1e-6)
      expect(r.y).toBeGreaterThanOrEqual(area.y - 1e-6)
      expect(r.x + r.w).toBeLessThanOrEqual(area.x + area.w + 1e-6)
      expect(r.y + r.h).toBeLessThanOrEqual(area.y + area.h + 1e-6)
    })
  })

  it("does not overlap tiles", () => {
    const rects = squarify(Array.from({ length: 80 }, (_, i) => 100 - i), area)
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const [a, b] = [rects[i], rects[j]]
        const overlapX = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
        const overlapY = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
        expect(Math.min(overlapX, overlapY)).toBeLessThan(1e-6)
      }
    }
  })

  it("handles empty input and an area with no room", () => {
    expect(squarify([], area)).toEqual([])
    expect(squarify([1, 2], { x: 0, y: 0, w: 0, h: 5 })).toHaveLength(2)
  })
})
