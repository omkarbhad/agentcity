// District colours. The palette lives in Rust (crates/agentcity-core/src/layout/color.rs);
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

/** The folder a file stands in, as its full path, whatever the city is grouped by. */
export function getInternalFolderKey(file: { path: string }): string {
  const end = file.path.lastIndexOf("/")
  return end < 0 ? "(root)" : file.path.slice(0, end)
}

/** One calm colour per part of the project, all of similar weight. The largest part gets the first. */
export const AREA_COLORS = [
  "#4d8fe6", "#e88a4a", "#43ad82", "#9a7be0", "#d9ac42", "#2fa5b0",
  "#dd6d92", "#8db14c", "#d5645c", "#62b3e4", "#bd72c9", "#b08a68",
]
/** Loose files at the top: configuration rather than code. */
const ROOT_COLOR = "#8a97aa"
/** A folder with this share of all files is a part of its own; smaller ones wear a shade of their parent's colour. */
const AREA_SHARE = 0.03
const MIN_AREA_FILES = 4
const SHADES = [0, 0.08, -0.05, 0.04, -0.03]

function shade(hex: string, turn: number, lift: number): string {
  const [h, s, l] = toHsl(hex)
  return toHex([(h + turn) % 1, s, Math.min(0.82, Math.max(0.3, l + lift))])
}

type FolderSource = { files: readonly { path: string }[] }
type GroupedSource = { files: readonly { path: string; district: string }[]; groupedBy?: string }

// Both depend only on the file paths, so a folder keeps its place and colour in every layout and view
const folderAreaCache = new WeakMap<FolderSource, Map<string, string>>()
const folderColorCache = new WeakMap<FolderSource, Map<string, string>>()
const groupColorCache = new WeakMap<GroupedSource, Map<string, Map<string, string>>>()

/** Which large part of the project each folder with files belongs to; a large folder is its own. */
export function getFolderAreas(snapshot: FolderSource): Map<string, string> {
  const cached = folderAreaCache.get(snapshot)
  if (cached) return cached

  const parentOf = (folder: string) => folder.slice(0, Math.max(0, folder.lastIndexOf("/")))
  const areas = new Map<string, string>()
  const totals = new Map<string, number>()
  for (const file of snapshot.files) {
    const folder = getInternalFolderKey(file)
    areas.set(folder, folder)
    for (let f = folder; f; f = parentOf(f)) totals.set(f, (totals.get(f) ?? 0) + 1)
  }
  const least = Math.max(MIN_AREA_FILES, snapshot.files.length * AREA_SHARE)
  for (const folder of areas.keys()) {
    let area = folder
    while (area.includes("/") && totals.get(area)! < least) area = parentOf(area)
    areas.set(folder, area)
  }
  folderAreaCache.set(snapshot, areas)
  return areas
}

/**
 * Colours that say where a file belongs: every large part of the project has a
 * hue, and the small folders inside it are shades of that hue.
 */
export function buildFolderColorMap(snapshot: FolderSource): Map<string, string> {
  const cached = folderColorCache.get(snapshot)
  if (cached) return cached

  const areaOf = getFolderAreas(snapshot)
  const sizes = new Map<string, number>()
  for (const file of snapshot.files) {
    const area = areaOf.get(getInternalFolderKey(file))!
    sizes.set(area, (sizes.get(area) ?? 0) + 1)
  }
  const folders = new Map<string, string[]>()
  for (const folder of [...areaOf.keys()].sort()) {
    const area = areaOf.get(folder)!
    const members = folders.get(area)
    if (members) members.push(folder)
    else folders.set(area, [folder])
  }
  const colors = new Map<string, string>()
  if (sizes.delete("(root)")) colors.set("(root)", ROOT_COLOR)
  bySize(sizes).forEach((area, i) => {
    const base = areaColor(i)
    folders.get(area)!.forEach((folder, k) => colors.set(folder, k === 0 ? base : shade(base, 0, SHADES[k % SHADES.length])))
  })
  folderColorCache.set(snapshot, colors)
  return colors
}

const bySize = (sizes: Map<string, number>) =>
  [...sizes].sort(([a, x], [b, y]) => y - x || a.localeCompare(b)).map(([name]) => name)

/** The colour of the `i`th largest part. Past the last colour they start over, turned halfway to the next one. */
export function areaColor(i: number): string {
  const round = Math.floor(i / AREA_COLORS.length)
  return shade(AREA_COLORS[i % AREA_COLORS.length], round * 0.045, round % 2 === 0 ? 0 : 0.07)
}

/** One hue per file type or cluster, with the folders inside it in shades of that hue. */
function buildGroupColorMap(snapshot: GroupedSource): Map<string, Map<string, string>> {
  const cached = groupColorCache.get(snapshot)
  if (cached) return cached

  const sizes = new Map<string, number>()
  const folders = new Map<string, Set<string>>()
  for (const file of snapshot.files) {
    sizes.set(file.district, (sizes.get(file.district) ?? 0) + 1)
    const members = folders.get(file.district)
    if (members) members.add(getInternalFolderKey(file))
    else folders.set(file.district, new Set([getInternalFolderKey(file)]))
  }
  const colors = new Map<string, Map<string, string>>()
  bySize(sizes).forEach((district, i) => {
    const base = areaColor(i)
    colors.set(district, new Map([...folders.get(district)!].sort().map((folder, k) => [folder, shade(base, 0, SHADES[k % SHADES.length])])))
  })
  groupColorCache.set(snapshot, colors)
  return colors
}

/** The colour of `folder` where it stands in `district`: its own, or its group's in a city grouped another way. */
export function getFolderColor(snapshot: GroupedSource, folder: string, district: string): string | undefined {
  if (!snapshot.groupedBy) return buildFolderColorMap(snapshot).get(folder)
  return buildGroupColorMap(snapshot).get(district)?.get(folder)
}

/** The colour a file has wherever it is shown. */
export function getFileColor(snapshot: GroupedSource, file: { path: string; district: string }): string {
  return getFolderColor(snapshot, getInternalFolderKey(file), file.district) ?? ROOT_COLOR
}
