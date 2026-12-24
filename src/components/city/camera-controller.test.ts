import { expect, it } from "vitest"
import * as THREE from "three"
import type { CitySnapshot } from "@/lib/types/city"
import { farthestView, getCityBoxes, getOverview } from "./camera-controller"

it("shows the whole city and aims at the ground, however large the city is", () => {
  for (const half of [40, 900]) {
    const box = { minX: -half, maxX: half * 1.4, minZ: -half * 0.7, maxZ: half, height: 40 }
    const camera = new THREE.PerspectiveCamera(50, 1160 / 840, 1, 1e5)
    const { position, target } = getOverview([box], camera, { width: 1160, height: 840 })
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
  const { position, target } = getOverview([box], new THREE.PerspectiveCamera(50, 1500 / 1020, 1, 1e5), { width: 1500, height: 1020 })
  const whole = position.distanceTo(target)
  expect(farthestView(30, whole)).toBeGreaterThan(whole * 1.2)
  // A wide, flat city keeps the room it had
  expect(farthestView(900, 100)).toBe(900 * 1.65)
})

it("comes closer when the tall towers stand in the middle and the corners are empty", () => {
  const district = (name: string, x: number, z: number) => ({ name, bounds: { x, z, width: 20, depth: 20 } })
  const file = (district: string, lines: number) => ({ district, lines, position: { x: 0, y: 0, z: 0 } })
  const snapshot = {
    districts: [district("tall", -10, -10), district("left", -90, -10), district("right", 70, -10)],
    files: [file("tall", 4000), file("left", 10), file("right", 10)],
  } as unknown as CitySnapshot
  const bounds = { minX: -90, maxX: 90, minZ: -10, maxZ: 10, centerX: 0, centerZ: 0, spread: 180, hasFiles: true }
  const boxes = getCityBoxes(snapshot, bounds)
  const [tall, left] = boxes
  expect(boxes).toHaveLength(3)
  expect(tall.height).toBeGreaterThan(left.height)

  const away = (b: typeof boxes) => {
    const { position, target } = getOverview(b, new THREE.PerspectiveCamera(50, 1.5, 1, 1e5), { width: 1500, height: 1000 })
    return position.distanceTo(target)
  }
  const around = { minX: left.minX, maxX: boxes[2].maxX, minZ: left.minZ, maxZ: left.maxZ, height: tall.height }
  expect(away(boxes)).toBeLessThan(away([around]))
  // Nothing to stand on yet: the files' own bounds count
  expect(getCityBoxes({ ...snapshot, districts: [] }, bounds)).toHaveLength(1)
})
