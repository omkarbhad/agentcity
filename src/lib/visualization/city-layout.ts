import type { CitySnapshot, DistrictData, FileData } from "@/lib/types/city"
import type { IslandLayout } from "@/lib/settings"
import { getFolderAreas, getInternalFolderKey } from "@/lib/district-colors"
import { getBuildingWidth } from "@/lib/visualization/building-dimensions"

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const DATA_BLOB_RE = /\.(json|lock|txt|csv|log|snap|map)$/i

function fileImportance(f: FileData): number {
  const baseName = f.path.split("/").pop() ?? f.path
  const penalty = UUID_RE.test(baseName) ? 0.15 : DATA_BLOB_RE.test(baseName) ? 0.45 : 1.0
  const connections = (f.inDegree ?? 0) * 42 + (f.outDegree ?? 0) * 10
  const funcs = (f.functions?.length ?? 0) * 12
  return (connections + funcs + f.lines) * penalty
}

/** Generate center-outward spiral grid coordinates (0,0), (1,0), (1,1), (0,1), (-1,1)... */
function spiralCoords(count: number): [number, number][] {
  const coords: [number, number][] = []
  if (count <= 0) return coords
  let x = 0
  let z = 0
  coords.push([0, 0])
  let step = 1
  while (coords.length < count) {
    for (let i = 0; i < step && coords.length < count; i++) coords.push([++x, z])
    for (let i = 0; i < step && coords.length < count; i++) coords.push([x, ++z])
    step++
    for (let i = 0; i < step && coords.length < count; i++) coords.push([--x, z])
    for (let i = 0; i < step && coords.length < count; i++) coords.push([x, --z])
    step++
  }
  return coords
}

/** A piece of the city: files placed on a rectangle that starts at 0, 0. */
interface Block {
  width: number
  depth: number
  placements: { fileIndex: number; lx: number; lz: number }[]
}

/** Streets get wider the larger the things they part: files of a folder, folders of a part, parts of a district, districts. */
const ALLEY = 0.48
const LANE = 0.9
const STREET = 1.7
const AVENUE = 3.4
const BOULEVARD = 5
const MAX_FILES_PER_BLOCK = 36
/** Width / depth a part of the project can take to fit in with the others. */
const PART_SHAPES = [1, 0.7, 1.4, 0.45, 2.2]

/**
 * Lay out one urban block with a center-outward downtown skyline spiral:
 * the most central/important files stand in the core, smaller helpers radiate outward.
 */
function layoutUrbanBlock(fileIndices: number[], files: FileData[]): Block {
  const sorted = [...fileIndices].sort((a, b) => fileImportance(files[b]) - fileImportance(files[a]))
  const n = sorted.length
  const coords = spiralCoords(n)

  // Compute uniform lot pitch sized to the largest building in this block + crisp alley
  let maxLot = 1.0
  for (const idx of sorted) {
    const w = getBuildingWidth(files[idx])
    if (w > maxLot) maxLot = w
  }
  const pitch = maxLot + ALLEY

  let minGX = Infinity, maxGX = -Infinity, minGZ = Infinity, maxGZ = -Infinity
  for (const [gx, gz] of coords) {
    if (gx < minGX) minGX = gx
    if (gx > maxGX) maxGX = gx
    if (gz < minGZ) minGZ = gz
    if (gz > maxGZ) maxGZ = gz
  }

  const cols = maxGX - minGX + 1
  const rows = maxGZ - minGZ + 1
  const half = maxLot * 0.5
  const placements = sorted.map((fileIndex, k) => {
    const [gx, gz] = coords[k]
    return {
      fileIndex,
      lx: (gx - minGX) * pitch + half,
      lz: (gz - minGZ) * pitch + half,
    }
  })

  return { width: cols * pitch - ALLEY, depth: rows * pitch - ALLEY, placements }
}

/** Ground used, and how far from `aspect` (width / depth) it is. Lower is better. */
const packingCost = (b: { width: number; depth: number }, aspect = 1) =>
  b.width * b.depth * (1 + 0.5 * Math.abs(Math.log(b.width / b.depth / aspect)))

/**
 * Fits blocks into a compact whole of about `aspect` (width / depth) with `gap` between them.
 * Each block goes as far back as it fits; the best of a few orders and widths wins.
 */
