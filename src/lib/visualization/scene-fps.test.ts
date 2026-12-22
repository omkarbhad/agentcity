import { describe, expect, it } from "vitest"
import { sceneFps } from "./scene-fps"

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
})
