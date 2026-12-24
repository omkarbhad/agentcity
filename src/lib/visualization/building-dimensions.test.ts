import { describe, expect, it } from "vitest"
import {
  easeStandingOut,
  getBuildingHeight,
  getRooftopY,
  HOVERED_SCALE,
  ISLAND_PLAZA_Y,
  standingOut,
} from "@/lib/visualization/building-dimensions"

describe("easeStandingOut", () => {
  it("grows a building in steps, shrinks it again and then forgets it", () => {
    expect(easeStandingOut(null, 7, 1 / 60)).toBe(true)
    expect(standingOut.get(7)).toBeGreaterThan(1)
    expect(standingOut.get(7)).toBeLessThan(HOVERED_SCALE)

    let frames = 1
    while (easeStandingOut(null, 7, 1 / 60)) frames++
    expect(standingOut.get(7)).toBe(HOVERED_SCALE)
    expect(frames).toBeLessThan(20)

    while (easeStandingOut(null, null, 1 / 60));
    expect(standingOut.size).toBe(0)
  })

  it("lands at once when motion is reduced", () => {
    easeStandingOut(null, 7, Infinity)
    expect(standingOut.get(7)).toBe(HOVERED_SCALE)
    standingOut.clear()
  })
})

describe("getRooftopY", () => {
  it("exports ISLAND_PLAZA_Y = 0.1", () => {
    expect(ISLAND_PLAZA_Y).toBe(0.1)
  })

  it("uses the 0.72 minimum height on plain terrain for short files", () => {
    expect(getRooftopY({ lines: 1 }, "plain")).toBeCloseTo(0.72, 5)
    expect(getRooftopY({ lines: 0 }, "plain")).toBeCloseTo(0.72, 5)
  })

  it("adds ISLAND_PLAZA_Y on island terrain styles for short files", () => {
    for (const style of ["seawall", "organic", "plinth"] as const) {
      expect(getRooftopY({ lines: 1 }, style)).toBeCloseTo(ISLAND_PLAZA_Y + 0.72, 5)
    }
  })

  it("matches getBuildingHeight (+ plaza offset on island) for tall files", () => {
    const medium = { lines: 1000 }
    const tall = { lines: 5000 }

    expect(getRooftopY(medium, "plain")).toBeCloseTo(getBuildingHeight(medium), 5)
    expect(getRooftopY(medium, "seawall")).toBeCloseTo(
      ISLAND_PLAZA_Y + getBuildingHeight(medium),
      5,
    )

    expect(getRooftopY(tall, "plain")).toBeCloseTo(getBuildingHeight(tall), 5)
    expect(getRooftopY(tall, "organic")).toBeCloseTo(
      ISLAND_PLAZA_Y + getBuildingHeight(tall),
      5,
    )
    expect(getRooftopY(tall, "plinth")).toBeCloseTo(
      ISLAND_PLAZA_Y + getBuildingHeight(tall),
      5,
    )
  })
})
