import { describe, expect, it } from "vitest"
import * as THREE from "three"
import { buildFolderColorMap } from "@/lib/district-colors"
import { getBuildingWidth } from "./building-dimensions"
import { pointInPolygon } from "./island-geometry"
import { buildPlots, findParks, type GroundFile } from "./neighborhoods"

const file = (path: string, x: number, z: number): GroundFile => ({
  path,
  district: path.split("/")[0],
  position: { x, z },
  width: 1.2,
  functions: [],
})

const square = (half: number, x = 0, z = 0) => [
  { x: x - half, z: z - half },
  { x: x - half, z: z + half },
  { x: x + half, z: z + half },
  { x: x + half, z: z - half },
]

describe("findParks", () => {
  const deck = square(20)
  const files = Array.from({ length: 60 }, (_, i) => file(`src/f${i}.ts`, -18 + (i % 10) * 2, -18 + Math.floor(i / 10) * 2))
  const parks = findParks(files, [deck])

  it("puts them on open ground: off every building and well inside the deck", () => {
    expect(parks.length).toBeGreaterThan(0)
    for (const park of parks) {
      for (const f of files) {
        const gap = Math.hypot(park.x - f.position.x, park.z - f.position.z) - park.r
        expect(gap).toBeGreaterThan(getBuildingWidth(f) / 2)
      }
      for (let turn = 0; turn < 8; turn++) {
        const angle = (turn * Math.PI) / 4
        expect(pointInPolygon(park.x + Math.cos(angle) * park.r, park.z + Math.sin(angle) * park.r, deck)).toBe(true)
      }
    }
  })

  it("keeps them few and apart, so they stay landmarks", () => {
    const many = findParks([], [square(200)])
    expect(many.length).toBeLessThanOrEqual(16)
    many.forEach((a, i) => many.slice(i + 1).forEach((b) => expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeGreaterThan(a.r + b.r + 8)))
  })

  it("leaves a city without open ground alone", () => {
    expect(findParks([file("a.ts", 0, 0)], [square(2)])).toEqual([])
  })
})

describe("buildPlots", () => {
  it("lays the colour of its folder under every file", () => {
    const files = [file("src/a/1.ts", 0, 0), file("src/a/2.ts", 2, 0), file("src/b/1.ts", 10, 0), file("docs/1.md", 0, 12)]
    const snapshot = { files }
    const colors = buildFolderColorMap(snapshot)
    const plots = buildPlots(snapshot)!
    const position = plots.getAttribute("position")
    const tint = plots.getAttribute("aTint")
    for (const [folder, x, z] of [["src/a", 1, 0], ["src/b", 10, 0], ["docs", 0, 12]] as const) {
      const wanted = new THREE.Color(colors.get(folder)!)
      let found = 0
      for (let i = 0; i < position.count; i++) {
        if (Math.hypot(position.getX(i) - x, position.getZ(i) - z) > 3) continue
        if (Math.abs(tint.getX(i) - wanted.r) + Math.abs(tint.getY(i) - wanted.g) + Math.abs(tint.getZ(i) - wanted.b) < 1e-4) found++
      }
      expect(found).toBeGreaterThan(8)
    }
  })

  it("has nothing to draw without files", () => {
    expect(buildPlots({ files: [] })).toBeNull()
  })
})
