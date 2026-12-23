import { describe, expect, it } from "vitest"
import { fitView, keepInside, zoomAt } from "./use-zoom-pan"

const stage = { width: 800, height: 600 }
const content = { width: 400, height: 100 }

describe("zoom and pan", () => {
  it("fits the content in the middle", () => {
    expect(fitView(stage, { width: 1600, height: 100 }, 0, 1)).toEqual({ x: 0, y: 275, zoom: 0.5 })
    expect(fitView(stage, content, 0, 1)).toEqual({ x: 200, y: 250, zoom: 1 })
  })

  it("shows the start of content that would get too small to read", () => {
    expect(fitView(stage, { width: 4000, height: 100 }, 24, 1, 0.75)).toEqual({ x: 24, y: 262.5, zoom: 0.75 })
    expect(fitView(stage, content, 24, 1, 0.75)).toEqual(fitView(stage, content, 24, 1))
  })

  it("keeps the point under the pointer in place", () => {
    const before = { x: 30, y: -40, zoom: 0.8 }
    const after = zoomAt(before, 1.7, 250, 90)
    expect((250 - after.x) / after.zoom).toBeCloseTo((250 - before.x) / before.zoom)
    expect((90 - after.y) / after.zoom).toBeCloseTo((90 - before.y) / before.zoom)
  })

  it("stops at the smallest and the largest size without moving", () => {
    const largest = zoomAt({ x: 0, y: 0, zoom: 1 }, 1000, 100, 100)
    expect(zoomAt(largest, 2, 300, 300)).toEqual(largest)
    expect(zoomAt({ x: 0, y: 0, zoom: 1 }, 0.0001, 0, 0).zoom).toBeGreaterThan(0)
  })

  it("never lets the content leave the stage", () => {
    expect(keepInside({ x: 5000, y: -5000, zoom: 1 }, stage, content)).toEqual({ x: 740, y: -40, zoom: 1 })
    const inside = { x: 10, y: 20, zoom: 1 }
    expect(keepInside(inside, stage, content)).toEqual(inside)
  })
})
