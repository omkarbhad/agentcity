import { describe, expect, it } from "vitest"
import { sceneFps, slowBelow } from "./scene-fps"

const at = (o: Partial<Parameters<typeof sceneFps>[0]>) =>
  sceneFps({ liveAgents: false, ambient: false, focused: true, idle: false, ...o })

describe("sceneFps", () => {
  it("draws nothing when nothing moves or nobody is looking", () => {
    expect(at({})).toBe(0)
    expect(at({ ambient: true, focused: false })).toBe(0)
    expect(at({ ambient: true, idle: true })).toBe(0)
  })

  it("keeps agents moving behind other windows, at a lower rate", () => {
    expect(at({ liveAgents: true })).toBe(30)
    expect(at({ liveAgents: true, focused: false })).toBe(12)
    expect(at({ liveAgents: true, idle: true })).toBe(12)
  })

  it("does not take a city that rests for a slow computer", () => {
    for (const fps of [at({ ambient: true }), at({ liveAgents: true }), at({ liveAgents: true, idle: true }), at({})]) {
      expect(slowBelow(fps)).toBeLessThanOrEqual(fps)
    }
    expect(slowBelow(20)).toBeGreaterThan(10)
  })
})
