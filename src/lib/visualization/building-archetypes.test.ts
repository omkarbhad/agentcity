import { describe, expect, it } from "vitest"
import * as THREE from "three"
import { createArchetypeGeometries, createFarGeometries, createTwoTierGeometry } from "./building-archetypes"

const geometries = [...createArchetypeGeometries(1), ...createFarGeometries(), createTwoTierGeometry(1).geometry]
const WALL = 0
const LOBBY = 2
const ROOF = 3

/** Calls back with the corners of every triangle. */
function eachTriangle(geometry: THREE.BufferGeometry, visit: (first: number, corners: THREE.Vector3[]) => void) {
  const position = geometry.getAttribute("position")
  for (let i = 0; i < position.count; i += 3) {
    visit(i, [0, 1, 2].map((k) => new THREE.Vector3().fromBufferAttribute(position, i + k)))
  }
}

describe("building shapes", () => {
  it("fill the unit box they are scaled from, so height and width stay true to the file", () => {
    for (const geometry of geometries) {
      const { min, max } = geometry.boundingBox!
      expect(min.y).toBeCloseTo(-0.5)
      expect(max.y).toBeCloseTo(0.5, 1)
      expect(Math.max(-min.x, -min.z, max.x, max.z)).toBeLessThanOrEqual(0.5)
    }
  })

  it("face outwards", () => {
    for (const geometry of geometries) {
      const normal = geometry.getAttribute("normal")
      eachTriangle(geometry, (first, [a, b, c]) => {
        const face = b.clone().sub(a).cross(c.clone().sub(a)).normalize()
        for (let k = 0; k < 3; k++) {
          const given = new THREE.Vector3().fromBufferAttribute(normal, first + k)
          expect(face.dot(given)).toBeGreaterThan(0.9)
        }
      })
    }
  })

  it("tell the shader where on its wall or roof each corner sits", () => {
    for (const geometry of geometries) {
      const part = geometry.getAttribute("aPart")
      const face = geometry.getAttribute("aFace")
      eachTriangle(geometry, (first, corners) => {
        corners.forEach((_, k) => {
          const i = first + k
          if (part.getX(i) === WALL || part.getX(i) === LOBBY) {
            // Measured from its middle, so windows sit symmetrically
            expect(Math.abs(face.getX(i))).toBeLessThanOrEqual(face.getY(i) + 1e-6)
            expect([0, 1]).toContain(face.getW(i))
          } else if (part.getX(i) === ROOF) {
            expect(face.getX(i)).toBeLessThanOrEqual(1)
          }
        })
      })
    }
  })

  it("take far fewer triangles from far away", () => {
    const near = createArchetypeGeometries(1)
    createFarGeometries().forEach((far, i) => {
      expect(far.getAttribute("position").count).toBeLessThan(near[i].getAttribute("position").count / 3)
    })
  })

  it("keep the two tiers in two equal halves, the body first", () => {
    const { geometry, ledge } = createTwoTierGeometry(1)
    const position = geometry.getAttribute("position")
    const half = position.count / 2
    for (let i = 0; i < position.count; i++) {
      if (i < half) expect(position.getY(i)).toBeLessThanOrEqual(ledge + 1e-6)
      else expect(position.getY(i)).toBeGreaterThanOrEqual(ledge - 1e-6)
    }
  })
})
