import { describe, expect, it } from "vitest"
import type { CitySnapshot } from "@/lib/types/city"
import { buildIslandPlan, pointInPolygon } from "./island-geometry"
import { berth, lighthouseSpots, shoreSpots } from "./island-scenery"

const district = (name: string, x: number, z: number, size: number) => ({
  name,
  color: "#000000",
  files: [],
  bounds: { x, z, width: size, depth: size },
})
const planOf = (...districts: ReturnType<typeof district>[]) =>
  buildIslandPlan({ files: [], districts } as unknown as CitySnapshot, null, districts.length > 1 ? "archipelago" : "single")

const archipelago = planOf(district("app", 0, 0, 40), district("docs", 60, 0, 10), district("tools", 0, 60, 8), district("api", -30, 0, 9))

describe("shoreSpots", () => {
  // Counter-clockwise from above, as the island outlines are
  const square = [{ x: -5, z: -5 }, { x: -5, z: 5 }, { x: 5, z: 5 }, { x: 5, z: -5 }]

  it("spaces spots evenly along the shore, moved inland and looking out to sea", () => {
    const spots = shoreSpots(square, 2, 0.5)
    expect(spots).toHaveLength(20)
    for (const spot of spots) {
      expect(Math.max(Math.abs(spot.x), Math.abs(spot.z))).toBeCloseTo(4.5)
      expect(spot.x * spot.outX + spot.z * spot.outZ).toBeGreaterThan(0)
      expect(Math.hypot(spot.outX, spot.outZ)).toBeCloseTo(1)
      expect(Math.sin(spot.facing)).toBeCloseTo(spot.outX)
      expect(Math.cos(spot.facing)).toBeCloseTo(spot.outZ)
    }
  })

  it("caps their number, so a huge island does not get thousands of props", () => {
    const huge = square.map((p) => ({ x: p.x * 200, z: p.z * 200 }))
    expect(shoreSpots(huge, 1, 0).length).toBeLessThanOrEqual(151)
  })
})

describe("berth", () => {
  it("moors the ship along a straight quay of the largest island, clear of the others", () => {
    const { spot, length } = berth(archipelago)!
    const island = archipelago.islands.find((i) => i.name === "app")!
    expect(length).toBeGreaterThanOrEqual(6)
    const ship = { x: spot.x + spot.outX * 1.7, z: spot.z + spot.outZ * 1.7 }
    expect(pointInPolygon(spot.x - spot.outX, spot.z - spot.outZ, island.outerContour)).toBe(true)
    for (const other of archipelago.islands) expect(pointInPolygon(ship.x, ship.z, other.outerContour)).toBe(false)
    for (const { start, end } of archipelago.bridges) {
      for (const head of [start, end]) expect(Math.hypot(head.x - spot.x, head.z - spot.z)).toBeGreaterThan(3)
    }
  })

  it("does without a ship where no quay is long enough", () => {
    expect(berth(planOf(district("tiny", 0, 0, 1.5)))).toBeNull()
  })
})

describe("lighthouseSpots", () => {
  it("stands on the far tips of two small islands, never on the largest", () => {
    const spots = lighthouseSpots(archipelago, [0, 0], "seawall")
    expect(spots).toHaveLength(2)
    for (const spot of spots) {
      const home = archipelago.islands.filter((i) => pointInPolygon(spot.x, spot.z, i.outerContour))
      expect(home).toHaveLength(1)
      expect(home[0].name).not.toBe("app")
    }
  })

  it("are left out on a single island", () => {
    expect(lighthouseSpots(planOf(district("app", 0, 0, 40)), [0, 0], "seawall")).toEqual([])
  })
})
