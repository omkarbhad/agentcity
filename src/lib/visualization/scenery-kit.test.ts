import { describe, expect, it } from "vitest"
import * as THREE from "three"
import { SceneryKit } from "./scenery-kit"

const box = (geometry: THREE.BufferGeometry | null) => {
  geometry!.computeBoundingBox()
  return geometry!.boundingBox!
}

describe("SceneryKit", () => {
  it("merges every solid into one mesh", () => {
    const kit = new SceneryKit()
    kit.solid("box", "#ffffff", [0, 0, 0], [1, 1, 1]).solid("cone", "#ffffff", [5, 0, 0], [1, 2, 1])
    const { solids, lights, pools } = kit.build()
    expect(box(solids).min.x).toBeCloseTo(-0.5)
    expect(box(solids).max.x).toBeGreaterThan(5)
    expect(lights).toBeNull()
    expect(pools).toBeNull()
  })

  it("stands solids on the given height, with the given size", () => {
    const kit = new SceneryKit()
    kit.solid("post", "#ffffff", [0, 2, 0], [1, 3, 1])
    const b = box(kit.build().solids)
    expect(b.min.y).toBeCloseTo(2)
    expect(b.max.y).toBeCloseTo(5)
  })

  it("places solids relative to the current spot", () => {
    const kit = new SceneryKit()
    kit.at(10, 0, 20, Math.PI / 2).solid("box", "#ffffff", [3, 0, 0], [1, 1, 1])
    const center = box(kit.build().solids).getCenter(new THREE.Vector3())
    expect(center.x).toBeCloseTo(10)
    expect(center.z).toBeCloseTo(17)
  })

  it("turns and scales a whole prop around its spot", () => {
    const kit = new SceneryKit()
    kit.at(0, 1, 0, Math.PI / 2, 2).solid("box", "#ffffff", [0, 1, 3], [1, 1, 1])
    const b = box(kit.build().solids)
    expect(b.min.y).toBeCloseTo(3)
    expect(b.max.y).toBeCloseTo(5)
    expect(b.getCenter(new THREE.Vector3()).x).toBeCloseTo(6)
  })

  it("points a hull towards +z", () => {
    const kit = new SceneryKit()
    kit.solid("hull", "#ffffff", [0, 0, 0], [1, 1, 3])
    const at = kit.build().solids!.getAttribute("position")
    const widthAt = (z: number) => {
      const xs = Array.from({ length: at.count }, (_, i) => i).filter((i) => Math.abs(at.getZ(i) - z) < 1e-3)
      return Math.max(...xs.map((i) => at.getX(i))) - Math.min(...xs.map((i) => at.getX(i)))
    }
    expect(widthAt(1.5)).toBeCloseTo(0)
    expect(widthAt(-1.5)).toBeGreaterThan(0.8)
  })

  it("leaves out undersides, which nobody sees", () => {
    const kit = new SceneryKit()
    kit.solid("box", "#ffffff", [0, 0, 0], [1, 1, 1])
    expect(kit.build().solids!.getAttribute("position").count).toBe(5 * 2 * 3)
  })

  it("shades solids towards the ground but keeps lights even", () => {
    const kit = new SceneryKit()
    kit.solid("box", "#ffffff", [0, 0, 0], [1, 1, 1]).light("box", "#ffffff", [0, 0, 0], [1, 1, 1])
    const { solids, lights } = kit.build()
    expect(Math.min(...solids!.getAttribute("color").array)).toBeLessThan(0.8)
    expect(Math.min(...lights!.getAttribute("color").array)).toBe(1)
  })

  it("lays pools flat with texture corners", () => {
    const kit = new SceneryKit()
    kit.pool("#ffffff", [1, 0.1, 2], 4, 4, 0.5)
    const pools = kit.build().pools
    expect(box(pools).min.toArray()).toEqual([-1, expect.closeTo(0.1), 0])
    expect(pools!.getAttribute("uv").count).toBe(6)
    expect(pools!.getAttribute("color").getW(0)).toBe(0.5)
  })
})
