import { expect, it } from "vitest"
import * as THREE from "three"
import { farthestView, getOverview } from "./camera-controller"

it("shows the whole city and aims at the ground, however large the city is", () => {
  for (const half of [40, 900]) {
    const box = { minX: -half, maxX: half * 1.4, minZ: -half * 0.7, maxZ: half, height: 40 }
    const camera = new THREE.PerspectiveCamera(50, 1160 / 840, 1, 1e5)
    const { position, target } = getOverview(box, camera, { width: 1160, height: 840 })
    expect(target.y).toBeCloseTo(0)

    camera.position.copy(position)
    camera.lookAt(target)
    camera.updateMatrixWorld()
    for (const x of [box.minX, box.maxX]) {
      for (const z of [box.minZ, box.maxZ]) {
        const corner = new THREE.Vector3(x, 0, z).project(camera)
        expect(Math.abs(corner.x)).toBeLessThan(1)
        expect(Math.abs(corner.y)).toBeLessThan(1)
      }
    }
  }
})

it("lets the camera back off far enough to see a small city with a very tall tower", () => {
  const box = { minX: -15, maxX: 15, minZ: -15, maxZ: 15, height: 40 }
  const { position, target } = getOverview(box, new THREE.PerspectiveCamera(50, 1500 / 1020, 1, 1e5), { width: 1500, height: 1020 })
  const whole = position.distanceTo(target)
  expect(farthestView(30, whole)).toBeGreaterThan(whole * 1.2)
  // A wide, flat city keeps the room it had
  expect(farthestView(900, 100)).toBe(900 * 1.65)
})
