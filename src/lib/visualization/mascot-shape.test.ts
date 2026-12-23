import * as THREE from "three"
import { describe, expect, it } from "vitest"
import { CHARACTERS } from "./mascot-characters"
import { MASCOT_IDS, mascotFor, type MascotLayer } from "./mascots"
import { mascotGeometry } from "./mascot-shape"

const disc = (radius: number, extra: Partial<MascotLayer> = {}): MascotLayer => ({
  outline: Array.from({ length: 16 }, (_, i) => {
    const turn = (i / 16) * Math.PI * 2
    return [Math.sin(turn) * radius, 6 + Math.cos(turn) * radius, 99] as const
  }),
  colors: ["#ffffff", "#808080"],
  ...extra,
})

function read(layers: readonly MascotLayer[]) {
  const geometry = mascotGeometry({ layers })
  const [position, normal, tone] = ["position", "normal", "tone"].map((name) => geometry.getAttribute(name))
  const at = (i: number) => new THREE.Vector3().fromBufferAttribute(position, i)
  return { geometry, position, normal, tone, at, index: [...geometry.getIndex()!.array] }
}

describe("mascotGeometry", () => {
  it("blows a circle up to a smooth round cushion", () => {
    const { geometry, position, at } = read([disc(5)])
    geometry.computeBoundingBox()
    const { min, max } = geometry.boundingBox!
    expect(max.x).toBeCloseTo(-min.x, 1)
    expect(max.z).toBeGreaterThan(2.6)
    expect(min.z).toBeGreaterThan(-max.z)
    const middle = new THREE.Vector3(0, 6, 0)
    for (let i = 0; i < position.count; i++) {
      const point = at(i).sub(middle)
      const reach = Math.hypot(point.x, point.y) / max.x
      if (point.z > 0) expect(point.z).toBeCloseTo(max.z * Math.sqrt(Math.max(0, 1 - reach * reach)), 0)
    }
  })

  it("winds every face outwards, the way its light says", () => {
    const { at, normal, index } = read([disc(5)])
    for (let i = 0; i < index.length; i += 3) {
      const triangle = new THREE.Triangle(at(index[i]), at(index[i + 1]), at(index[i + 2]))
      if (triangle.getArea() < 1e-4) continue
      const facing = new THREE.Vector3().fromBufferAttribute(normal, index[i])
      expect(triangle.getNormal(new THREE.Vector3()).dot(facing)).toBeGreaterThan(0)
    }
  })

  it("lays a layer on the one below, raised or sunk", () => {
    const deepest = (lift: number) => {
      const { position, tone, at } = read([disc(5), disc(2.5, { lift })])
      const own = Array.from({ length: position.count }, (_, i) => i).filter((i) => tone.getY(i) === 1)
      return at(own.reduce((a, b) => (at(a).setZ(0).distanceTo(new THREE.Vector3(0, 6, 0)) < at(b).setZ(0).distanceTo(new THREE.Vector3(0, 6, 0)) ? a : b))).z
    }
    expect(deepest(0.5) - deepest(-0.5)).toBeCloseTo(1, 1)
  })

  it.each([...MASCOT_IDS, "someone-else", ...CHARACTERS.map(({ id }) => id)])("gives %s sound numbers inside its own box", (id) => {
    const mascot = mascotFor(id, { color: "#3355ff", icon: id })
    const { geometry, position, normal, tone, index } = read(mascot.layers)
    for (const { array } of [position, normal, tone]) expect(array.every(Number.isFinite)).toBe(true)
    expect(Math.max(...index)).toBeLessThan(position.count)
    geometry.computeBoundingBox()
    const { min, max } = geometry.boundingBox!
    expect(max.x).toBeLessThanOrEqual(mascot.width / 2 + 0.01)
    expect(max.y).toBeLessThanOrEqual(mascot.height + 0.01)
    expect(min.y).toBeGreaterThan(-1)
  })

  it("makes the solid of a face once", () => {
    const { layers } = mascotFor("claude")
    expect(mascotGeometry({ layers })).toBe(mascotGeometry(mascotFor("claude", { color: "#3e7fff" })))
    expect(mascotGeometry(mascotFor("mine", { color: "#123456" }))).toBe(mascotGeometry(mascotFor("mine", { color: "#123456" })))
  })
})
