// District colours. The palette lives in Rust (crates/codecity-core/src/layout/color.rs);
// snapshots saved before a palette change carry older colours, so they are
// remapped here as they load, keeping each sub-district's hue/lightness offset.

/** Old neon palette, in palette order. */
const OLD = ["#00e5ff", "#00e676", "#448aff", "#ffea00", "#b388ff", "#ff9100", "#ff4081", "#1de9b6", "#aeea00", "#ff1744", "#8c9eff", "#ffc400"]
/** Calm palette used before the current one, also in palette order. */
const CALM = ["#38bdf8", "#34d399", "#60a5fa", "#fbbf24", "#a78bfa", "#fb923c", "#f472b6", "#2dd4bf", "#a3e635", "#fb7185", "#818cf8", "#facc15"]
/** Expanded 48-color 3-tier alternating-hue palette (keep in sync with color.rs DISTRICT_COLORS). */
export const DISTRICT_COLORS = [
  // Tier 1: Vivid primaries & secondaries (0..15)
  "#0ea5e9", "#f97316", "#10b981", "#ec4899", "#eab308", "#6366f1", "#ef4444", "#14b8a6",
  "#84cc16", "#a855f7", "#f59e0b", "#2563eb", "#e11d48", "#22c55e", "#d946ef", "#06b6d4",
  // Tier 2: Deep rich jewel tones (16..31)
  "#1d4ed8", "#c2410c", "#047857", "#be185d", "#a16207", "#4338ca", "#b91c1c", "#0f766e",
  "#4d7c0f", "#7e22ce", "#b45309", "#0369a1", "#9f1239", "#15803d", "#a21caf", "#0e7490",
  // Tier 3: Bright high-value luminous accents (32..47)
  "#7dd3fc", "#fdba74", "#6ee7b7", "#f9a8d4", "#fde047", "#a5b4fc", "#fca5a5", "#5eead4",
  "#bef264", "#d8b4fe", "#fcd34d", "#93c5fd", "#fda4af", "#86efac", "#f0abfc", "#67e8f9",
]

const NEON_REMAP = new Map(OLD.map((c, i) => [c, DISTRICT_COLORS[i]]))
const CALM_REMAP = new Map(CALM.map((c, i) => [c, DISTRICT_COLORS[i]]))

/**
 * The calm and current palettes share some colours, so a colour alone can't say
 * which palette made it. Districts are coloured in palette order, so count which
 * palette the district order matches; ties stay on the current palette.
 */
function isCalmSnapshot(districts: Colored[]): boolean {
  let calm = 0
  let current = 0
  districts.forEach((d, i) => {
    const c = d.color.toLowerCase()
    if (c === CALM[i % CALM.length]) calm++
    if (c === DISTRICT_COLORS[i % DISTRICT_COLORS.length]) current++
  })
  return calm > current
}

type Hsl = [number, number, number]

function toHsl(hex: string): Hsl {
  const n = parseInt(hex.replace("#", ""), 16)
  const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2
  if (max === min) return [0, 0, l]
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return [h / 6, s, l]
}

function toHex([h, s, l]: Hsl): string {
  const f = (n: number) => {
    const k = (n + h * 12) % 12
    const a = s * Math.min(l, 1 - l)
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, "0")
  }
  return `#${f(0)}${f(8)}${f(4)}`
}

interface Colored { color: string; subDistricts?: Colored[] }

/** Re-tint `node` (old palette) from `oldBase` → `newBase`, keeping its offset. */
function shift(node: Colored, oldBase: string, newBase: string) {
  const oldColor = node.color
  const [oh, , ol] = toHsl(oldBase), [ch, , cl] = toHsl(oldColor), [nh, ns, nl] = toHsl(newBase)
  node.color = toHex([(nh + (ch - oh) + 1) % 1, Math.min(1, Math.max(0.3, ns)), Math.min(0.8, Math.max(0.25, nl + (cl - ol)))])
  node.subDistricts?.forEach((child) => shift(child, oldColor, node.color))
}

/** In place: moves a snapshot from an older palette to the current one. */
export function recolorSnapshot<T>(snapshot: T): T {
  const districts = (snapshot as { districts?: Colored[] } | null)?.districts
  if (!districts) return snapshot
  const remap = isCalmSnapshot(districts) ? CALM_REMAP : NEON_REMAP
  districts.forEach((district) => {
    const next = remap.get(district.color.toLowerCase())
    if (!next) return
    const old = district.color
    district.color = next
    district.subDistricts?.forEach((sub) => shift(sub, old, next))
  })
  return snapshot
}

/** Return a vivid deterministic hex from the 48-color 3-tier palette, with 4-tier golden-angle HSL fallback. */
export function getFolderPaletteColor(index: number): string {
  if (index >= 0 && index < DISTRICT_COLORS.length) {
    return DISTRICT_COLORS[index]
  }
  const i = Math.abs(index)
  const h = (i * 0.61803398875) % 1
  const sTiers = [0.88, 0.76, 0.92, 0.7]
  const lTiers = [0.38, 0.52, 0.64, 0.74]
  const s = sTiers[i % sTiers.length]
  const l = lTiers[(i >> 2) % lTiers.length]
  return toHex([h, s, l])
}

const colorMetricsCache = new Map<string, { r: number; g: number; b: number; h: number; l: number }>()

