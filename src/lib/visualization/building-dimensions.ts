import type { FileData } from "@/lib/types/city"
import type { TerrainStyle } from "@/lib/settings"

export const ISLAND_PLAZA_Y = 0.1
const MIN_BUILDING_HEIGHT = 0.72
export const CLASSIC_MIN_BUILDING_HEIGHT = 0.3
const MAX_BUILDING_HEIGHT = 30
const HEIGHT_EXPONENT = 0.7
const HEIGHT_DIVISOR = 11.6
/** Above this height a tower keeps growing, but at 40% of the rate. */
const HEIGHT_KNEE = 16
const HEIGHT_KNEE_SLOPE = 0.4

/**
 * Height grows with lines^0.7, so a file 10x larger stands about 5x taller.
 * (A linear scale turned large files into needles 20x taller than they are wide.)
 * Very large files are compressed further so one generated file does not dwarf the city.
 * Order is preserved: more lines is always taller. ~100 lines = 2.2, ~1000 = 10.8, ~2900 = 18.8, ~5000 = 21.
 * Keep in sync with `building_height` in crates/agentcity-core/src/layout/mod.rs.
 */
export function getBuildingHeight(file: Pick<FileData, "lines">, minHeight = MIN_BUILDING_HEIGHT): number {
  let height = Math.pow(Math.max(file.lines, 0), HEIGHT_EXPONENT) / HEIGHT_DIVISOR
  if (height > HEIGHT_KNEE) height = HEIGHT_KNEE + (height - HEIGHT_KNEE) * HEIGHT_KNEE_SLOPE
  return Math.max(minHeight, Math.min(MAX_BUILDING_HEIGHT, height))
}

/** The selected and the hovered building stand out by growing from the ground. */
export const SELECTED_SCALE = 1.1
export const HOVERED_SCALE = 1.05

/**
 * World-space Y coordinate of a building's rooftop, accounting for the island plaza
 * elevation when not on plain terrain. Matches both InstancedBuildings and
 * ClassicInstancedBuildings (which both use the 0.72 minimum height).
 */
export function getRooftopY(file: Pick<FileData, "lines">, terrainStyle: TerrainStyle): number {
  const baseY = terrainStyle === "plain" ? 0 : ISLAND_PLAZA_Y
  return baseY + getBuildingHeight(file)
}

/**
 * Footprint side. The layout exports the width it sized each lot for; snapshots
 * made before that only have room for the old function-count width.
 */
export function getBuildingWidth(file: Pick<FileData, "width" | "functions">): number {
  return file.width ?? Math.max(1, Math.min(2.2, 1 + file.functions.length * 0.12))
}
