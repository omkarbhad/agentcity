import { describe, expect, it } from "vitest"
import {
  DISTRICT_COLORS,
  buildIslandFolderColorMap,
  colorDistanceSq,
  getFolderPaletteColor,
  getInternalFolderKey,
  recolorSnapshot,
} from "./district-colors"

type Snapshot = Parameters<typeof buildIslandFolderColorMap>[0]

/** Reference copy of buildIslandFolderColorMap before the performance fix. */
function referenceColorMap(snapshot: Snapshot): Map<string, string> {
  const map = new Map<string, string>()
  const foldersByDistrict = new Map<string, Map<string, { count: number; sumX: number; sumZ: number; posCount: number }>>()
  for (const f of snapshot.files) {
    let inner = foldersByDistrict.get(f.district)
    if (!inner) {
      inner = new Map()
      foldersByDistrict.set(f.district, inner)
    }
    const key = getInternalFolderKey(f)
    let entry = inner.get(key)
    if (!entry) {
      entry = { count: 0, sumX: 0, sumZ: 0, posCount: 0 }
      inner.set(key, entry)
    }
    entry.count++
    if (f.position) {
      entry.sumX += f.position.x
      entry.sumZ += f.position.z
      entry.posCount++
    }
  }
  const globalUsedCounts = new Map<string, number>()
  snapshot.districts.forEach((district, dIdx) => {
    const inner = foldersByDistrict.get(district.name)
    if (!inner || inner.size === 0) return
    const sortedFolders = Array.from(inner.entries())
      .map(([folderKey, stats]) => ({
        folderKey,
        count: stats.count,
        cx: stats.posCount > 0 ? stats.sumX / stats.posCount : 0,
        cz: stats.posCount > 0 ? stats.sumZ / stats.posCount : 0,
      }))
      .sort((a, b) => (b.count !== a.count ? b.count - a.count : a.folderKey.localeCompare(b.folderKey)))
    const usedOnIsland = new Set<string>()
    const assignedOnIsland: { cx: number; cz: number; color: string }[] = []
    const candidateCount = Math.max(DISTRICT_COLORS.length + 48, sortedFolders.length * 2 + 24)
    sortedFolders.forEach((folder, k) => {
      let chosen: string
      if (k === 0) {
        chosen = getFolderPaletteColor(dIdx)
      } else {
        const nearestNeighbors = assignedOnIsland
          .map((item) => ({ color: item.color, distSq: (item.cx - folder.cx) ** 2 + (item.cz - folder.cz) ** 2 }))
          .sort((a, b) => a.distSq - b.distSq)
          .slice(0, 6)
        let bestCandidate = ""
        let bestScore = -Infinity
        for (let ci = 0; ci < candidateCount; ci++) {
          const cand = getFolderPaletteColor(ci)
          const candLow = cand.toLowerCase()
          if (usedOnIsland.has(candLow)) continue
          let minNeighborDist = Infinity
          nearestNeighbors.forEach((nb, nIdx) => {
            const weight = nIdx < 2 ? 1.0 : 1.12
            const d = colorDistanceSq(cand, nb.color) * weight
            if (d < minNeighborDist) minNeighborDist = d
          })
          if (!Number.isFinite(minNeighborDist)) minNeighborDist = 10
          const score = minNeighborDist - 0.35 * (globalUsedCounts.get(candLow) ?? 0)
          if (score > bestScore) {
            bestScore = score
            bestCandidate = cand
          }
        }
        chosen = bestCandidate || getFolderPaletteColor(k + snapshot.districts.length)
      }
      const low = chosen.toLowerCase()
      usedOnIsland.add(low)
      globalUsedCounts.set(low, (globalUsedCounts.get(low) ?? 0) + 1)
      assignedOnIsland.push({ cx: folder.cx, cz: folder.cz, color: chosen })
      map.set(`${district.name}::${folder.folderKey}`, chosen)
    })
  })
  return map
}

function seeded(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 2 ** 32
  }
}

/** One district with `bigFolders` folders, three small districts, an empty district, duplicate centroids and position-less files. */
function makeSnapshot(bigFolders: number, seed = 7) {
  const rand = seeded(seed)
  const files: Snapshot["files"] = []
  for (let i = 0; i < bigFolders; i++) {
    const count = 1 + Math.floor(rand() * 4)
    // every 10th folder shares a centroid with the previous one, to exercise equal-distance ties
    const cx = i % 10 === 0 && i > 0 ? Math.floor((i - 1) / 3) : Math.floor(rand() * 400)
    const cz = i % 10 === 0 && i > 0 ? Math.floor((i - 1) / 7) : Math.floor(rand() * 400)
    for (let j = 0; j < count; j++) {
      files.push({ path: `core/pkg${i}/file${j}.ts`, district: "core", position: { x: cx, z: cz } })
    }
  }
  for (const d of ["ui", "docs", "scripts"]) {
    for (let i = 0; i < 12; i++) {
      files.push({ path: `${d}/sub${i % 4}/f${i}.ts`, district: d, position: { x: rand() * 50, z: rand() * 50 } })
    }
  }
  files.push({ path: "scripts/loose/no-position.ts", district: "scripts" })
  files.push({ path: "README.md", district: "core", position: { x: 0, z: 0 } })
  const districts = ["core", "ui", "empty", "docs", "scripts"].map((name, i) => ({ name, color: DISTRICT_COLORS[i] }))
  return { districts, files }
}

describe("buildIslandFolderColorMap", () => {
  it("assigns exactly the same colors as the previous algorithm", () => {
    const snapshot = makeSnapshot(300)
    expect([...buildIslandFolderColorMap(snapshot)]).toEqual([...referenceColorMap(snapshot)])
  })

  it("matches the reference on a 2,000-folder district and is at least twice as fast", () => {
    const snapshot = makeSnapshot(2000, 11)
    const referenceStart = performance.now()
    const expected = referenceColorMap(snapshot)
    const referenceElapsed = performance.now() - referenceStart
    const start = performance.now()
    const actual = buildIslandFolderColorMap(snapshot)
    const elapsed = performance.now() - start
    expect([...actual]).toEqual([...expected])
    // Compare with the reference, not a fixed time: CI machines vary in speed.
    expect(elapsed).toBeLessThan(referenceElapsed / 2)
    // The reference is the slow original, so it needs more than the 5 s default.
  }, 60_000)

  it("returns the cached map for the same snapshot object", () => {
    const snapshot = makeSnapshot(40)
    expect(buildIslandFolderColorMap(snapshot)).toBe(buildIslandFolderColorMap(snapshot))
  })

  it("stays correct after recolorSnapshot rewrites district colors in place", () => {
    const snapshot = makeSnapshot(40)
    snapshot.districts[0].color = "#00e5ff"
    const before = buildIslandFolderColorMap(snapshot)
    recolorSnapshot(snapshot)
    expect([...buildIslandFolderColorMap(snapshot)]).toEqual([...before])
    expect([...before]).toEqual([...referenceColorMap(snapshot)])
  })
})
