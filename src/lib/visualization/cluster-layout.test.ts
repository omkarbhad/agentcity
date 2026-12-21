import { describe, expect, it } from "vitest"
import { memberOffset, packClusters } from "./cluster-layout"

describe("packClusters", () => {
  it("puts the largest group in the centre and keeps every group apart", () => {
    const circles = packClusters([200, 80, 80, 12, 3, 1, 1, 1], 72, 40, 1.4)
    expect(circles[0]).toMatchObject({ x: 0, y: 0 })
    for (let i = 0; i < circles.length; i++) {
      for (let j = 0; j < i; j++) {
        const d = Math.hypot(circles[i].x - circles[j].x, circles[i].y - circles[j].y)
        expect(d).toBeGreaterThanOrEqual(circles[i].r + circles[j].r + 40)
      }
    }
  })

  it("keeps members inside their circle", () => {
    const [circle] = packClusters([50], 72, 0)
    for (let i = 0; i < 50; i++) {
      const { x, y } = memberOffset(i, 72)
      expect(Math.hypot(x, y)).toBeLessThan(circle.r)
    }
  })

  it("lays out hundreds of single files", () => {
    expect(packClusters(new Array(600).fill(1), 72, 40)).toHaveLength(600)
  })
})
