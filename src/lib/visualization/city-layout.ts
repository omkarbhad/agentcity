import type { CitySnapshot, DistrictData, FileData, SubDistrictData } from "@/lib/types/city"
import type { IslandLayout } from "@/lib/settings"
import { getInternalFolderKey } from "@/lib/district-colors"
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

interface PlacedBlock {
  subFolder: string
  width: number
  depth: number
  placements: { fileIndex: number; lx: number; lz: number }[]
}

/**
 * Lay out one urban block with a center-outward downtown skyline spiral:
 * the most central/important files stand in the core, smaller helpers radiate outward.
 */
function layoutUrbanBlock(fileIndices: number[], files: FileData[], subFolder: string): PlacedBlock {
  const sorted = [...fileIndices].sort((a, b) => fileImportance(files[b]) - fileImportance(files[a]))
  const n = sorted.length
  const coords = spiralCoords(n)

  // Compute uniform lot pitch sized to the largest building in this block + crisp alley
  let maxLot = 1.0
  for (const idx of sorted) {
    const w = getBuildingWidth(files[idx])
    if (w > maxLot) maxLot = w
  }
  const pitch = maxLot + 0.48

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

  return {
    subFolder,
    width: cols * pitch - 0.48,
    depth: rows * pitch - 0.48,
    placements,
  }
}

/**
 * Pack a list of rectangular blocks into a compact, balanced near-square district
 * separated by clean architectural avenues (`avenueGap`).
 */
function packBlocksIntoDistrict(blocks: PlacedBlock[], avenueGap: number): {
  width: number
  depth: number
  placed: { block: PlacedBlock; ox: number; oz: number }[]
} {
  if (blocks.length === 0) return { width: 4, depth: 4, placed: [] }
  const sorted = [...blocks].sort((a, b) => Math.max(b.width, b.depth) - Math.max(a.width, a.depth))
  const totalArea = sorted.reduce((acc, b) => acc + (b.width + avenueGap) * (b.depth + avenueGap), 0)
  const targetRowWidth = Math.max(
    sorted[0].width,
    Math.sqrt(totalArea) * 1.12
  )

  const placed: { block: PlacedBlock; ox: number; oz: number }[] = []
  let cursorX = 0
  let cursorZ = 0
  let rowDepth = 0
  let maxRowWidth = 0

  for (const block of sorted) {
    if (cursorX > 0 && cursorX + block.width > targetRowWidth) {
      maxRowWidth = Math.max(maxRowWidth, cursorX - avenueGap)
      cursorX = 0
      cursorZ += rowDepth + avenueGap
      rowDepth = 0
    }
    placed.push({ block, ox: cursorX, oz: cursorZ })
    cursorX += block.width + avenueGap
    rowDepth = Math.max(rowDepth, block.depth)
  }

  maxRowWidth = Math.max(maxRowWidth, cursorX - avenueGap)
  const totalDepth = cursorZ + rowDepth
  return { width: Math.max(2, maxRowWidth), depth: Math.max(2, totalDepth), placed }
}

/** Split huge flat folders (e.g., 175 Python scripts in 1 subfolder) into clean city blocks with avenues. */
function splitIntoCityBlocks(fileIndices: number[], files: FileData[], subFolder: string): PlacedBlock[] {
  const MAX_PER_BLOCK = 36
  if (fileIndices.length <= MAX_PER_BLOCK) {
    return [layoutUrbanBlock(fileIndices, files, subFolder)]
  }

  // Group by file extension first, then chunk into clean ~16-20 building blocks
  const byGroup = new Map<string, number[]>()
  for (const idx of fileIndices) {
    const f = files[idx]
    const parts = f.path.split("/")
    // Use nested subfolder segment if present, otherwise language/extension
    const key = parts.length > 3 ? parts[2] : (f.language || f.extension || "other")
    const list = byGroup.get(key)
    if (list) list.push(idx)
    else byGroup.set(key, [idx])
  }

  const blocks: PlacedBlock[] = []
  for (const [, indices] of byGroup) {
    // Sort by importance so the first block becomes the primary downtown hub block
    const ordered = [...indices].sort((a, b) => fileImportance(files[b]) - fileImportance(files[a]))
    const chunkCount = Math.ceil(ordered.length / 20)
    const chunkSize = Math.ceil(ordered.length / chunkCount)
    for (let s = 0; s < ordered.length; s += chunkSize) {
      blocks.push(layoutUrbanBlock(ordered.slice(s, s + chunkSize), files, subFolder))
    }
  }
  return blocks
}

interface LaidOutDistrict {
  district: DistrictData
  width: number
  depth: number
  weight: number
  filePlacements: { fileIndex: number; lx: number; lz: number }[]
  subBounds: Map<string, { minX: number; maxX: number; minZ: number; maxZ: number }>
}

function updateSubDistrictBounds(
  subs: SubDistrictData[] | undefined,
  subBounds: Map<string, { minX: number; maxX: number; minZ: number; maxZ: number }>,
  ox: number,
  oz: number
): SubDistrictData[] | undefined {
  if (!subs?.length) return undefined
  const out: SubDistrictData[] = []
  for (const sub of subs) {
    const b = subBounds.get(sub.name)
    if (b) {
      out.push({
        ...sub,
        bounds: {
          x: ox + b.minX - 0.15,
          z: oz + b.minZ - 0.15,
          width: Math.max(1, b.maxX - b.minX + 0.3),
          depth: Math.max(1, b.maxZ - b.minZ + 0.3),
        },
        subDistricts: undefined,
      })
    }
  }
  return out
}

