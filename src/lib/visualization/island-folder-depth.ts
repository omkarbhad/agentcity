import type { CitySnapshot, DistrictData } from "@/lib/types/city"
import { MAX_ISLANDS } from "./island-geometry"

export type IslandFolderDepth = 1 | 2 | 3

const ROOT_GROUP = "(root)"
const FALLBACK_COLORS = [
  "#3b82f6",
  "#10b981",
  "#f59e0b",
  "#ef4444",
  "#8b5cf6",
  "#06b6d4",
  "#ec4899",
  "#84cc16",
]

const DEPTH_CACHE = new WeakMap<CitySnapshot, Partial<Record<IslandFolderDepth, CitySnapshot>>>()

/**
 * Returns the folder prefix key used to group a file into an island at `depth`.
 * Shallow files clamp to their deepest parent folder (never the filename), and
 * root-level files group under `"(root)"`. In the city of one folder, depth counts from the
 * `base` levels that all its files share.
 */
export function getFolderGroupKey(filePath: string, depth: IslandFolderDepth, base = 0): string {
  const safeDepth = depth === 2 || depth === 3 ? depth : 1
  const normalized = filePath.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "").replace(/^\/+/, "")
  const parts = normalized.split("/").filter(Boolean)
  if (parts.length <= 1) return ROOT_GROUP
  const folderParts = parts.slice(0, -1)
  const take = Math.max(1, Math.min(base + safeDepth, folderParts.length))
  return folderParts.slice(0, take).join("/")
}

function hashColor(name: string): string {
  let h = 0
  for (let i = 0; i < name.length; i++) {
    h = (h * 31 + name.charCodeAt(i)) >>> 0
  }
  return FALLBACK_COLORS[h % FALLBACK_COLORS.length]
}

/**
 * The island of each file at `depth`. In a project with too many folders for that,
 * only the largest get an island of their own; the rest stay with their top-level folder.
 */
function groupFiles(files: CitySnapshot["files"], depth: IslandFolderDepth, base: number): string[] {
  const keys = files.map((file) => getFolderGroupKey(file.path, depth, base))
  const sizes = new Map<string, number>()
  for (const key of keys) sizes.set(key, (sizes.get(key) ?? 0) + 1)
  if (sizes.size <= MAX_ISLANDS) return keys

  const topOf = (key: string) => key.split("/", base + 1).join("/")
  const room = MAX_ISLANDS - new Set([...sizes.keys()].map(topOf)).size
  const own = new Set([...sizes].sort(([, a], [, b]) => b - a).slice(0, Math.max(0, room)).map(([key]) => key))
  return keys.map((key) => (own.has(key) ? key : topOf(key)))
}

/**
 * Regroups a `CitySnapshot` so each folder prefix up to `depth` becomes its own
 * district (and therefore its own separated island in Archipelago layout).
 * Depth `1`, and a city that is not grouped by folder, come back as the same `snapshot`.
 */
export function regroupSnapshotByFolderDepth(
  snapshot: CitySnapshot,
  depth: IslandFolderDepth
): CitySnapshot {
  const safeDepth: IslandFolderDepth = depth === 2 || depth === 3 ? depth : 1
  if (safeDepth === 1 || snapshot.groupedBy) return snapshot

  const cachedByDepth = DEPTH_CACHE.get(snapshot)
  const hit = cachedByDepth?.[safeDepth]
  if (hit) return hit

  const colorByDistrict = new Map<string, string>()
  for (const d of snapshot.districts) {
    if (d.color) colorByDistrict.set(d.name, d.color)
  }

  const groupMeta = new Map<string, { color: string; files: string[] }>()
  const keys = groupFiles(snapshot.files, safeDepth, snapshot.folder?.split("/").length ?? 0)
  const nextFiles = snapshot.files.map((file, i) => {
    const key = keys[i]
    let meta = groupMeta.get(key)
    if (!meta) {
      // Exact matches keep the parent district's color; split child islands get
      // distinct deterministic colors so sibling islands are visually separable.
      const color = colorByDistrict.get(key) ?? hashColor(key)
      meta = { color, files: [] }
      groupMeta.set(key, meta)
    }
    meta.files.push(file.path)
    return file.district === key ? file : { ...file, district: key }
  })

  const nextDistricts: DistrictData[] = [...groupMeta.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, meta]) => ({
      name,
      color: meta.color,
      files: meta.files,
      bounds: { x: 0, z: 0, width: 1, depth: 1 },
    }))

  const result: CitySnapshot = {
    ...snapshot,
    files: nextFiles,
    districts: nextDistricts,
  }

  if (cachedByDepth) {
    cachedByDepth[safeDepth] = result
  } else {
    DEPTH_CACHE.set(snapshot, { [safeDepth]: result })
  }
  return result
}
