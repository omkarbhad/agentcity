import { describe, expect, it } from "vitest"
import { packClusters, spiralDisc } from "./cluster-layout"

describe("packClusters", () => {
  it("puts the first circle in the centre and keeps every one apart", () => {
    const circles = packClusters([600, 300, 300, 90, 40, 20, 20, 200], 40, 1.4)
    expect(circles[0]).toMatchObject({ x: 0, y: 0 })
    for (let i = 0; i < circles.length; i++) {
      for (let j = 0; j < i; j++) {
        const d = Math.hypot(circles[i].x - circles[j].x, circles[i].y - circles[j].y)
        expect(d).toBeGreaterThanOrEqual(circles[i].r + circles[j].r + 40)
      }
    }
  })
})

describe("spiralDisc", () => {
  const dots = Array.from({ length: 120 }, (_, i) => Math.max(8, 30 - i))
  const { r, offsets } = spiralDisc(dots, 12)

  it("keeps the dots inside the circle, the first in its middle", () => {
    expect(offsets[0]).toEqual({ x: 0, y: 0 })
    offsets.forEach(({ x, y }, i) => expect(Math.hypot(x, y) + dots[i]).toBeLessThan(r + 1))
  })

  it("never lets two dots touch", () => {
    offsets.forEach((a, i) =>
      offsets.slice(0, i).forEach((b, j) => {
        expect(Math.hypot(a.x - b.x, a.y - b.y), `${i} and ${j}`).toBeGreaterThan(dots[i] + dots[j])
      }),
    )
  })
})
