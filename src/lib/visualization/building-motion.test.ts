import * as THREE from "three"
import { describe, expect, it } from "vitest"
import { BuildingMotion, createBuildingDepthMaterial, startDelays } from "./building-motion"

const record = (n: number) => new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3)
const at = (x: number, z: number) => ({ position: { x, y: 0, z } })
/** Runs the clock as the scene does, frame after frame, and says for how long it had to. */
const play = (motion: BuildingMotion) => {
  let seconds = 0
  while (motion.moving) {
    motion.advance(1 / 60)
    seconds += 1 / 60
  }
  return seconds
}

describe("how buildings come into place", () => {
  it("lets a new building rise, a known one fly over, and one that keeps its place stand still", () => {
    const motion = new BuildingMotion(false)
    const moves = record(3)
    motion.place(moves, 0, at(4, 4), undefined, 0.5)
    motion.place(moves, 1, at(4, 4), at(1, 9), 0.25)
    expect([...moves.array].slice(0, 6)).toEqual([0, 0, 0.5, -3, 5, 0.25])
    expect(play(motion)).toBeGreaterThan(1)

    const settled = new BuildingMotion(false)
    settled.place(moves, 2, at(4, 4), at(4, 4), 0.5)
    expect(settled.moving).toBe(false)
    expect(moves.getZ(2)).toBeLessThan(-1000)
  })

  it("starts later moves from the time it is now, and does not skip the way when a frame is slow", () => {
    const motion = new BuildingMotion(false)
    const moves = record(1)
    motion.place(moves, 0, at(0, 0), undefined, 0)
    motion.advance(3)
    expect(motion.moving).toBe(true)
    expect(motion.clock.value).toBeLessThan(0.1)
    motion.place(moves, 0, at(0, 0), undefined, 0.2)
    expect(moves.getZ(0)).toBeCloseTo(motion.clock.value + 0.2)
  })

  it("puts everything in its place at once when motion is reduced", () => {
    const motion = new BuildingMotion(true)
    const moves = record(1)
    motion.place(moves, 0, at(0, 0), undefined, 0.5)
    expect(motion.moving).toBe(false)
    expect(moves.getZ(0)).toBeLessThan(-1000)
  })

  it("runs a wave from the middle of the city to its edge", () => {
    const wave = startDelays([at(50, 50), at(0, 50), at(100, 50), at(50, 0), at(50, 100)], true)
    expect(wave(0, 0)).toBeLessThan(wave(1, 1))
    expect(wave(2, 2)).toBeLessThanOrEqual(1.6)
  })

  it("lets buildings that already stand leave at once", () => {
    const files = [at(50, 50), at(0, 50), at(100, 50)]
    expect(startDelays(files, true, true)(0, 0)).toBeLessThan(startDelays(files, true)(0, 0))
  })

  it("does not keep a part that was just loaded waiting", () => {
    const part = startDelays([], false)
    expect(part(0, 0)).toBe(0)
    expect(part(5000, 5000)).toBeLessThan(0.5)
  })

  it("moves the shadow with the building", () => {
    const material = createBuildingDepthMaterial({ value: 0 })
    const shader = { uniforms: {}, vertexShader: "#include <common>\n#include <begin_vertex>" }
    material.onBeforeCompile(shader as never, null as never)
    expect(shader.vertexShader).toContain("aMove")
    expect(shader.uniforms).toHaveProperty("uCcNow")
  })
})
