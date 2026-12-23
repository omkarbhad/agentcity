import * as THREE from "three"
import type { FileData } from "@/lib/types/city"
import type { VisualizationMode } from "@/components/city/use-city-store"
import { isCode, isUnused } from "@/lib/unused-files"

/** Clamp a value between min and max. */
export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

/** What files fade towards when others are in focus: the ground of each theme. */
export const DIMMED = { light: "#bcc4cf", dark: "#2a303b" }

/** Pictures, data and text have no code to measure: grey, so they are not mistaken for simple code. */
export const NOT_CODE = "#8d95a3"

/**
 * What the colours of each mode mean, from the first to the last. Each starts quiet and
 * ends loud: what is fine recedes, what needs a look stands out.
 */
export const COLOR_SCALES = {
  complexity: { from: "Simple", to: "Complex", colors: ["#7fb8a0", "#d8c26a", "#e39a4e", "#d9604c", "#b5303f"] },
  unused: { from: "Imported", to: "Nothing imports it", colors: ["#7d9aa6", "#d2504a"] },
  filesize: { from: "Short", to: "Long", colors: ["#6d9fd8", "#55b0a8", "#d9b756", "#d9604c"] },
  types: { from: "No types", to: "Many types", colors: ["#8792a2", "#c9b37a", "#dda63f", "#e0802e"] },
}

const RAMPS = Object.fromEntries(
  Object.entries(COLOR_SCALES).map(([mode, { colors }]) => [mode, colors.map((hex) => new THREE.Color(hex))])
) as Record<keyof typeof COLOR_SCALES, THREE.Color[]>

/** The colour at `t` (0 to 1) of a ramp. */
function mixRamp(out: THREE.Color, stops: THREE.Color[], t: number) {
  const at = clamp(t, 0, 1) * (stops.length - 1)
  const from = Math.min(Math.floor(at), stops.length - 2)
  return out.lerpColors(stops[from], stops[from + 1], at - from)
}

/**
 * The colour of a file's building: its folder's colour, or where the file stands on the scale of
 * the chosen mode. `dimTo` (see DIMMED) fades a file that is not in focus. `out` is reused when given.
 */
export function getBuildingColor(
  file: FileData,
  mode: VisualizationMode,
  folderColor: string,
  dimTo?: string,
  out = new THREE.Color()
): THREE.Color {
  const measured = mode === "dependencies" || mode === "filesize" || isCode(file.path)
  switch (measured ? mode : null) {
    case null:
      out.set(NOT_CODE)
      break
    case "complexity":
      mixRamp(out, RAMPS.complexity, file.complexity / 40)
      break
    case "filesize":
      // By how often the length doubles past 30 lines, or a few huge files would leave the rest alike
      mixRamp(out, RAMPS.filesize, Math.log2(Math.max(file.lines, 1) / 30) / 6)
      break
    case "unused":
      mixRamp(out, RAMPS.unused, isUnused(file) ? 1 : 0)
      break
    case "types":
      mixRamp(out, RAMPS.types, file.types.length / 6)
      break
    default:
      out.set(folderColor)
  }
  return dimTo ? out.lerp(_dim.set(dimTo), 0.9) : out
}

const _dim = new THREE.Color()

/** Quintic ease-out: fast start, smooth deceleration */
export function easeOutQuint(t: number): number {
  return 1 - Math.pow(1 - t, 5)
}
