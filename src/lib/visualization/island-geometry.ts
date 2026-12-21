import * as THREE from "three"
import type { CitySnapshot, DistrictData, SubDistrictData } from "@/lib/types/city"
import type { CityBounds } from "@/lib/visualization/city-bounds"
import type { IslandLayout } from "@/lib/settings"

export interface Point2D {
  x: number
  z: number
}

interface Rect2D {
  x: number
  z: number
  width: number
  depth: number
  name?: string
}

export interface IslandPolygon {
  id: number
  name: string
  districtNames: string[]
  center: Point2D
  /** Tight rounded contour directly beneath buildings/districts (y = 0). */
  deckContour: Point2D[]
  /** Outer architectural contour (promenade / seawall / plinth rim). */
  outerContour: Point2D[]
  /** Organic wavy turf contour for Coastal mode. */
  organicTurfContour: Point2D[]
  /** Wider organic sandy/submerged shore contour for Coastal mode. */
  organicBeachContour: Point2D[]
  margin: number
  radius: number
}

export interface BridgeSpan {
  start: Point2D
  end: Point2D
  length: number
  angle: number
  width: number
  /** Number of cross-island code imports routed across this bridge (0 = structural causeway). */
  dependencyCount: number
}

export interface SdfBounds {
  minX: number
  minZ: number
  sizeX: number
  sizeZ: number
  maxDist: number
}

export interface IslandPlan {
  islands: IslandPolygon[]
  bridges: BridgeSpan[]
  sdfBounds: SdfBounds
  spread: number
}

/** Deterministic pseudo-random in [0, 1) from integer seed. */
function seeded(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123
  return s - Math.floor(s)
}

/** Signed area in (x, -z) space: > 0 means CCW when viewed from +Y. */
function signedAreaCCWFromAbove(pts: Point2D[]): number {
  let area = 0
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]
    const b = pts[(i + 1) % pts.length]
    area += a.x * -b.z - b.x * -a.z
  }
  return area * 0.5
}

/** Ensure polygon is ordered CCW when viewed from +Y. */
function ensureCCWFromAbove(pts: Point2D[]): Point2D[] {
  if (pts.length < 3) return pts
  return signedAreaCCWFromAbove(pts) < 0 ? [...pts].reverse() : pts
}

/**
 * Andrew's monotone chain convex hull in (x, -z) plane.
 * Returns points ordered CCW when viewed from +Y.
 */
function convexHull(points: Point2D[]): Point2D[] {
  if (points.length <= 3) return ensureCCWFromAbove(points)
  const sorted = [...points].sort((a, b) => (a.x !== b.x ? a.x - b.x : -a.z - -b.z))

  const cross = (o: Point2D, a: Point2D, b: Point2D) =>
    (a.x - o.x) * (-b.z - -o.z) - (-a.z - -o.z) * (b.x - o.x)

  const lower: Point2D[] = []
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop()
    }
    lower.push(p)
  }

  const upper: Point2D[] = []
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i]
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop()
    }
    upper.push(p)
  }

  lower.pop()
  upper.pop()
  return ensureCCWFromAbove([...lower, ...upper])
}

/** Offset a convex CCW-from-above polygon outward by `dist` along averaged edge normals. */
function offsetConvexPolygon(poly: Point2D[], dist: number): Point2D[] {
  const n = poly.length
  if (n < 3 || dist === 0) return poly
  const out: Point2D[] = []
  for (let i = 0; i < n; i++) {
    const prev = poly[(i - 1 + n) % n]
    const curr = poly[i]
    const next = poly[(i + 1) % n]

    const e1x = curr.x - prev.x
    const e1z = curr.z - prev.z
    const l1 = Math.hypot(e1x, e1z) || 1
    const n1x = -e1z / l1
    const n1z = e1x / l1

    const e2x = next.x - curr.x
    const e2z = next.z - curr.z
    const l2 = Math.hypot(e2x, e2z) || 1
    const n2x = -e2z / l2
    const n2z = e2x / l2

    let bx = n1x + n2x
    let bz = n1z + n2z
    const bl = Math.hypot(bx, bz)
    if (bl < 1e-4) {
      bx = n1x
      bz = n1z
    } else {
      bx /= bl
      bz /= bl
    }
    const dot = Math.max(0.45, bx * n1x + bz * n1z)
    const scale = dist / dot
    out.push({ x: curr.x + bx * scale, z: curr.z + bz * scale })
  }
  return out
}

