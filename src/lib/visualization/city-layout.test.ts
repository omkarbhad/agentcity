import { describe, expect, it } from "vitest"
import type { CitySnapshot, FileData } from "@/lib/types/city"
import { getFolderAreas, getInternalFolderKey } from "@/lib/district-colors"
import { getCityBounds } from "./city-bounds"
import { applyReadableCityLayout, packBlocks } from "./city-layout"
import { buildIslandPlan, buildRoundedHullContour, MAX_ISLANDS, pointInPolygon } from "./island-geometry"

const file = (path: string, i: number) =>
  ({
    path,
    district: path.includes("/") ? path.split("/")[0] : "(root)",
    lines: 20 + ((i * 137) % 900),
    width: 1 + ((i * 7) % 10) / 9,
    functions: [],
    imports: [],
    importedBy: [],
    position: { x: 0, y: 0, z: 0 },
  }) as unknown as FileData

const folders: [string, number][] = [
  ["packages/core/components", 90],
  ["packages/core/components/menu", 6],
  ["packages/core/components/dialog", 14],
  ["packages/core/actions", 40],
  ["packages/core", 12],
  ["packages/math/src", 22],
  ["packages/math/tests", 5],
  ["docs", 9],
  ["scripts", 3],
  ["", 7],
]
const files = folders.flatMap(([folder, count]) =>
  Array.from({ length: count }, (_, i) => file(folder ? `${folder}/f${i}.ts` : `f${i}.json`, i))
)
const districts = [...new Set(files.map((f) => f.district))].map((name) => ({
  name,
  color: "#000000",
  files: files.filter((f) => f.district === name).map((f) => f.path),
  bounds: { x: 0, z: 0, width: 1, depth: 1 },
}))
const snapshot = { files, districts, stats: { totalLines: 0 } } as unknown as CitySnapshot

interface Box { x0: number; x1: number; z0: number; z1: number }

/** The ground each group of files covers. */
function boxes(city: CitySnapshot, groupOf: (f: FileData) => string): Box[] {
  const found = new Map<string, Box>()
  for (const f of city.files) {
    const half = f.width! / 2
    const box = found.get(groupOf(f)) ?? { x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity }
    box.x0 = Math.min(box.x0, f.position.x - half)
    box.x1 = Math.max(box.x1, f.position.x + half)
    box.z0 = Math.min(box.z0, f.position.z - half)
    box.z1 = Math.max(box.z1, f.position.z + half)
    found.set(groupOf(f), box)
  }
  return [...found.values()]
}

/** The narrowest street between any two of them; negative when they overlap. */
function narrowest(list: Box[]): number {
  let least = Infinity
  list.forEach((a, i) =>
    list.slice(i + 1).forEach((b) => {
      least = Math.min(least, Math.max(b.x0 - a.x1, a.x0 - b.x1, b.z0 - a.z1, a.z0 - b.z1))
    })
  )
  return least
}

describe("applyReadableCityLayout", () => {
  const areaOf = getFolderAreas(snapshot)

  for (const layout of ["archipelago", "single"] as const) {
    it(`keeps files, folders and parts together with wider streets between larger units (${layout})`, () => {
      const city = applyReadableCityLayout(snapshot, layout)
      const buildings = narrowest(boxes(city, (f) => f.path))
      const streets = narrowest(boxes(city, getInternalFolderKey))
      const avenues = narrowest(boxes(city, (f) => `${f.district}:${areaOf.get(getInternalFolderKey(f))}`))
      expect(buildings).toBeGreaterThan(0.3)
      expect(streets).toBeGreaterThan(buildings + 0.5)
      expect(avenues).toBeGreaterThan(streets + 0.5)
    })
  }

  it("keeps every file and reports districts that contain their buildings", () => {
    const city = applyReadableCityLayout(snapshot, "archipelago")
    expect(city.files.map((f) => f.path)).toEqual(files.map((f) => f.path))
    for (const f of city.files) {
      const { bounds } = city.districts.find((d) => d.name === f.district)!
      expect(f.position.x).toBeGreaterThan(bounds.x)
      expect(f.position.x).toBeLessThan(bounds.x + bounds.width)
      expect(f.position.z).toBeGreaterThan(bounds.z)
      expect(f.position.z).toBeLessThan(bounds.z + bounds.depth)
    }
  })
})