export function packBlocks(blocks: Block[], gap: number, aspect = 1): Block {
  if (blocks.length === 1) return blocks[0]
  const area = blocks.reduce((sum, b) => sum + (b.width + gap) * (b.depth + gap), 0)
  const widest = blocks.reduce((most, b) => Math.max(most, b.width + gap), 0)
  const EPS = 1e-6

  let best = { cost: Infinity, width: 0, depth: 0, order: blocks, spots: [] as { x: number; z: number }[] }
  for (const size of [(b: Block) => Math.max(b.width, b.depth), (b: Block) => b.depth, (b: Block) => b.width * b.depth]) {
    const order = [...blocks].sort((a, b) => size(b) - size(a))
    for (const share of [0.88, 0.94, 1, 1.06, 1.12, 1.2, 1.3]) {
      const limit = Math.max(widest, Math.sqrt(area * aspect) * share)
      // How far each stretch along x is built up already
      let front = [{ x: 0, end: limit, z: 0 }]
      let width = 0
      let depth = 0
      const spots = order.map((b) => {
        const w = b.width + gap
        let spot = { x: 0, z: Infinity }
        for (let i = 0; i < front.length && front[i].x + w <= limit + EPS; i++) {
          const { x } = front[i]
          let z = 0
          for (let j = i; j < front.length && front[j].x < x + w - EPS; j++) z = Math.max(z, front[j].z)
          if (z < spot.z - EPS) spot = { x, z }
        }
        const end = spot.x + w
        const next = front.filter((s) => s.end <= spot.x + EPS)
        const cut = front.find((s) => s.x < spot.x - EPS && s.end > spot.x + EPS)
        if (cut) next.push({ ...cut, end: spot.x })
        next.push({ x: spot.x, end, z: spot.z + b.depth + gap })
        for (const s of front) if (s.end > end + EPS) next.push({ ...s, x: Math.max(s.x, end) })
        front = next
        width = Math.max(width, end - gap)
        depth = Math.max(depth, spot.z + b.depth)
        return spot
      })
      const cost = packingCost({ width, depth }, aspect)
      if (cost < best.cost) best = { cost, width, depth, order, spots }
    }
  }
  return {
    width: best.width,
    depth: best.depth,
    placements: best.order.flatMap((b, i) =>
      b.placements.map((p) => ({ fileIndex: p.fileIndex, lx: p.lx + best.spots[i].x, lz: p.lz + best.spots[i].z }))
    ),
  }
}

/**
 * Fits parts together that each come in several shapes. Starting from square
 * ones, every part keeps the shape that wastes the least ground.
 */
function packShapes(parts: Block[][], gap: number): Block {
  const chosen = parts.map((shapes) => shapes[0])
  let best = packBlocks(chosen, gap)
  for (let pass = 0; pass < 2; pass++) {
    parts.forEach((shapes, i) => {
      for (const shape of shapes) {
        if (shape === chosen[i]) continue
        const before = chosen[i]
        chosen[i] = shape
        const packed = packBlocks(chosen, gap)
        if (packingCost(packed) < packingCost(best)) best = packed
        else chosen[i] = before
      }
    })
  }
  return best
}

/** One folder. A large one is several blocks with lanes between them, its most important files in the first. */
function layoutFolder(fileIndices: number[], files: FileData[]): Block {
  const ordered = [...fileIndices].sort((a, b) => fileImportance(files[b]) - fileImportance(files[a]))
  const count = ordered.length <= MAX_FILES_PER_BLOCK ? 1 : Math.ceil(ordered.length / 20)
  const size = Math.ceil(ordered.length / count)
  return packBlocks(
    Array.from({ length: count }, (_, i) => layoutUrbanBlock(ordered.slice(i * size, (i + 1) * size), files)),
    LANE
  )
}

interface LaidOutDistrict extends Block {
  district: DistrictData
  weight: number
}

const READABLE_LAYOUT_CACHE = new WeakMap<CitySnapshot, Partial<Record<IslandLayout, CitySnapshot>>>()

/**
 * Transform a CitySnapshot into a clean, code-comprehension urban layout:
 * - Nests like the project: files in folders, folders in the parts they belong to, parts in districts
 * - Places key code hubs in the center of each block/district for natural downtown skylines
 * - In Archipelago mode: places Core modules centrally across a grand channel and arranges
 *   satellite modules around them by dependency affinity with wide navigable ocean channels
 * - In Single Island mode: packs all neighborhoods cleanly with wide main boulevards
 */