/** Round sharp corners of a polygon with smooth fillet arcs. */
function roundPolygon(poly: Point2D[], radius: number, segmentsPerCorner = 4): Point2D[] {
  const n = poly.length
  if (n < 3 || radius <= 0.01) return poly
  const result: Point2D[] = []

  for (let i = 0; i < n; i++) {
    const prev = poly[(i - 1 + n) % n]
    const curr = poly[i]
    const next = poly[(i + 1) % n]

    const v1x = prev.x - curr.x
    const v1z = prev.z - curr.z
    const l1 = Math.hypot(v1x, v1z)
    const v2x = next.x - curr.x
    const v2z = next.z - curr.z
    const l2 = Math.hypot(v2x, v2z)
    if (l1 < 1e-4 || l2 < 1e-4) {
      result.push(curr)
      continue
    }

    const r = Math.min(radius, l1 * 0.38, l2 * 0.38)
    const p1x = curr.x + (v1x / l1) * r
    const p1z = curr.z + (v1z / l1) * r
    const p2x = curr.x + (v2x / l2) * r
    const p2z = curr.z + (v2z / l2) * r

    for (let s = 0; s <= segmentsPerCorner; s++) {
      const t = s / segmentsPerCorner
      const u = 1 - t
      result.push({
        x: u * u * p1x + 2 * u * t * curr.x + t * t * p2x,
        z: u * u * p1z + 2 * u * t * curr.z + t * t * p2z,
      })
    }
  }
  return ensureCCWFromAbove(result)
}

/** Resample a closed polygon into `count` evenly-spaced perimeter points. */
function resamplePolygon(poly: Point2D[], count: number): Point2D[] {
  const n = poly.length
  if (n < 3) return poly
  const cumLen: number[] = [0]
  let total = 0
  for (let i = 0; i < n; i++) {
    const a = poly[i]
    const b = poly[(i + 1) % n]
    total += Math.hypot(b.x - a.x, b.z - a.z)
    cumLen.push(total)
  }
  if (total < 1e-4) return poly

  const out: Point2D[] = []
  let seg = 0
  for (let k = 0; k < count; k++) {
    const target = (k / count) * total
    while (seg < n - 1 && cumLen[seg + 1] < target) seg++
    const segStart = cumLen[seg]
    const segLen = Math.max(1e-6, cumLen[seg + 1] - segStart)
    const t = (target - segStart) / segLen
    const a = poly[seg]
    const b = poly[(seg + 1) % n]
    out.push({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t })
  }
  return ensureCCWFromAbove(out)
}

/**
 * Push a resampled contour strictly outward using smooth periodic harmonics
 * so organic coastlines feel natural with coves & peninsulas without ever clipping buildings.
 */
function organicOffset(poly: Point2D[], center: Point2D, baseOutward: number, amplitude: number, seed: number): Point2D[] {
  const n = poly.length
  const p1 = seeded(seed * 13 + 1) * Math.PI * 2
  const p2 = seeded(seed * 29 + 3) * Math.PI * 2
  const p3 = seeded(seed * 47 + 7) * Math.PI * 2
  const p4 = seeded(seed * 71 + 11) * Math.PI * 2

  return poly.map((pt, i) => {
    const prev = poly[(i - 1 + n) % n]
    const next = poly[(i + 1) % n]
    const tx = next.x - prev.x
    const tz = next.z - prev.z
    const tl = Math.hypot(tx, tz) || 1
    let nx = -tz / tl
    let nz = tx / tl
    const rx = pt.x - center.x
    const rz = pt.z - center.z
    if (nx * rx + nz * rz < 0) {
      nx = -nx
      nz = -nz
    }

    const angle = Math.atan2(rz, rx)
    const wave =
      0.42 * Math.sin(angle * 3 + p1) +
      0.28 * Math.sin(angle * 5 + p2) +
      0.18 * Math.sin(angle * 8 + p3) +
      0.12 * Math.sin(angle * 13 + p4)
    const push = baseOutward + (wave * 0.5 + 0.5) * amplitude
    return { x: pt.x + nx * push, z: pt.z + nz * push }
  })
}

function rectGap(a: Rect2D, b: Rect2D): number {
  const dx = Math.max(0, a.x - (b.x + b.width), b.x - (a.x + a.width))
  const dz = Math.max(0, a.z - (b.z + b.depth), b.z - (a.z + a.depth))
  return Math.hypot(dx, dz)
}

function rectCenter(r: Rect2D): Point2D {
  return { x: r.x + r.width * 0.5, z: r.z + r.depth * 0.5 }
}

function clusterGap(a: Rect2D[], b: Rect2D[]): number {
  let best = Infinity
  for (const ra of a) {
    for (const rb of b) {
      const g = rectGap(ra, rb)
      if (g < best) best = g
    }
  }
  return best
}

