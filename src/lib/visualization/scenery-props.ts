import type { SceneLook } from "@/lib/theme"
import { seeded } from "./island-geometry"
import type { SceneryKit } from "./scenery-kit"

/** The things that stand around the city. Each draws itself into a kit at a given spot. */

const NIGHT = {
  metal: "#5a6a88",
  lamp: "#ffdca8",
  glow: "#ffb45e",
  white: "#d6deea",
  trim: "#26324a",
  red: "#c2362f",
  glass: "#ffe0a3",
  wood: "#7a5c44",
  post: "#4d3a2c",
  trunk: "#5a4636",
  leaves: ["#2f7a55", "#3a8a5c", "#2a6b57", "#4b9360"],
  pines: ["#1f5e49", "#286b4f", "#1b5446"],
  lawn: "#285a40",
  curb: "#55637e",
  water: "#2c6f94",
  shade: "#02050c",
  shadeStrength: 0.5,
}

const DAY: typeof NIGHT = {
  metal: "#445067",
  lamp: "#fdf6e3",
  glow: "#ffb45e",
  white: "#ffffff",
  trim: "#24344f",
  red: "#d9382e",
  glass: "#27384f",
  wood: "#b58a5e",
  post: "#7a5a3c",
  trunk: "#7a5c46",
  leaves: ["#4f9a4c", "#66ac50", "#3f8a55", "#83b84f"],
  pines: ["#2f7350", "#3b8157", "#286649"],
  lawn: "#7db45f",
  curb: "#cfc9bd",
  water: "#6cbbd6",
  shade: "#1b2740",
  shadeStrength: 0.34,
}

/** Containers and parasols: a few strong colours, so the harbour and the beach are lively. */
const BRIGHT = ["#e2543f", "#2f8fd0", "#f2b134", "#2aa58a", "#e07a3a", "#7a67c7"]

export type SceneryColors = SceneLook["island"] & typeof NIGHT & { night: boolean }

export function sceneryColors(look: SceneLook, night: boolean): SceneryColors {
  return { ...look.island, ...(night ? NIGHT : DAY), night }
}

const pick = <T,>(list: readonly T[], seed: number): T => list[Math.floor(seeded(seed) * list.length)]

/** A round-headed tree, or a pine. `height` is from the ground to the tip. */
export function tree(kit: SceneryKit, c: SceneryColors, x: number, y: number, z: number, height: number, seed: number, pine = false) {
  const tone = 0.86 + seeded(seed + 1) * 0.28
  kit.at(x, y, z, seeded(seed + 2) * Math.PI * 2)
  if (pine) {
    const green = pick(c.pines, seed + 3)
    kit.solid("post", c.trunk, [0, 0, 0], [0.09 * height, 0.3 * height, 0.09 * height])
    for (const [foot, wide, tall] of [[0.16, 0.62, 0.42], [0.38, 0.48, 0.36], [0.6, 0.33, 0.4]]) {
      kit.solid("cone", green, [0, foot * height, 0], [wide * height, tall * height, wide * height], { tone: tone * (0.9 + foot * 0.4) })
    }
    return
  }
  const green = pick(c.leaves, seed + 3)
  kit.solid("taper", c.trunk, [0, 0, 0], [0.11 * height, 0.46 * height, 0.11 * height])
  kit.solid("leaves", green, [0, 0.34 * height, 0], [0.68 * height, 0.56 * height, 0.64 * height], { tone })
  const side = 0.17 * height
  kit.solid("leaves", green, [side, 0.56 * height, side * 0.4], [0.46 * height, 0.44 * height, 0.46 * height], { tone: tone * 1.1 })
}

export function shrub(kit: SceneryKit, c: SceneryColors, x: number, y: number, z: number, width: number, seed: number) {
  kit
    .at(x, y, z, seeded(seed) * Math.PI)
    .solid("leaves", pick(c.leaves, seed + 1), [0, -0.12 * width, 0], [width, 0.72 * width, 0.84 * width], { tone: 0.8 + seeded(seed + 2) * 0.3 })
}

/** A street lamp, with its light on the ground at night. */
export function lamp(kit: SceneryKit, c: SceneryColors, x: number, y: number, z: number, height = 0.72) {
  kit.at(x, y, z).solid("post", c.metal, [0, -0.1, 0], [0.055, height + 0.1, 0.055])
  const globe = [0.19, 0.19, 0.19] as const
  if (!c.night) {
    kit.solid("rock", c.lamp, [0, height - 0.03, 0], globe)
    return
  }
  kit.light("rock", c.lamp, [0, height - 0.03, 0], globe)
  kit.pool(c.glow, [0, 0.02, 0], 5, 5, 0.45)
}

export function bench(kit: SceneryKit, c: SceneryColors, x: number, y: number, z: number, ry: number) {
  kit
    .at(x, y, z, ry)
    .solid("box", c.metal, [0, 0, 0], [0.36, 0.09, 0.09])
    .solid("box", c.wood, [0, 0.09, 0], [0.46, 0.035, 0.17])
    .solid("box", c.wood, [0, 0.13, -0.085], [0.46, 0.11, 0.03])
}

export function parasol(kit: SceneryKit, c: SceneryColors, x: number, y: number, z: number, seed: number) {
  const color = pick(BRIGHT, seed)
  kit
    .at(x, y, z, seeded(seed + 1) * Math.PI * 2)
    .solid("post", c.white, [0, -0.1, 0], [0.035, 0.7, 0.035])
    .solid("cone", color, [0, 0.46, 0], [0.86, 0.22, 0.86])
    .solid("box", c.white, [0.46, 0, 0.12], [0.24, 0.05, 0.6])
    .solid("box", color, [0.46, 0.045, 0.2], [0.2, 0.012, 0.4], { tone: 1.1 })
}

