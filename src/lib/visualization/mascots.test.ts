import { describe, expect, it } from "vitest"
import { CHARACTERS, MASCOT_COLORS } from "./mascot-characters"
import { AgentWalker } from "./agent-motion"
import type { WorkerAction } from "./agent-status"
import { MASCOT_BOX, MASCOT_IDS, mascotFor, outlinePath, outlinePoints, tone } from "./mascots"
import { followPose, mascotPose, mascotSparks, SPARK_COUNT, walkerPose } from "./mascot-pose"

const ACTIONS: WorkerAction[] = ["idle", "think", "read", "edit", "command", "subagent", "ask", "celebrate", "error", "move"]

describe("mascots", () => {
  it.each([...MASCOT_IDS, "someone-else", ...CHARACTERS.map(({ id }) => id)])("%s is a face with two eyes that fits the shared box", (id) => {
    const { layers, eyes, width, height } = mascotFor(id, { color: "#ff0000", icon: id })
    expect(layers[0].lift).toBeUndefined()
    expect(width).toBeLessThanOrEqual(MASCOT_BOX.width)
    expect(height).toBeLessThanOrEqual(MASCOT_BOX.height)
    expect(eyes.x + eyes.width / 2).toBeLessThan(width / 2)
    expect(eyes.y + eyes.height / 2).toBeLessThan(height)
    for (const color of [eyes.color, ...layers.flatMap(({ colors }) => colors)]) expect(color).toMatch(/^#[0-9a-f]{6}$/)
  })

  it("draws an unknown agent as a robot in the agent's colour", () => {
    expect(mascotFor("my-agent", { color: "#123456" }).layers.flatMap(({ colors }) => colors)).toContain("#123456")
  })

  it("gives any agent one of our own faces, in the colour that was picked", () => {
    for (const { id, outline } of CHARACTERS) {
      for (const { value, shades } of MASCOT_COLORS) {
        const [face] = mascotFor("claude", { icon: id, color: value }).layers
        expect(face.outline).toBe(outline)
        expect(face.colors).toEqual(shades)
      }
    }
  })

  it("colours an agent's own face without touching its dark parts or its shape", () => {
    const own = mascotFor("opencode")
    const blue = mascotFor("opencode", { icon: "robot", color: "#3e7fff" })
    expect(blue.layers.map(({ outline }) => outline)).toEqual(own.layers.map(({ outline }) => outline))
    expect(blue.layers[0].colors).not.toEqual(own.layers[0].colors)
    expect(blue.layers[1].colors).toEqual(own.layers[1].colors)
  })

  it("shades towards warm white and night blue", () => {
    expect(tone("#808080", 0)).toBe("#808080")
    expect(tone("#808080", 1)).toBe("#fffaee")
    expect(tone("#808080", -1)).toBe("#18143e")
  })

  it("rounds a corner off by its radius", () => {
    const square = [[0, 4, 1], [4, 4, 1], [4, 0, 1], [0, 0, 1]] as const
    expect(outlinePath(square)).toBe("M0 -3Q0 -4 1 -4L3 -4Q4 -4 4 -3L4 -1Q4 0 3 0L1 0Q0 0 0 -1Z")
    const points = outlinePoints(square)
    expect(points[0]).toEqual([0, 3])
    expect(points.every(([x, y]) => Math.hypot(x - 2, y - 2) < 2.5)).toBe(true)
  })
})

describe("mascotPose", () => {
  it.each(ACTIONS)("%s stays close to the face at rest", (action) => {
    for (let t = 0; t < 12; t += 0.07) {
      const pose = mascotPose(action, t)
      expect(pose.hop).toBeGreaterThanOrEqual(0)
      expect(pose.hop).toBeLessThanOrEqual(3.5)
      for (const by of [pose.lookX, pose.lookY]) expect(Math.abs(by)).toBeLessThanOrEqual(1)
      for (const by of [pose.turn, pose.nod]) expect(Math.abs(by)).toBeLessThanOrEqual(0.5)
      expect(Math.abs(pose.squash)).toBeLessThan(0.2)
      expect(Math.abs(pose.tilt)).toBeLessThan(0.2)
    }
  })

  it("shows the work in the face", () => {
    expect(mascotPose("edit", 1).lookY).toBeLessThan(-0.5)
    expect(mascotPose("think", 1).lookY).toBeGreaterThan(0.5)
    expect(mascotPose("celebrate", 1).happy).toBe(1)
    expect(mascotPose("error", 1).smile).toBe(0)
    const along = Array.from({ length: 16 }, (_, i) => mascotPose("read", i * 0.1).lookX)
    expect(Math.min(...along)).toBeLessThan(-0.8)
    expect(Math.max(...along)).toBeGreaterThan(0.6)
  })

  it("leans where it flies and settles when it has landed", () => {
    const walker = new AgentWalker([{ seq: 1, path: "a.ts", kind: "read" }])
    expect(mascotSparks(walker, "idle", 0, { width: 16, height: 12 }, "#ffffff")).toHaveLength(SPARK_COUNT)
    const step = (seconds: number) => {
      for (let t = 0; t < seconds; t += 0.02) walker.step(0.02, () => 1)
    }
    step(1.5)
    const resting = walkerPose(walker, "read", 0, 0)
    walker.follow([{ seq: 2, path: "b.ts", kind: "read" }])
    step(0.7)
    expect(walker.phase).toBe("travel")
    expect(walkerPose(walker, "move", 0, 1)).toMatchObject({ lookX: 1, turn: 0.6 })
    expect(walkerPose(walker, "move", 0, 1).tilt).toBeGreaterThan(0.1)
    expect(walkerPose(walker, "move", 0, -1).tilt).toBeLessThan(-0.1)
    step(2)
    expect(walkerPose(walker, "read", 0, 0)).toEqual(resting)
    expect(mascotSparks(walker, "read", 0, { width: 16, height: 12 }, "#ffffff")).toEqual([])
  })

  it("flows from one action into the next instead of jumping", () => {
    const pose = mascotPose("idle", 0)
    const target = { ...pose, turn: 1 }
    followPose(pose, target, 0.016)
    expect(pose.turn).toBeGreaterThan(0)
    expect(pose.turn).toBeLessThan(1)
    for (let i = 0; i < 60; i++) followPose(pose, target, 0.016)
    expect(pose.turn).toBeCloseTo(1)
  })

  it("blinks now and then", () => {
    const open = Array.from({ length: 100 }, (_, i) => mascotPose("idle", i * 0.05).open)
    expect(new Set(open)).toEqual(new Set([1, 0.05]))
  })
})