export function getMaxIslandsForDistrictNames(names: (string | undefined)[]): number {
  let maxSlashDepth = 0
  for (const name of names) {
    if (!name) continue
    let count = 0
    for (let i = 0; i < name.length; i++) {
      if (name.charCodeAt(i) === 47) count++
    }
    if (count > maxSlashDepth) maxSlashDepth = count
  }
  return maxSlashDepth >= 2 ? 20 : maxSlashDepth === 1 ? 16 : 12
}

/**
 * Group district rects into 1 cluster (single island) or 2..N clusters (archipelago).
 */
function clusterDistricts(rects: Rect2D[], layout: IslandLayout): Rect2D[][] {
  if (rects.length === 0) return []
  if (layout === "single" || rects.length === 1) return [rects]

  const MAX_ISLANDS = getMaxIslandsForDistrictNames(rects.map((r) => r.name))
  const clusters: Rect2D[][] = rects.map((r) => [r])

  while (clusters.length > MAX_ISLANDS) {
    let bestI = 0
    let bestJ = 1
    let bestScore = Infinity

    for (let i = 0; i < clusters.length; i++) {
      for (let j = i + 1; j < clusters.length; j++) {
        let minGap = Infinity
        for (const a of clusters[i]) {
          for (const b of clusters[j]) {
            const g = rectGap(a, b)
            if (g < minGap) minGap = g
          }
        }
        const sizePenalty = (clusters[i].length + clusters[j].length) * 0.4
        const score = minGap + sizePenalty
        if (score < bestScore) {
          bestScore = score
          bestI = i
          bestJ = j
        }
      }
    }

    clusters[bestI] = [...clusters[bestI], ...clusters[bestJ]]
    clusters.splice(bestJ, 1)
  }

  return clusters
}

function shiftSubDistricts(subs: SubDistrictData[] | undefined, dx: number, dz: number): SubDistrictData[] | undefined {
  if (!subs?.length) return subs
  return subs.map((s) => ({
    ...s,
    bounds: { ...s.bounds, x: s.bounds.x + dx, z: s.bounds.z + dz },
    subDistricts: shiftSubDistricts(s.subDistricts, dx, dz),
  }))
}

/**
 * Non-destructively spread archipelago island clusters apart so real navigable
 * ocean channels and architectural bridges separate each module of the codebase.
 * Keeps every building, sub-district, label, and dependency pipe 100% aligned.
 */
export function applyArchipelagoLayout(snapshot: CitySnapshot): CitySnapshot {
  const validDistricts = snapshot.districts.filter((d) => d.bounds.width > 0 && d.bounds.depth > 0)
  if (validDistricts.length <= 1) return snapshot

  const rects: Rect2D[] = validDistricts.map((d) => ({ ...d.bounds, name: d.name }))
  const clusters = clusterDistricts(rects, "archipelago")
  if (clusters.length <= 1) return snapshot

  // Compute global city center
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
  for (const r of rects) {
    minX = Math.min(minX, r.x)
    maxX = Math.max(maxX, r.x + r.width)
    minZ = Math.min(minZ, r.z)
    maxZ = Math.max(maxZ, r.z + r.depth)
  }
  const cityCX = (minX + maxX) * 0.5
  const cityCZ = (minZ + maxZ) * 0.5
  const citySpread = Math.max(maxX - minX, maxZ - minZ, 30)

  // Desired clear water channel between archipelago islands
  const channelWidth = Math.max(8, Math.min(18, citySpread * 0.11))

  // Compute bounding box of each cluster
  const boxes = clusters.map((cluster) => {
    let bx0 = Infinity, bx1 = -Infinity, bz0 = Infinity, bz1 = -Infinity
    for (const r of cluster) {
      bx0 = Math.min(bx0, r.x)
      bx1 = Math.max(bx1, r.x + r.width)
      bz0 = Math.min(bz0, r.z)
      bz1 = Math.max(bz1, r.z + r.depth)
    }
    return {
      x0: bx0,
      x1: bx1,
      z0: bz0,
      z1: bz1,
      cx: (bx0 + bx1) * 0.5,
      cz: (bz0 + bz1) * 0.5,
      dx: 0,
      dz: 0,
    }
  })

  // Step 1: gentle radial expansion around city center to open water channels
  const radialScale = 0.24
  for (const b of boxes) {
    b.dx = (b.cx - cityCX) * radialScale
    b.dz = (b.cz - cityCZ) * radialScale
  }

  // Step 2: iterative AABB separation so every pair of islands has at least `channelWidth` clear water
  for (let iter = 0; iter < 14; iter++) {
    let moved = false
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i]
        const b = boxes[j]
        const ax0 = a.x0 + a.dx, ax1 = a.x1 + a.dx
        const az0 = a.z0 + a.dz, az1 = a.z1 + a.dz
        const bx0 = b.x0 + b.dx, bx1 = b.x1 + b.dx
        const bz0 = b.z0 + b.dz, bz1 = b.z1 + b.dz

        const overlapX = Math.min(ax1, bx1) - Math.max(ax0, bx0) + channelWidth
        const overlapZ = Math.min(az1, bz1) - Math.max(az0, bz0) + channelWidth

        if (overlapX > 0 && overlapZ > 0) {
          moved = true
          if (overlapX < overlapZ) {
            const push = overlapX * 0.52
            const dir = (a.cx + a.dx) <= (b.cx + b.dx) ? -1 : 1
            a.dx += dir * push
            b.dx -= dir * push
          } else {
            const push = overlapZ * 0.52
            const dir = (a.cz + a.dz) <= (b.cz + b.dz) ? -1 : 1
            a.dz += dir * push
            b.dz -= dir * push
          }
        }
      }
    }
    if (!moved) break
  }

  // Map each district name -> (dx, dz) offset
  const offsetByDistrict = new Map<string, { dx: number; dz: number }>()
  clusters.forEach((cluster, idx) => {
    const { dx, dz } = boxes[idx]
    for (const r of cluster) {
      if (r.name) offsetByDistrict.set(r.name, { dx, dz })
    }
  })

  const districts: DistrictData[] = snapshot.districts.map((d) => {
    const off = offsetByDistrict.get(d.name)
    if (!off) return d
    return {
      ...d,
      bounds: { ...d.bounds, x: d.bounds.x + off.dx, z: d.bounds.z + off.dz },
      subDistricts: shiftSubDistricts(d.subDistricts, off.dx, off.dz),
    }
  })

  const files = snapshot.files.map((f) => {
    const off = offsetByDistrict.get(f.district)
    if (!off) return f
    return {
      ...f,
      position: { ...f.position, x: f.position.x + off.dx, z: f.position.z + off.dz },
    }
  })

  return { ...snapshot, districts, files }
}

