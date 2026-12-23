import { describe, expect, it } from "vitest"
import { MAX_TILE_FILES, tileFiles } from "./building-tiles"

const city = (count: number, columns: number) =>
  Array.from({ length: count }, (_, i) => ({ position: { x: (i * 7919) % columns, z: Math.floor(i / columns) } }))

describe("tileFiles", () => {
  it("keeps a normal city in one piece", () => {
    const { tileOf, tiles } = tileFiles(city(MAX_TILE_FILES, 50))
    expect(tiles).toBe(1)
    expect(new Set(tileOf)).toEqual(new Set([0]))
  })

  it("cuts a huge city into full, compact neighbourhoods that do not overlap", () => {
    const files = city(40_000, 200)
    const { tileOf, tiles } = tileFiles(files)
    const boxes = Array.from({ length: tiles }, () => ({ n: 0, x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity }))
    files.forEach(({ position: { x, z } }, i) => {
      const box = boxes[tileOf[i]]
      box.n++
      box.x0 = Math.min(box.x0, x)
      box.x1 = Math.max(box.x1, x)
      box.z0 = Math.min(box.z0, z)
      box.z1 = Math.max(box.z1, z)
    })
    for (const { n, x0, x1, z0, z1 } of boxes) {
      expect(n).toBeGreaterThan(MAX_TILE_FILES / 2 - 1)
      expect(n).toBeLessThanOrEqual(MAX_TILE_FILES)
      expect(Math.max((x1 - x0) / (z1 - z0), (z1 - z0) / (x1 - x0))).toBeLessThan(2.5)
    }
    const covered = boxes.reduce((sum, b) => sum + (b.x1 - b.x0) * (b.z1 - b.z0), 0)
    expect(covered).toBeLessThan(200 * 200 * 1.05)
  })
})