function getColorMetrics(hex: string) {
  const cached = colorMetricsCache.get(hex)
  if (cached) return cached
  const n = parseInt(hex.replace("#", ""), 16)
  const r = ((n >> 16) & 255) / 255
  const g = ((n >> 8) & 255) / 255
  const b = (n & 255) / 255
  const [h, , l] = toHsl(hex)
  const m = { r, g, b, h, l }
  colorMetricsCache.set(hex, m)
  return m
}

type ColorMetrics = ReturnType<typeof getColorMetrics>

/** Perceptual color distance mixing redmean RGB, circular hue separation, and lightness contrast. */
export function colorDistanceSq(aHex: string, bHex: string): number {
  return metricsDistanceSq(getColorMetrics(aHex), getColorMetrics(bHex))
}

function metricsDistanceSq(a: ColorMetrics, b: ColorMetrics): number {
  const rmean = (a.r + b.r) * 0.5
  const dr = a.r - b.r
  const dg = a.g - b.g
  const db = a.b - b.b
  const rgbSq = (2 + rmean) * dr * dr + 4 * dg * dg + (3 - rmean) * db * db
  const rawDh = Math.abs(a.h - b.h)
  const dh = Math.min(rawDh, 1 - rawDh) * 2
  const dl = a.l - b.l
  return rgbSq + 2.8 * dh * dh + 2.2 * dl * dl
}

/** Resolve every file's full real folder path so folders at every nesting depth get unique colors. */
export function getInternalFolderKey(file: { path: string; district: string; subFolder?: string }): string {
  const parts = file.path.split("/")
  if (parts.length <= 1) return "(root)"
  return parts.slice(0, -1).join("/")
}

/** Palette candidates by index, with lowercase key and metrics, grown on demand. */
const paletteCandidates: { color: string; low: string; metrics: ColorMetrics }[] = []

function ensurePaletteCandidates(count: number) {
  for (let i = paletteCandidates.length; i < count; i++) {
    const color = getFolderPaletteColor(i)
    paletteCandidates.push({ color, low: color.toLowerCase(), metrics: getColorMetrics(color) })
  }
}

type FolderColorSnapshot = {
  districts: { name: string; color: string }[]
  files: { path: string; district: string; subFolder?: string; position?: { x: number; z: number } }[]
}

// Depends only on district names/order and file paths/positions, never on district colors.
const folderColorMapCache = new WeakMap<FolderColorSnapshot, Map<string, string>>()

/** Assign maximally contrasting colors from the 48-color palette to internal folders per island. */
export function buildIslandFolderColorMap(snapshot: FolderColorSnapshot): Map<string, string> {
  const cached = folderColorMapCache.get(snapshot)
  if (cached) return cached
  const map = new Map<string, string>()
  const foldersByDistrict = new Map<
    string,
    Map<string, { count: number; sumX: number; sumZ: number; posCount: number }>
  >()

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
      .sort((a, b) => {
        if (b.count !== a.count) return b.count - a.count
        return a.folderKey.localeCompare(b.folderKey)
      })

    const usedOnIsland = new Set<string>()
    const assignedOnIsland: { cx: number; cz: number; metrics: ColorMetrics }[] = []
    const candidateCount = Math.max(DISTRICT_COLORS.length + 48, sortedFolders.length * 2 + 24)
    ensurePaletteCandidates(candidateCount)
    const nearestNeighbors: { metrics: ColorMetrics; distSq: number }[] = []

    sortedFolders.forEach((folder, k) => {
      let chosen: string
      if (k === 0) {
        chosen = getFolderPaletteColor(dIdx)
      } else {
        // Up to 6 nearest already-colored neighbor folders on the same island, ties in assignment order
        nearestNeighbors.length = 0
        for (const item of assignedOnIsland) {
          const distSq = (item.cx - folder.cx) ** 2 + (item.cz - folder.cz) ** 2
          if (nearestNeighbors.length === 6 && distSq >= nearestNeighbors[5].distSq) continue
          let pos = Math.min(nearestNeighbors.length, 5)
          while (pos > 0 && nearestNeighbors[pos - 1].distSq > distSq) pos--
          if (nearestNeighbors.length === 6) nearestNeighbors.pop()
          nearestNeighbors.splice(pos, 0, { metrics: item.metrics, distSq })
        }

        let bestCandidate = ""
        let bestScore = -Infinity

        for (let ci = 0; ci < candidateCount; ci++) {
          const cand = paletteCandidates[ci]
          if (usedOnIsland.has(cand.low)) continue

          let minNeighborDist = Infinity
          for (let nIdx = 0; nIdx < nearestNeighbors.length; nIdx++) {
            const weight = nIdx < 2 ? 1.0 : 1.12
            const d = metricsDistanceSq(cand.metrics, nearestNeighbors[nIdx].metrics) * weight
            if (d < minNeighborDist) minNeighborDist = d
          }
          if (!Number.isFinite(minNeighborDist)) minNeighborDist = 10

          const globalUse = globalUsedCounts.get(cand.low) ?? 0
          const score = minNeighborDist - 0.35 * globalUse
          if (score > bestScore) {
            bestScore = score
            bestCandidate = cand.color
          }
        }

        chosen = bestCandidate || getFolderPaletteColor(k + snapshot.districts.length)
      }

      const low = chosen.toLowerCase()
      usedOnIsland.add(low)
      globalUsedCounts.set(low, (globalUsedCounts.get(low) ?? 0) + 1)
      assignedOnIsland.push({ cx: folder.cx, cz: folder.cz, metrics: getColorMetrics(chosen) })
      map.set(`${district.name}::${folder.folderKey}`, chosen)
    })
  })

  folderColorMapCache.set(snapshot, map)
  return map
}