/** Find the point on a polygon closest to a target point. */
function closestPointOnPolygon(poly: Point2D[], target: Point2D): Point2D {
  let bestPt = poly[0]
  let bestD2 = Infinity
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]
    const b = poly[(i + 1) % poly.length]
    const abx = b.x - a.x
    const abz = b.z - a.z
    const len2 = abx * abx + abz * abz
    const t = len2 > 1e-6 ? Math.max(0, Math.min(1, ((target.x - a.x) * abx + (target.z - a.z) * abz) / len2)) : 0
    const px = a.x + abx * t
    const pz = a.z + abz * t
    const d2 = (px - target.x) ** 2 + (pz - target.z) ** 2
    if (d2 < bestD2) {
      bestD2 = d2
      bestPt = { x: px, z: pz }
    }
  }
  return bestPt
}

/** Count cross-island code imports so bridges reflect real architectural dependencies. */
function computeIslandDependencyMatrix(
  islands: IslandPolygon[],
  snapshot: CitySnapshot | undefined
): Map<string, number> {
  const counts = new Map<string, number>()
  if (!snapshot?.files?.length) return counts

  const districtToIsland = new Map<string, number>()
  for (const isl of islands) {
    for (const name of isl.districtNames) {
      districtToIsland.set(name, isl.id)
    }
  }

  const fileToIsland = new Map<string, number>()
  for (const f of snapshot.files) {
    const id = districtToIsland.get(f.district)
    if (id !== undefined) fileToIsland.set(f.path, id)
  }

  for (const f of snapshot.files) {
    const fromId = fileToIsland.get(f.path)
    if (fromId === undefined || !f.imports?.length) continue
    for (const imp of f.imports) {
      const toId = fileToIsland.get(imp)
      if (toId === undefined || toId === fromId) continue
      const key = fromId < toId ? `${fromId}:${toId}` : `${toId}:${fromId}`
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
  }

  return counts
}

function closestShorelinePair(a: IslandPolygon, b: IslandPolygon): { pA: Point2D; pB: Point2D; dist: number } {
  const pA0 = closestPointOnPolygon(a.outerContour, b.center)
  const pB0 = closestPointOnPolygon(b.outerContour, pA0)
  const pA = closestPointOnPolygon(a.outerContour, pB0)
  const pB = closestPointOnPolygon(b.outerContour, pA)
  return { pA, pB, dist: Math.hypot(pB.x - pA.x, pB.z - pA.z) }
}

/** Compute dependency-aware Prim's MST bridges linking all archipelago islands across water channels. */
function buildBridges(
  islands: IslandPolygon[],
  spread: number,
  snapshot: CitySnapshot | undefined
): BridgeSpan[] {
  const n = islands.length
  if (n < 2) return []

  const depCounts = computeIslandDependencyMatrix(islands, snapshot)
  const getDeps = (a: number, b: number) =>
    depCounts.get(a < b ? `${a}:${b}` : `${b}:${a}`) ?? 0

  const inTree = new Set<number>([0])
  const edges: [number, number][] = []

  while (inTree.size < n) {
    let bestA = -1
    let bestB = -1
    let bestCost = Infinity

    for (const a of inTree) {
      for (let b = 0; b < n; b++) {
        if (inTree.has(b)) continue
        const { dist: d } = closestShorelinePair(islands[a], islands[b])
        // Prefer connecting islands that actually import each other
        const deps = getDeps(a, b)
        const depDiscount = deps > 0 ? Math.max(0.55, 1 - Math.log2(deps + 1) * 0.12) : 1
        const cost = d * depDiscount
        if (cost < bestCost) {
          bestCost = cost
          bestA = a
          bestB = b
        }
      }
    }

    if (bestA === -1 || bestB === -1) break
    inTree.add(bestB)
    edges.push([bestA, bestB])
  }

  // Add up to 2 extra high-traffic dependency bridges if they span a reasonable channel,
  // and ensure the two largest islands connect across the central bay when closely linked.
  const edgeSet = new Set(edges.map(([a, b]) => (a < b ? `${a}:${b}` : `${b}:${a}`)))
  if (n >= 2 && !edgeSet.has("0:1")) {
    const { dist: centralDist } = closestShorelinePair(islands[0], islands[1])
    if (centralDist < spread * 0.3 && (getDeps(0, 1) > 0 || centralDist < spread * 0.24)) {
      edges.push([0, 1])
      edgeSet.add("0:1")
    }
  }
  const extraCandidates: { a: number; b: number; deps: number; dist: number }[] = []
  for (let a = 0; a < n; a++) {
    for (let b = a + 1; b < n; b++) {
      const key = `${a}:${b}`
      if (edgeSet.has(key)) continue
      const deps = getDeps(a, b)
      if (deps < 3) continue
      const { dist } = closestShorelinePair(islands[a], islands[b])
      if (dist < spread * 0.26) {
        extraCandidates.push({ a, b, deps, dist })
      }
    }
  }
  extraCandidates.sort((x, y) => y.deps - x.deps)
  for (const c of extraCandidates.slice(0, 2)) {
    edges.push([c.a, c.b])
  }

  const baseBridgeWidth = Math.max(1.1, Math.min(2.4, spread * 0.016))
  const bridges: BridgeSpan[] = []

  for (const [a, b] of edges) {
    const { pA: rawA, pB: rawB, dist } = closestShorelinePair(islands[a], islands[b])
    const dx = rawB.x - rawA.x
    const dz = rawB.z - rawA.z
    if (dist < 0.25) continue
    const embed = Math.min(0.9, dist * 0.2)
    const ux = dx / dist
    const uz = dz / dist
    const start = { x: rawA.x - ux * embed, z: rawA.z - uz * embed }
    const end = { x: rawB.x + ux * embed, z: rawB.z + uz * embed }
    const length = Math.hypot(end.x - start.x, end.z - start.z)
    const dependencyCount = getDeps(a, b)
    const widthBoost = dependencyCount > 0 ? Math.min(1.65, 1 + Math.log2(dependencyCount + 1) * 0.14) : 0.85
    bridges.push({
      start,
      end,
      length,
      angle: Math.atan2(end.z - start.z, end.x - start.x),
      width: baseBridgeWidth * widthBoost,
      dependencyCount,
    })
  }

  return bridges
}

/**
 * Sculpt a unique, asymmetric architectural headland/quay silhouette around `deckContour`
 * so islands read as distinctive landforms (peninsulas, angled quays) while strictly
 * containing every building inside `deckContour`.
 */
function sculptHarborSilhouette(
  deckContour: Point2D[],
  center: Point2D,
  baseExtra: number,
  margin: number,
  seed: number,
  isArchipelago: boolean
): Point2D[] {
  const poly = resamplePolygon(deckContour, isArchipelago ? 16 : 24)
  const n = poly.length
  const amp = isArchipelago ? Math.min(1.6, Math.max(0.65, margin * 0.78)) : Math.min(2.8, Math.max(0.95, margin * 1.1))
  const p1 = seeded(seed * 19 + 3) * Math.PI * 2
  const p2 = seeded(seed * 41 + 9) * Math.PI * 2
  const p3 = seeded(seed * 67 + 15) * Math.PI * 2

  const sculpted = poly.map((pt, i) => {
    const prev = poly[(i - 1 + n) % n]
    const next = poly[(i + 1) % n]
    const tx = next.x - prev.x
    const tz = next.z - prev.z
    const tl = Math.hypot(tx, tz) || 1
    let nx = -tz / tl
    let nz = tx / tl
    const rx = pt.x - center.x
    const rz = pt.z - center.z
    if (nx * rx + nz * rz < 0) {
      nx = -nx
      nz = -nz
    }

    const angle = Math.atan2(rz, rx)
    const wave =
      0.52 * Math.sin(angle * 2 + p1) +
      0.32 * Math.sin(angle * 3 + p2) +
      0.16 * Math.sin(angle * 5 + p3)
    const push = baseExtra + (wave * 0.5 + 0.5) * amp
    return { x: pt.x + nx * push, z: pt.z + nz * push }
  })

  return roundPolygon(ensureCCWFromAbove(sculpted), 1.1, 3)
}

const ISLAND_PLAN_CACHE = new WeakMap<CitySnapshot, Partial<Record<IslandLayout, IslandPlan>>>()

/**
 * Compute island polygons, archipelago bridges, and SDF bounds for a CitySnapshot.
 */
export function buildIslandPlan(
  snapshot: CitySnapshot | undefined,
  cityBounds: CityBounds | null,
  layout: IslandLayout
): IslandPlan {
  if (snapshot) {
    const cachedByLayout = ISLAND_PLAN_CACHE.get(snapshot)
    const hit = cachedByLayout?.[layout]
    if (hit) return hit
  }
  const spread = Math.max(cityBounds?.spread ?? 60, 30)

  const rawRects: Rect2D[] = []
  if (snapshot?.districts?.length) {
    for (const d of snapshot.districts) {
      if (d.bounds.width > 0 && d.bounds.depth > 0) {
        rawRects.push({ ...d.bounds, name: d.name })
      }
    }
  }
  if (rawRects.length === 0) {
    const cx = cityBounds?.centerX ?? 0
    const cz = cityBounds?.centerZ ?? 0
    const half = spread * 0.45
    rawRects.push({ x: cx - half, z: cz - half, width: half * 2, depth: half * 2, name: "city" })
  }

  const clusters = clusterDistricts(rawRects, layout)
  const isArchipelago = clusters.length > 1
  const baseDeckMargin = isArchipelago
    ? Math.max(1.1, Math.min(2.2, spread * 0.018))
    : Math.max(2.2, Math.min(6.5, spread * 0.052))

  const islands: IslandPolygon[] = clusters.map((cluster, idx) => {
    let margin = baseDeckMargin
    if (isArchipelago) {
      let nearest = Infinity
      for (let j = 0; j < clusters.length; j++) {
        if (j === idx) continue
        const g = clusterGap(cluster, clusters[j])
        if (g < nearest) nearest = g
      }
      if (Number.isFinite(nearest) && nearest > 0.5) {
        margin = Math.min(margin, Math.max(0.55, nearest * 0.24))
      } else {
        margin = 0.55
      }
    }

    const corners: Point2D[] = []
    for (const r of cluster) {
      const pad = 0.35
      corners.push(
        { x: r.x - pad, z: r.z - pad },
        { x: r.x + r.width + pad, z: r.z - pad },
        { x: r.x + r.width + pad, z: r.z + r.depth + pad },
        { x: r.x - pad, z: r.z + r.depth + pad }
      )
    }

    const hull = convexHull(corners)
    let cx = 0
    let cz = 0
    for (const r of cluster) {
      const c = rectCenter(r)
      cx += c.x
      cz += c.z
    }
    const center = { x: cx / cluster.length, z: cz / cluster.length }

    const deckRaw = offsetConvexPolygon(hull, margin)
    const cornerRadius = Math.max(1.2, Math.min(4.8, margin * 1.2))
    const deckContour = roundPolygon(deckRaw, cornerRadius, 4)

    const outerExtra = isArchipelago
      ? Math.max(0.6, Math.min(1.2, margin * 0.58))
      : Math.max(1.1, Math.min(3.2, spread * 0.024))
    const outerContour = sculptHarborSilhouette(deckContour, center, outerExtra, margin, idx + 1, isArchipelago)

    const resampled = resamplePolygon(deckContour, isArchipelago ? 56 : 88)
    const turfBase = isArchipelago
      ? Math.max(0.45, Math.min(1.0, margin * 0.45))
      : Math.max(1.2, Math.min(3.2, spread * 0.024))
    const turfAmp = isArchipelago
      ? Math.max(0.55, Math.min(1.15, margin * 0.55))
      : Math.max(1.8, Math.min(4.8, spread * 0.036))
    const organicTurfContour = organicOffset(resampled, center, turfBase, turfAmp, idx + 1)

    const beachBase =
      turfBase +
      (isArchipelago
        ? Math.max(0.55, Math.min(1.1, margin * 0.5))
        : Math.max(1.8, Math.min(4.6, spread * 0.038)))
    const beachAmp = isArchipelago ? turfAmp * 1.15 : turfAmp * 1.35
    const organicBeachContour = organicOffset(resampled, center, beachBase, beachAmp, idx + 1)

    let radius = 0
    for (const p of outerContour) {
      const d = Math.hypot(p.x - center.x, p.z - center.z)
      if (d > radius) radius = d
    }

    const districtNames = cluster.map((r) => r.name).filter((n): n is string => Boolean(n))
    const primary = [...cluster].sort((a, b) => b.width * b.depth - a.width * a.depth)[0]

    return {
      id: idx,
      name: primary?.name ?? `island-${idx + 1}`,
      districtNames,
      center,
      deckContour,
      outerContour,
      organicTurfContour,
      organicBeachContour,
      margin,
      radius,
    }
  })

  const bridges = isArchipelago ? buildBridges(islands, spread, snapshot) : []

  let minX = Infinity
  let maxX = -Infinity
  let minZ = Infinity
  let maxZ = -Infinity
  for (const isl of islands) {
    for (const p of isl.organicBeachContour) {
      if (p.x < minX) minX = p.x
      if (p.x > maxX) maxX = p.x
      if (p.z < minZ) minZ = p.z
      if (p.z > maxZ) maxZ = p.z
    }
  }
  const sdfPad = Math.max(16, spread * 0.35)
  const maxDist = Math.max(12, spread * 0.25)
  const sdfBounds: SdfBounds = {
    minX: minX - sdfPad,
    minZ: minZ - sdfPad,
    sizeX: Math.max(1, maxX - minX + sdfPad * 2),
    sizeZ: Math.max(1, maxZ - minZ + sdfPad * 2),
    maxDist,
  }

  const plan: IslandPlan = { islands, bridges, sdfBounds, spread }
  if (snapshot) {
    const existing = ISLAND_PLAN_CACHE.get(snapshot)
    if (existing) {
      existing[layout] = plan
    } else {
      ISLAND_PLAN_CACHE.set(snapshot, { [layout]: plan })
    }
  }
  return plan
}

function pointInPolygon(px: number, pz: number, poly: Point2D[]): boolean {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x
    const zi = poly[i].z
    const xj = poly[j].x
    const zj = poly[j].z
    const intersect = zi > pz !== zj > pz && px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-12) + xi
    if (intersect) inside = !inside
  }
  return inside
}