const READABLE_LAYOUT_CACHE = new WeakMap<CitySnapshot, Partial<Record<IslandLayout, CitySnapshot>>>()

/**
 * Transform a CitySnapshot into a clean, code-comprehension urban layout:
 * - Breaks dense flat grids ("ice-cube trays") into readable city blocks with avenues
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

  // Step 1: Lay out the interior of every district with avenues + downtown skyline spirals
  const laidOut: LaidOutDistrict[] = []
  for (const district of snapshot.districts) {
    const indices = filesByDistrict.get(district.name) ?? []
    if (indices.length === 0) continue

    const bySub = new Map<string, number[]>()
    for (const idx of indices) {
      const sf = getInternalFolderKey(snapshot.files[idx])
      const list = bySub.get(sf)
      if (list) list.push(idx)
      else bySub.set(sf, [idx])
    }

    const blocks: PlacedBlock[] = []
    for (const [sf, subIndices] of bySub) {
      blocks.push(...splitIntoCityBlocks(subIndices, snapshot.files, sf))
    }

    const avenueGap = blocks.length > 24 ? 1.15 : blocks.length > 10 ? 1.4 : 1.65
    const packed = packBlocksIntoDistrict(blocks, avenueGap)

    const filePlacements: { fileIndex: number; lx: number; lz: number }[] = []
    const subBounds = new Map<string, { minX: number; maxX: number; minZ: number; maxZ: number }>()

    for (const { block, ox, oz } of packed.placed) {
      for (const p of block.placements) {
        const lx = ox + p.lx
        const lz = oz + p.lz
        filePlacements.push({ fileIndex: p.fileIndex, lx, lz })
      }
      if (block.subFolder !== "_root") {
        const cur = subBounds.get(block.subFolder)
        if (cur) {
          cur.minX = Math.min(cur.minX, ox)
          cur.maxX = Math.max(cur.maxX, ox + block.width)
          cur.minZ = Math.min(cur.minZ, oz)
          cur.maxZ = Math.max(cur.maxZ, oz + block.depth)
        } else {
          subBounds.set(block.subFolder, {
            minX: ox,
            maxX: ox + block.width,
            minZ: oz,
            maxZ: oz + block.depth,
          })
        }
      }
    }

    const totalIn = indices.reduce((s, i) => s + (snapshot.files[i].inDegree ?? 0), 0)
    laidOut.push({
      district,
      width: packed.width,
      depth: packed.depth,
      weight: indices.length + totalIn * 0.25,
      filePlacements,
      subBounds,
    })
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
    const channel = 11.5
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
      const coreGap = 13.0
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

    // Iterative AABB separation guaranteeing navigable ocean channels (minGap = 11.5)
    const minGap = 11.5
    separateBoxes(placedBoxes, minGap, 16)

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
        if (nearestGap > minGap + 1.2) {
          const dx = nearestBox.x + nearestBox.w * 0.5 - (sat.x + sat.w * 0.5)
          const dz = nearestBox.z + nearestBox.d * 0.5 - (sat.z + sat.d * 0.5)
          const len = Math.hypot(dx, dz) || 1
          const step = Math.min(1.4, (nearestGap - minGap) * 0.5)
          sat.x += (dx / len) * step
          sat.z += (dz / len) * step
        }
      }
      separateBoxes(placedBoxes, minGap, 4)
    }

    separateBoxes(placedBoxes, minGap, 20)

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
    // Single Island: pack districts with clean 3.8-unit main boulevards around the origin
    const boulevard = 3.8
    const totalArea = laidOut.reduce((s, d) => s + (d.width + boulevard) * (d.depth + boulevard), 0)
    const targetW = Math.max(laidOut[0].width, Math.sqrt(totalArea) * 1.18)

    const placedBoxes: { name: string; x: number; z: number; w: number; d: number }[] = []
    let cx = 0
    let cz = 0
    let rowD = 0

    for (const item of laidOut) {
      if (cx > 0 && cx + item.width > targetW) {
        cx = 0
        cz += rowD + boulevard
        rowD = 0
      }
      placedBoxes.push({ name: item.district.name, x: cx, z: cz, w: item.width, d: item.depth })
      cx += item.width + boulevard
      rowD = Math.max(rowD, item.depth)
    }

    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
    for (const b of placedBoxes) {
      minX = Math.min(minX, b.x)
      maxX = Math.max(maxX, b.x + b.w)
      minZ = Math.min(minZ, b.z)
      maxZ = Math.max(maxZ, b.z + b.d)
    }
    const shiftX = (minX + maxX) * 0.5
    const shiftZ = (minZ + maxZ) * 0.5
    for (const b of placedBoxes) {
      origins.set(b.name, { ox: b.x - shiftX, oz: b.z - shiftZ })
    }
  }

  // Step 3: Emit new files and districts arrays cleanly
  const newFiles = snapshot.files.slice()
  const newDistricts: DistrictData[] = []

  for (const item of laidOut) {
    const origin = origins.get(item.district.name)
    if (!origin) continue
    for (const p of item.filePlacements) {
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
      subDistricts: updateSubDistrictBounds(item.district.subDistricts, item.subBounds, origin.ox, origin.oz),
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