/** Pointed towards +z, afloat at y = 0. About 2.8 long at scale 1. */
export function yacht(kit: SceneryKit, c: SceneryColors) {
  kit
    .solid("hull", c.trim, [0, -0.16, 0], [0.92, 0.22, 2.8])
    .solid("hull", c.white, [0, 0.04, 0], [0.96, 0.26, 2.9])
    .solid("box", c.wood, [0, 0.3, -0.84], [0.68, 0.02, 0.92])
    .solid("box", c.white, [0, 0.3, 0.04], [0.62, 0.24, 1.2])
    .solid("box", c.white, [0, 0.54, -0.1], [0.5, 0.1, 0.8])
    .solid("post", c.metal, [0, 0.62, -0.3], [0.04, 0.34, 0.04])
  // The band of windows under the bridge
  const pane = [0.65, 0.1, 1.0] as const
  if (!c.night) {
    kit.solid("box", c.glass, [0, 0.4, 0.12], pane)
    return
  }
  kit
    .light("box", c.glass, [0, 0.4, 0.12], pane)
    .light("rock", c.lamp, [0, 0.94, -0.3], [0.09, 0.09, 0.09])
    .light("rock", "#ef4444", [-0.36, 0.34, 0.5], [0.07, 0.07, 0.07])
    .light("rock", "#22c55e", [0.36, 0.34, 0.5], [0.07, 0.07, 0.07])
}

export function sailboat(kit: SceneryKit, c: SceneryColors, sail = c.white) {
  kit
    .solid("hull", c.red, [0, -0.14, 0], [0.74, 0.2, 2.2])
    .solid("hull", c.white, [0, 0.04, 0], [0.78, 0.2, 2.3])
    .solid("box", c.wood, [0, 0.22, -0.1], [0.4, 0.1, 0.9])
    .solid("post", c.metal, [0, 0.2, 0.18], [0.05, 2.1, 0.05])
    .solid("cone", sail, [0, 0.42, -0.36], [0.05, 1.8, 1.05])
    .solid("cone", sail, [0, 0.4, 0.62], [0.05, 1.35, 0.8], { tone: 0.92 })
  if (c.night) kit.light("rock", c.lamp, [0, 2.28, 0.18], [0.09, 0.09, 0.09])
}

/** A stack of shipping containers, `rows` side by side and up to `high` on top of each other. */
export function containers(kit: SceneryKit, x: number, y: number, z: number, rows: number, high: number, seed: number) {
  for (let row = 0; row < rows; row++) {
    const count = 1 + Math.floor(seeded(seed + row * 7) * high)
    for (let level = 0; level < count; level++) {
      kit.solid("box", pick(BRIGHT, seed + row * 13 + level * 5), [x + (row - (rows - 1) / 2) * 0.46, y + level * 0.4, z], [0.42, 0.38, 1.1])
    }
  }
}

/** A container ship, 10 long, pointed towards +z. */
export function cargoShip(kit: SceneryKit, c: SceneryColors, seed: number) {
  kit
    .solid("hull", c.red, [0, -0.5, 0], [2.1, 0.55, 10])
    .solid("hull", c.trim, [0, 0.05, 0], [2.16, 0.7, 10.2])
    .solid("box", c.white, [0, 0.75, -3.9], [1.7, 1.5, 0.9])
    .solid("box", c.white, [0, 2.0, -3.75], [2.1, 0.32, 0.6])
    .solid("post", c.red, [0, 2.25, -4.1], [0.4, 0.6, 0.4])
  for (let i = 0; i < 5; i++) containers(kit, 0, 0.75, -2.6 + i * 1.24, 4, 3, seed + i * 31)
  const bridge = [1.9, 0.14, 0.62] as const
  if (c.night) {
    kit.light("box", c.glass, [0, 2.06, -3.72], bridge)
    for (const y of [1.0, 1.4]) kit.light("box", c.glass, [0, y, -3.44], [1.3, 0.12, 0.04])
  } else kit.solid("box", c.glass, [0, 2.06, -3.72], bridge)
}

/** A quay crane reaching out over the water in +x, 4.6 high. */
export function crane(kit: SceneryKit, c: SceneryColors) {
  const legs = "#e8a33a"
  for (const x of [-0.7, 0.5]) {
    for (const z of [-0.8, 0.8]) kit.solid("box", legs, [x, 0, z], [0.16, 3.2, 0.16])
    kit.solid("box", legs, [x, 1.5, 0], [0.12, 0.12, 1.6])
  }
  for (const z of [-0.8, 0.8]) kit.solid("box", legs, [-0.1, 3.1, z], [1.5, 0.18, 0.18])
  kit
    .solid("box", legs, [1.3, 3.25, 0], [6.4, 0.24, 0.4])
    .solid("box", c.white, [-0.9, 3.45, 0], [1.0, 0.5, 0.7])
    .solid("box", legs, [0.5, 3.4, 0], [0.16, 1.5, 0.16])
    .solid("box", c.metal, [2.25, 4.12, 0], [3.7, 0.05, 0.05], { rotation: [0, 0, -0.37] })
    .solid("box", c.metal, [-0.6, 4.12, 0], [2.4, 0.05, 0.05], { rotation: [0, 0, 0.6] })
    .solid("box", c.metal, [2.9, 1.9, 0], [0.05, 1.4, 0.05])
    .solid("box", BRIGHT[1], [2.9, 1.5, 0], [0.42, 0.38, 1.1])
  if (c.night) kit.light("rock", "#ff6a4d", [0.5, 4.9, 0], [0.16, 0.16, 0.16]).light("rock", "#ff6a4d", [4.4, 3.5, 0], [0.13, 0.13, 0.13])
}