it("gives each of many folders an island that touches no other and has a shore all around its deck", () => {
  const many = Array.from({ length: 1600 }, (_, i) => file(`part${i % 7 === 0 ? i % 24 : i % 5}/f${i}.c`, i))
  const names = [...new Set(many.map((f) => f.district))]
  const city = applyReadableCityLayout(
    {
      files: many,
      districts: names.map((name) => ({ name, color: "#000000", files: [], bounds: { x: 0, z: 0, width: 1, depth: 1 } })),
      stats: { totalLines: 0 },
    } as unknown as CitySnapshot,
    "archipelago"
  )
  const { islands } = buildIslandPlan(city, getCityBounds(city.files), "archipelago")
  expect(names.length).toBeGreaterThan(20)
  expect(islands).toHaveLength(names.length)
  for (const { deckContour, outerContour, organicTurfContour } of islands) {
    for (const shore of [outerContour, organicTurfContour]) {
      expect(deckContour.every((p) => pointInPolygon(p.x, p.z, shore))).toBe(true)
    }
  }
  const shores = islands.map(({ deckContour }) => ({
    x0: Math.min(...deckContour.map((p) => p.x)),
    x1: Math.max(...deckContour.map((p) => p.x)),
    z0: Math.min(...deckContour.map((p) => p.z)),
    z1: Math.max(...deckContour.map((p) => p.z)),
  }))
  expect(narrowest(shores)).toBeGreaterThan(4)
})

it("puts the smallest of a thousand folders on the nearest large island", () => {
  const many = Array.from({ length: 2000 }, (_, i) => file(`folder${i % 1000}/f${i}.c`, i))
  const names = [...new Set(many.map((f) => f.district))]
  const city = applyReadableCityLayout(
    {
      files: many,
      districts: names.map((name) => ({ name, color: "#000000", files: [], bounds: { x: 0, z: 0, width: 1, depth: 1 } })),
      stats: { totalLines: 0 },
    } as unknown as CitySnapshot,
    "archipelago"
  )
  const { islands } = buildIslandPlan(city, getCityBounds(city.files), "archipelago")
  expect(islands).toHaveLength(MAX_ISLANDS)
  for (const f of city.files) {
    const { x, z } = f.position
    expect(islands.some((island) => pointInPolygon(x, z, island.deckContour)), f.path).toBe(true)
  }
})

it("keeps the plot of every part of the project on its island", () => {
  const city = applyReadableCityLayout(snapshot, "archipelago")
  const { islands } = buildIslandPlan(city, getCityBounds(city.files), "archipelago")
  const areaOf = getFolderAreas(city)
  for (const f of city.files) {
    const part = city.files.filter((o) => o.district === f.district && areaOf.get(getInternalFolderKey(o)) === areaOf.get(getInternalFolderKey(f)))
    const [plot] = boxes({ ...city, files: part }, () => "")
    const corners = [plot.x0, plot.x1].flatMap((x) => [plot.z0, plot.z1].map((z) => ({ x, z })))
    for (const { x, z } of buildRoundedHullContour(corners, 1.05, 0.5)) {
      expect(islands.some((island) => pointInPolygon(x, z, island.deckContour)), `${f.path} at ${x}, ${z}`).toBe(true)
    }
  }
})

describe("packBlocks", () => {
  it("fills most of a near-square area", () => {
    const blocks = Array.from({ length: 60 }, (_, i) => ({ width: 2 + ((i * 5) % 9), depth: 2 + ((i * 7) % 8), placements: [] }))
    const packed = packBlocks(blocks, 0)
    const used = blocks.reduce((sum, b) => sum + b.width * b.depth, 0)
    expect(used / (packed.width * packed.depth)).toBeGreaterThan(0.8)
    expect(Math.max(packed.width / packed.depth, packed.depth / packed.width)).toBeLessThan(1.6)
  })
})
