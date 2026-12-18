import { describe, expect, it } from "vitest"
import { buildCentroidMst } from "./road-network"

type Point = { x: number; z: number }

/** Reference copy of the previous inline Prim loop in district-ground.tsx (O(V^3)). */
function naiveMst(points: Point[]): { a: number; b: number; length: number }[] {
  const out: { a: number; b: number; length: number }[] = []
  if (points.length < 2) return out
  const inTree = new Set<number>([0])
  while (inTree.size < points.length) {
    let bestA = -1
    let bestB = -1
    let bestD = Infinity
    for (const a of inTree) {
      for (let b = 0; b < points.length; b++) {
        if (inTree.has(b)) continue
        const d = Math.hypot(points[b].x - points[a].x, points[b].z - points[a].z)
        if (d < bestD) {
          bestD = d
          bestA = a
          bestB = b
        }
      }
    }
    if (bestA === -1 || bestB === -1) break
    inTree.add(bestB)
    out.push({ a: bestA, b: bestB, length: bestD })
  }
  return out
}

function randomPoints(count: number, seed: number, span = 200): Point[] {
  let s = seed >>> 0
  const next = () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 2 ** 32
  }
  return Array.from({ length: count }, () => ({ x: next() * span, z: next() * span }))
}

const edgeKey = (e: { a: number; b: number }) => (e.a < e.b ? `${e.a}-${e.b}` : `${e.b}-${e.a}`)
const totalLength = (edges: { length: number }[]) => edges.reduce((sum, e) => sum + e.length, 0)

describe("buildCentroidMst", () => {
  it.each([1, 2, 3, 4, 5])("matches the naive Prim reference on random set %i", (seed) => {
    const points = randomPoints(300, seed)
    const expected = naiveMst(points)
    const actual = buildCentroidMst(points)
    expect(actual).toHaveLength(points.length - 1)
    expect(actual.map(edgeKey).sort()).toEqual(expected.map(edgeKey).sort())
    expect(totalLength(actual)).toBeCloseTo(totalLength(expected), 9)
  })

  it("joins each edge from a node already in the tree", () => {
    const edges = buildCentroidMst(randomPoints(120, 9))
    const inTree = new Set([0])
    for (const e of edges) {
      expect(inTree.has(e.a)).toBe(true)
      expect(inTree.has(e.b)).toBe(false)
      inTree.add(e.b)
    }
  })

  it("returns no edges for 0 or 1 points", () => {
    expect(buildCentroidMst([])).toEqual([])
    expect(buildCentroidMst([{ x: 3, z: 4 }])).toEqual([])
  })

  it("handles coincident points with V-1 finite edges", () => {
    const points = [
      { x: 1, z: 1 },
      { x: 1, z: 1 },
      { x: 1, z: 1 },
      { x: 5, z: 1 },
    ]
    const edges = buildCentroidMst(points)
    expect(edges).toHaveLength(3)
    for (const e of edges) expect(Number.isFinite(e.length)).toBe(true)
    expect(totalLength(edges)).toBeCloseTo(4, 9)
    expect(edges.map(edgeKey).sort()).toEqual(naiveMst(points).map(edgeKey).sort())
  })

  it("lays out 2,000 centroids in under 500 ms", () => {
    const points = randomPoints(2000, 42, 1000)
    const start = performance.now()
    const edges = buildCentroidMst(points)
    const elapsed = performance.now() - start
    expect(edges).toHaveLength(1999)
    expect(elapsed).toBeLessThan(500)
  })
})
