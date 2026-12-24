import { describe, expect, it } from "vitest"
import { twoFingers, type Finger } from "./two-fingers"

const at = (x: number, y: number): Finger => ({ x, y })

/** Moves the fingers in steps and adds up what the gesture says. */
function play(from: Finger[], step: (t: number) => Finger[]) {
  const gesture = twoFingers(from)
  const sum = { twist: 0, x: 0, y: 0, zoom: 1 }
  for (let i = 1; i <= 20; i++) {
    const change = gesture(step(i / 20))
    sum.twist += change.twist
    sum.x += change.x
    sum.y += change.y
    sum.zoom *= change.zoom
  }
  return sum
}

describe("twoFingers", () => {
  it("turns with a twist, also around a finger that stays still", () => {
    const turn = play([at(100, 100), at(200, 100)], (t) => [at(100, 100), at(100 + 100 * Math.cos(t), 100 + 100 * Math.sin(t))])
    expect(turn.twist).toBeGreaterThan(0.75)
    expect(turn.x).toBe(0)
    expect(turn.y).toBe(0)
    expect(turn.zoom).toBeCloseTo(1)
  })

  it("follows a twist past the left side without a jump", () => {
    const turn = play([at(200, 100), at(100, 101)], (t) => [at(150 + 50 * Math.cos(t), 100 + 50 * Math.sin(t)), at(150 - 50 * Math.cos(t), 100 - 50 * Math.sin(t))])
    expect(turn.twist).toBeGreaterThan(0.7)
    expect(turn.twist).toBeLessThan(1.1)
  })

  it("slides without a twist", () => {
    const slide = play([at(100, 100), at(200, 100)], (t) => [at(100 + 80 * t, 100 + 40 * t), at(200 + 80 * t, 100 + 40 * t)])
    expect(slide.twist).toBe(0)
    expect(slide.x).toBeGreaterThan(60)
    expect(slide.y).toBeGreaterThan(30)
  })

  it("goes from a twist to a slide while the fingers stay down", () => {
    const both = play([at(100, 100), at(200, 100)], (t) => {
      const turn = Math.min(t, 0.5) * 2
      const slid = Math.max(0, t - 0.5) * 300
      return [at(150 - 50 * Math.cos(turn) + slid, 100 - 50 * Math.sin(turn)), at(150 + 50 * Math.cos(turn) + slid, 100 + 50 * Math.sin(turn))]
    })
    expect(both.twist).toBeGreaterThan(0.75)
    expect(both.x).toBeGreaterThan(100)
  })

  it("zooms with a pinch and does nothing else", () => {
    const pinch = play([at(100, 100), at(200, 100)], (t) => [at(100 - 50 * t, 100), at(200 + 50 * t, 100)])
    expect(pinch.zoom).toBeCloseTo(0.5)
    expect(pinch).toMatchObject({ twist: 0, x: 0, y: 0 })
  })
})