function distToSegmentSq(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const abx = bx - ax
  const abz = bz - az
  const len2 = abx * abx + abz * abz
  const t = len2 > 1e-8 ? Math.max(0, Math.min(1, ((px - ax) * abx + (pz - az) * abz) / len2)) : 0
  const dx = px - (ax + abx * t)
  const dz = pz - (az + abz * t)
  return dx * dx + dz * dz
}

/**
 * Bake a 128x128 shoreline distance texture for smooth shader foam & shallow water.
 */
export function buildShorelineSdfTexture(
  contours: Point2D[][],
  bounds: SdfBounds,
  resolution = 128
): THREE.DataTexture {
  const data = new Uint8Array(resolution * resolution * 4)

  const aabbs = contours.map((poly) => {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
    for (const p of poly) {
      if (p.x < minX) minX = p.x
      if (p.x > maxX) maxX = p.x
      if (p.z < minZ) minZ = p.z
      if (p.z > maxZ) maxZ = p.z
    }
    return { minX, maxX, minZ, maxZ }
  })

  const maxD = bounds.maxDist
  const maxD2 = maxD * maxD

  for (let row = 0; row < resolution; row++) {
    const pz = bounds.minZ + ((row + 0.5) / resolution) * bounds.sizeZ
    for (let col = 0; col < resolution; col++) {
      const px = bounds.minX + ((col + 0.5) / resolution) * bounds.sizeX

      let inside = false
      let minD2 = maxD2

      for (let c = 0; c < contours.length; c++) {
        const box = aabbs[c]
        if (px >= box.minX && px <= box.maxX && pz >= box.minZ && pz <= box.maxZ) {
          if (pointInPolygon(px, pz, contours[c])) {
            inside = true
            break
          }
        }
        const dx = px < box.minX ? box.minX - px : px > box.maxX ? px - box.maxX : 0
        const dz = pz < box.minZ ? box.minZ - pz : pz > box.maxZ ? pz - box.maxZ : 0
        if (dx * dx + dz * dz >= minD2) continue

        const poly = contours[c]
        for (let i = 0; i < poly.length; i++) {
          const a = poly[i]
          const b = poly[(i + 1) % poly.length]
          const d2 = distToSegmentSq(px, pz, a.x, a.z, b.x, b.z)
          if (d2 < minD2) minD2 = d2
        }
      }

      const norm = inside ? 0 : Math.min(1, Math.sqrt(minD2) / maxD)
      const byte = Math.round(norm * 255)
      const idx = (row * resolution + col) * 4
      data[idx] = byte
      data[idx + 1] = byte
      data[idx + 2] = byte
      data[idx + 3] = 255
    }
  }

  const tex = new THREE.DataTexture(data, resolution, resolution, THREE.RGBAFormat)
  tex.minFilter = THREE.LinearFilter
  tex.magFilter = THREE.LinearFilter
  tex.wrapS = THREE.ClampToEdgeWrapping
  tex.wrapT = THREE.ClampToEdgeWrapping
  tex.generateMipmaps = false
  tex.needsUpdate = true
  return tex
}