export function applyReadableCityLayout(snapshot: CitySnapshot, layout: IslandLayout): CitySnapshot {
  if (snapshot.districts.length === 0 || snapshot.files.length === 0) return snapshot

  const cachedByLayout = READABLE_LAYOUT_CACHE.get(snapshot)
  const hit = cachedByLayout?.[layout]
  if (hit) return hit

  // Group file indices by district
  const filesByDistrict = new Map<string, number[]>()
  snapshot.files.forEach((f, idx) => {
    const list = filesByDistrict.get(f.district)
    if (list) list.push(idx)
    else filesByDistrict.set(f.district, [idx])
  })

  // Step 1: Lay out the interior of every district from the inside out
  const areaOf = getFolderAreas(snapshot)
  const laidOut: LaidOutDistrict[] = []
  for (const district of snapshot.districts) {
    const indices = filesByDistrict.get(district.name) ?? []
    if (indices.length === 0) continue

    const parts = new Map<string, Map<string, number[]>>()
    for (const idx of indices) {
      const folder = getInternalFolderKey(snapshot.files[idx])
      const area = areaOf.get(folder)!
      const folders = parts.get(area) ?? new Map<string, number[]>()
      parts.set(area, folders)
      const members = folders.get(folder)
      if (members) members.push(idx)
      else folders.set(folder, [idx])
    }
    const block = packShapes(
      [...parts.values()].map((folders) => {
        const blocks = [...folders.values()].map((members) => layoutFolder(members, snapshot.files))
        return (parts.size > 1 ? PART_SHAPES : [1]).map((aspect) => packBlocks(blocks, STREET, aspect))
      }),
      AVENUE
    )

    const totalIn = indices.reduce((s, i) => s + (snapshot.files[i].inDegree ?? 0), 0)
    laidOut.push({ ...block, district, weight: indices.length + totalIn * 0.25 })
  }

  if (laidOut.length === 0) return snapshot

  // Sort districts by architectural importance (largest/most-referenced core modules first)
  laidOut.sort((a, b) => b.weight - a.weight)

  // Compute cross-district import affinity so satellites sit near the core they talk to
  const fileDistrict = new Map<string, string>()
  for (const f of snapshot.files) fileDistrict.set(f.path, f.district)
  const crossDeps = new Map<string, number>()
  for (const f of snapshot.files) {
    if (!f.imports?.length) continue
    for (const imp of f.imports) {
      const target = fileDistrict.get(imp)
      if (!target || target === f.district) continue
      const key = f.district < target ? `${f.district}::${target}` : `${target}::${f.district}`
      crossDeps.set(key, (crossDeps.get(key) ?? 0) + 1)
    }
  }
  const getAffinity = (a: string, b: string) =>
    crossDeps.get(a < b ? `${a}::${b}` : `${b}::${a}`) ?? 0

  // Step 2: Place districts in world space (Core-to-Satellite Archipelago vs Boulevard Single Island)
  const origins = new Map<string, { ox: number; oz: number }>()

  if (layout === "archipelago" && laidOut.length > 1) {
    // Water between islands stays visible from above, however large they are
    const land = laidOut.reduce((sum, b) => sum + b.width * b.depth, 0)
    const channel = Math.max(11.5, Math.sqrt(land) * 0.03)
    const coreCount = laidOut.length >= 3 && laidOut[1].weight >= laidOut[0].weight * 0.25 ? 2 : 1
    const cores = laidOut.slice(0, coreCount)
    const satellites = laidOut.slice(coreCount)

    // Place Core islands across a wide staggered Central Bay
    const placedBoxes: { name: string; x: number; z: number; w: number; d: number }[] = []

    if (cores.length === 1) {
      const c = cores[0]
      placedBoxes.push({ name: c.district.name, x: -c.width * 0.5, z: -c.depth * 0.5, w: c.width, d: c.depth })
    } else {
      const [c0, c1] = cores
      const coreGap = channel * 1.13
      const totalCoreW = c1.width + coreGap + c0.width
      const startX = -totalCoreW * 0.5
      const maxCoreD = Math.max(c0.depth, c1.depth)
      // Stagger Z gently (-2.8 left, +2.4 right) so the central bay reads as a diagonal harbor strait
      placedBoxes.push({
        name: c1.district.name,
        x: startX,
        z: -maxCoreD * 0.5 + (maxCoreD - c1.depth) * 0.5 - 2.8,
        w: c1.width,
        d: c1.depth,
      })
      placedBoxes.push({
        name: c0.district.name,
        x: startX + c1.width + coreGap,
        z: -maxCoreD * 0.5 + (maxCoreD - c0.depth) * 0.5 + 2.4,
        w: c0.width,
        d: c0.depth,
      })
    }

    // Order satellites so left-affiliated sit on the left side and right-affiliated on the right side
    if (cores.length === 2 && satellites.length > 1) {
      const leftCore = cores[1].district.name
      const rightCore = cores[0].district.name
      satellites.sort((a, b) => {
        const biasA = getAffinity(a.district.name, rightCore) - getAffinity(a.district.name, leftCore)
        const biasB = getAffinity(b.district.name, rightCore) - getAffinity(b.district.name, leftCore)
        if (biasA !== biasB) return biasA - biasB
        return b.weight - a.weight
      })
    }

    // Snapshot core boxes before placing satellites so satellites only project against cores
    const coreBoxes = placedBoxes.slice()

    // Compute bounding box of placed cores so the radial satellite ring wraps smoothly around them
    let cMinX = Infinity, cMaxX = -Infinity, cMinZ = Infinity, cMaxZ = -Infinity
    for (const b of coreBoxes) {
      cMinX = Math.min(cMinX, b.x)
      cMaxX = Math.max(cMaxX, b.x + b.w)
      cMinZ = Math.min(cMinZ, b.z)
      cMaxZ = Math.max(cMaxZ, b.z + b.d)
    }
    const coreCX = (cMinX + cMaxX) * 0.5
    const coreCZ = (cMinZ + cMaxZ) * 0.5

    // Scenic perimeter ring: evenly spread around the full 360 deg perimeter of the core islands
    const satCount = satellites.length
    for (let idx = 0; idx < satCount; idx++) {
      const item = satellites[idx]
      const baseDeg = 215 - (idx / satCount) * 360
      // Small deterministic angular jitter so satellites never line up mechanically
      const nameHash = item.district.name.split("").reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) | 0, 0)
      const jitterUnit = ((Math.abs(nameHash) % 1000) / 1000) - 0.5
      const theta = ((baseDeg + jitterUnit * 12) * Math.PI) / 180
      const dirX = Math.cos(theta)
      const dirZ = Math.sin(theta)

      // Exact ray-vs-expanded-AABB exit distance against coreBoxes only
      let reqDist = 0
      for (const cb of coreBoxes) {
        const cbx = cb.x + cb.w * 0.5 - coreCX
        const cbz = cb.z + cb.d * 0.5 - coreCZ
        const hx = (cb.w + item.width) * 0.5 + channel
        const hz = (cb.d + item.depth) * 0.5 + channel

        let txMin = -Infinity
        let txMax = Infinity
        if (Math.abs(dirX) < 1e-6) {
          if (0 < cbx - hx || 0 > cbx + hx) continue
        } else {
          const invX = 1 / dirX
          const t1 = (cbx - hx) * invX
          const t2 = (cbx + hx) * invX
          txMin = Math.min(t1, t2)
          txMax = Math.max(t1, t2)
        }

        let tzMin = -Infinity
        let tzMax = Infinity
        if (Math.abs(dirZ) < 1e-6) {
          if (0 < cbz - hz || 0 > cbz + hz) continue
        } else {
          const invZ = 1 / dirZ
          const t1 = (cbz - hz) * invZ
          const t2 = (cbz + hz) * invZ
          tzMin = Math.min(t1, t2)
          tzMax = Math.max(t1, t2)
        }

        const tEnter = Math.max(txMin, tzMin)
        const tExit = Math.min(txMax, tzMax)
        if (tExit > 0 && tEnter < tExit) {
          reqDist = Math.max(reqDist, tExit)
        }
      }

      const dist = Math.max(reqDist - 0.8, reqDist + jitterUnit * 2.2)
      const scx = coreCX + dirX * dist
      const scz = coreCZ + dirZ * dist

      placedBoxes.push({
        name: item.district.name,
        x: scx - item.width * 0.5,
        z: scz - item.depth * 0.5,
        w: item.width,
        d: item.depth,
      })
    }

    const separateBoxes = (
      boxes: { name: string; x: number; z: number; w: number; d: number }[],
      gap: number,
      iterations: number
    ) => {
      for (let iter = 0; iter < iterations; iter++) {
        let moved = false
        for (let i = 0; i < boxes.length; i++) {
          for (let j = i + 1; j < boxes.length; j++) {
            const a = boxes[i]
            const b = boxes[j]
            const overlapX = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) + gap
            const overlapZ = Math.min(a.z + a.d, b.z + b.d) - Math.max(a.z, b.z) + gap
            if (overlapX > 0 && overlapZ > 0) {
              moved = true
              if (overlapX < overlapZ) {
                const push = overlapX * 0.52
                const dir = a.x + a.w * 0.5 <= b.x + b.w * 0.5 ? -1 : 1
                a.x += dir * push
                b.x -= dir * push
              } else {
                const push = overlapZ * 0.52
                const dir = a.z + a.d * 0.5 <= b.z + b.d * 0.5 ? -1 : 1
                a.z += dir * push
                b.z -= dir * push
              }
            }
          }
        }
        if (!moved) break
      }
    }

    separateBoxes(placedBoxes, channel, 16)

    // Gentle pull-in pass so outer satellites hug nearby islands without leaving long straits
    for (let pass = 0; pass < 10; pass++) {
      for (let i = coreCount; i < placedBoxes.length; i++) {
        const sat = placedBoxes[i]
        let nearestBox = placedBoxes[0]
        let nearestGap = Infinity
        for (let j = 0; j < i; j++) {
          const cand = placedBoxes[j]
          const gx = Math.max(0, sat.x - (cand.x + cand.w), cand.x - (sat.x + sat.w))
          const gz = Math.max(0, sat.z - (cand.z + cand.d), cand.z - (sat.z + sat.d))
          const g = Math.hypot(gx, gz)
          if (g < nearestGap) {
            nearestGap = g
            nearestBox = cand
          }
        }
        if (nearestGap > channel + 1.2) {
          const dx = nearestBox.x + nearestBox.w * 0.5 - (sat.x + sat.w * 0.5)
          const dz = nearestBox.z + nearestBox.d * 0.5 - (sat.z + sat.d * 0.5)
          const len = Math.hypot(dx, dz) || 1
          const step = Math.min(1.4, (nearestGap - channel) * 0.5)
          sat.x += (dx / len) * step
          sat.z += (dz / len) * step
        }
      }
      separateBoxes(placedBoxes, channel, 4)
    }

    separateBoxes(placedBoxes, channel, 20)

    // Re-center whole archipelago around (0, 0)
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
    for (const b of placedBoxes) {
      minX = Math.min(minX, b.x)
      maxX = Math.max(maxX, b.x + b.w)
      minZ = Math.min(minZ, b.z)
      maxZ = Math.max(maxZ, b.z + b.d)
    }
    const cx = (minX + maxX) * 0.5
    const cz = (minZ + maxZ) * 0.5
    for (const b of placedBoxes) {
      origins.set(b.name, { ox: b.x - cx, oz: b.z - cz })
    }
  } else {
    // Single Island: one compact whole with a wide boulevard around every district
    const city = packBlocks(
      laidOut.map(({ width, depth }, i) => ({ width, depth, placements: [{ fileIndex: i, lx: -width / 2, lz: -depth / 2 }] })),
      BOULEVARD
    )
    for (const spot of city.placements) {
      const { district, width, depth } = laidOut[spot.fileIndex]
      origins.set(district.name, { ox: spot.lx + width / 2 - city.width / 2, oz: spot.lz + depth / 2 - city.depth / 2 })
    }
  }

  // Step 3: Emit new files and districts arrays cleanly
  const newFiles = snapshot.files.slice()
  const newDistricts: DistrictData[] = []

  for (const item of laidOut) {
    const origin = origins.get(item.district.name)
    if (!origin) continue
    for (const p of item.placements) {
      const f = snapshot.files[p.fileIndex]
      newFiles[p.fileIndex] = {
        ...f,
        position: { ...f.position, x: origin.ox + p.lx, z: origin.oz + p.lz },
      }
    }
    newDistricts.push({
      ...item.district,
      bounds: {
        x: origin.ox,
        z: origin.oz,
        width: item.width,
        depth: item.depth,
      },
      subDistricts: undefined,
    })
  }

  const result: CitySnapshot = {
    ...snapshot,
    files: newFiles,
    districts: newDistricts,
  }
  if (cachedByLayout) {
    cachedByLayout[layout] = result
  } else {
    READABLE_LAYOUT_CACHE.set(snapshot, { [layout]: result })
  }
  return result
}
