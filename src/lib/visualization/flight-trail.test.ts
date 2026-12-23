import { describe, expect, it } from "vitest"
import { AgentWalker } from "./agent-motion"
import { trailPath } from "./flight-trail"

describe("the trail of a flight", () => {
  it("grows behind the agent, burns out after the landing and starts anew", () => {
    const walker = new AgentWalker([{ seq: 1, path: "a.ts", kind: "read" }])
    const step = (seconds: number) => {
      for (let t = 0; t < seconds; t += 0.02) walker.step(0.02, () => 1)
    }
    step(1.5)
    expect(walker.trail).toEqual({ tail: 1, head: 1 })
    walker.follow([{ seq: 2, path: "b.ts", kind: "read" }])
    step(0.7)
    expect(walker.phase).toBe("travel")
    expect(walker.trail.tail).toBe(0)
    expect(walker.trail.head).toBeGreaterThan(0.2)
    expect(walker.trail.head).toBeLessThan(1)
    step(1.1)
    expect(walker.phase).toBe("work")
    expect(walker.trail.tail).toBeGreaterThan(0)
    expect(walker.trail).toMatchObject({ head: 1 })
    step(1.2)
    expect(walker.trail).toEqual({ tail: 1, head: 1 })
  })

  it("stays dark for people who ask for less motion", () => {
    const walker = new AgentWalker([{ seq: 1, path: "a.ts", kind: "read" }], true)
    walker.follow([{ seq: 2, path: "b.ts", kind: "read" }])
    walker.step(0.02, () => 1)
    expect(walker.trail.tail).toBe(1)
  })

  it("is a point where it began and as wide as asked for behind the agent", () => {
    const path = trailPath((part) => ({ x: part * 100, y: 0 }), { tail: 0, head: 0.5 }, 8)
    const points = path.slice(1, -1).split("L").map((point) => point.split(" ").map(Number))
    expect(points[0]).toEqual([0, 0])
    expect(points.at(-1)).toEqual([0, 0])
    const ahead = points.filter(([x]) => x === 50).map(([, y]) => y)
    expect(ahead).toEqual([4, -4])
  })
})