/**
 * Build a flat top-cap BufferGeometry for a CCW-from-above XZ polygon at `y`.
 */
export function buildCapGeometry(contour: Point2D[], y: number): THREE.BufferGeometry {
  const poly = ensureCCWFromAbove(contour)
  const pts2D = poly.map((p) => new THREE.Vector2(p.x, -p.z))
  const faces = THREE.ShapeUtils.triangulateShape(pts2D, [])
  const positions: number[] = []
  const normals: number[] = []

  for (const [a, b, c] of faces) {
    const pa = poly[a]
    const pb = poly[b]
    const pc = poly[c]
    positions.push(pa.x, y, pa.z, pb.x, y, pb.z, pc.x, y, pc.z)
    normals.push(0, 1, 0, 0, 1, 0, 0, 1, 0)
  }

  const geom = new THREE.BufferGeometry()
  geom.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3))
  geom.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3))
  return geom
}

/**
 * Build a closed lofted mesh across stacked rings (top ring down to bottom ring).
 */
export function buildLoftedGeometry(
  rings: { contour: Point2D[]; y: number }[],
  includeTopCap = true
): THREE.BufferGeometry {
  const positions: number[] = []

  if (includeTopCap && rings.length > 0) {
    const top = rings[0]
    const poly = ensureCCWFromAbove(top.contour)
    const pts2D = poly.map((p) => new THREE.Vector2(p.x, -p.z))
    const faces = THREE.ShapeUtils.triangulateShape(pts2D, [])
    for (const [a, b, c] of faces) {
      const pa = poly[a]
      const pb = poly[b]
      const pc = poly[c]
      positions.push(pa.x, top.y, pa.z, pb.x, top.y, pb.z, pc.x, top.y, pc.z)
    }
  }

  for (let r = 0; r < rings.length - 1; r++) {
    const topRing = rings[r]
    const botRing = rings[r + 1]
    const n = topRing.contour.length
    for (let i = 0; i < n; i++) {
      const next = (i + 1) % n
      const t0 = topRing.contour[i]
      const t1 = topRing.contour[next]
      const b0 = botRing.contour[i]
      const b1 = botRing.contour[next]

      positions.push(
        t0.x, topRing.y, t0.z,
        b0.x, botRing.y, b0.z,
        b1.x, botRing.y, b1.z,

        t0.x, topRing.y, t0.z,
        b1.x, botRing.y, b1.z,
        t1.x, topRing.y, t1.z
      )
    }
  }

  const geom = new THREE.BufferGeometry()
  geom.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3))
  geom.computeVertexNormals()
  return geom
}

/**
 * Scale a contour radially around its center, optionally adding deterministic rocky facet jitter.
 */
export function scaleContour(
  contour: Point2D[],
  center: Point2D,
  factor: number,
  jitter = 0,
  seed = 1
): Point2D[] {
  return contour.map((p, i) => {
    const dx = p.x - center.x
    const dz = p.z - center.z
    const j = jitter > 0 ? 1 + (seeded(seed * 97 + i * 17) - 0.5) * 2 * jitter : 1
    return {
      x: center.x + dx * factor * j,
      z: center.z + dz * factor * j,
    }
  })
}

/**
 * Build a tight, rounded convex hull contour around an arbitrary 2D point cloud.
 * Used for organic rounded neighborhood plazas that hug real building footprints.
 */
export function buildRoundedHullContour(
  points: Point2D[],
  margin: number,
  cornerRadius: number
): Point2D[] {
  if (points.length < 3) return []
  const hull = convexHull(points)
  if (hull.length < 3) return []
  const expanded = offsetConvexPolygon(hull, margin)
  return roundPolygon(expanded, cornerRadius, 4)
}
