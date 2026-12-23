import { CHARACTERS, INK, MASCOT_COLORS, mirrored, type Corner } from "./mascot-characters"

/**
 * Cody and the coding agents as faces, drawn for Agentcity. An agent's face follows its
 * own mascot or logo, and can be changed for one of our own characters
 * (`mascot-characters.ts`), as Cody's is. A face is a few soft shapes with flowing colours
 * and two eyes. The city turns the shapes into a solid (`mascot-shape.ts`), the flat views
 * and the panels show them as SVG.
 *
 * Lengths are in face units: a face is about 14 wide and 12 high. `x` runs from the
 * middle, `y` up from the bottom.
 */

/** A stroke with round ends. */
export type Stroke = readonly [x1: number, y1: number, x2: number, y2: number]

export interface MascotLayer {
  outline: readonly Corner[]
  /** Colours from the light at the upper left to the shade at the lower right, or from left to right. */
  colors: readonly string[]
  across?: boolean
  /** For a layer that lies on the others: how far it stands out, or how deep it lies when negative. */
  lift?: number
}

export interface MascotEyes {
  /** Where the right eye is and its size. The left eye mirrors it. */
  x: number
  y: number
  width: number
  height: number
  color: string
  /** Lines instead of round eyes, for an agent whose logo is a prompt. */
  strokes?: readonly Stroke[]
  /** The middle of the smile. */
  smile?: number
}

export interface Mascot {
  width: number
  height: number
  /** From back to front. */
  layers: readonly MascotLayer[]
  eyes: MascotEyes
}

function box(x: number, bottom: number, width: number, height: number, radius: number): Corner[] {
  const [left, right, top] = [x - width / 2, x + width / 2, bottom + height]
  return [[left, top, radius], [right, top, radius], [right, bottom, radius], [left, bottom, radius]]
}

function ellipse(x: number, y: number, rx: number, ry: number): Corner[] {
  return Array.from({ length: 8 }, (_, i) => {
    const turn = ((i + 0.5) / 8) * Math.PI * 2
    return [x + Math.sin(turn) * rx * 1.08, y + Math.cos(turn) * ry * 1.08, 99]
  })
}

/** A cloud: `count` balls of `radius` in a ring. */
function cloud(count: number, y: number, ring: number, radius: number): Corner[] {
  const share = Math.PI / count
  return Array.from({ length: count * 6 }, (_, i) => {
    const turn = ((i + 0.5) / 3 - 1) * share
    const off = (((i % 6) + 0.5) / 3 - 1) * share
    const reach = ring * Math.cos(off) + Math.sqrt(radius ** 2 - (ring * Math.sin(off)) ** 2)
    return [Math.sin(turn) * reach, y + Math.cos(turn) * reach, 99]
  })
}

const FACES: Record<string, Omit<Mascot, "width" | "height">> = {
  claude: {
    layers: [
      {
        outline: mirrored([
          [6, 12, 2],
          [6, 8.2, 0.6],
          [8, 8.2, 1.3],
          [8, 5, 1.3],
          [6, 5, 0.6],
          [6, 0, 0.8],
          [4.2, 0, 0.8],
          [4.2, 1.7, 0.5],
          [3.2, 1.7, 0.5],
          [3.2, 0, 0.8],
          [1.4, 0, 0.8],
          [1.4, 1.7, 0.5],
        ]),
        colors: ["#ffd3a0", "#f9ae80", "#ec8b65", "#dc6e51", "#c8584a", "#ae4848"],
      },
    ],
    eyes: { x: 2.4, y: 7.4, width: 2.4, height: 3.3, color: INK, smile: 5 },
  },
  codex: {
    layers: [
      { outline: cloud(7, 6.4, 4, 2.9), colors: ["#d3eaff", "#9fc4ff", "#6d98ff", "#4f6dfa", "#5550ea", "#7550e6"] },
    ],
    eyes: {
      x: 2.6,
      y: 6.4,
      width: 1.5,
      height: 3,
      color: "#ffffff",
      strokes: [[-3.6, 8.5, -1.5, 6.6], [-1.5, 6.6, -3.6, 4.7], [0.7, 4.7, 3.7, 4.7]],
    },
  },
  cursor: {
    layers: [
      {
        outline: mirrored([[0, 13, 1.4], [6, 9.7, 1.4], [6, 3.3, 1.4], [0, 0, 1.4]]),
        colors: ["#ffffff", "#eceef6", "#d5d9e8", "#bbc1d8", "#a2a9c8", "#8e96ba"],
      },
      { outline: [[0, 6.4, 0.2], [5.9, 9.65, 1.2], [5.9, 3.35, 1.4], [0, 0.1, 1.2]], colors: ["#a9b0c8", "#8b92ad", "#7a819e", "#8f97b6"], lift: 0 },
      { outline: mirrored([[0, 12.8, 1.2], [5.7, 9.7, 1.2], [0, 6.4, 0.6]]), colors: ["#ffffff", "#ffffff", "#eef0f8"], lift: 0 },
    ],
    eyes: { x: 2.4, y: 5.3, width: 2.3, height: 3.1, color: INK, smile: 2.9 },
  },
  opencode: {
    layers: [
      { outline: box(0, 0, 13, 12, 3), colors: ["#ffffff", "#f3f0f2", "#e0dce4", "#c9c5d6", "#b1aec8", "#9e9cbc"] },
      { outline: box(0, 2.4, 8.6, 7.2, 1.6), colors: ["#2a2730", "#1f1c24", "#26232e", "#3c3848"], lift: -0.7 },
    ],
    eyes: { x: 2, y: 6.6, width: 1.9, height: 2.9, color: "#f6f2f2", smile: 4 },
  },
  "gemini-cli": {
    layers: [
      {
        outline: mirrored([[0, 13.6, 1], [2.9, 9.3, 5], [7.5, 6.6, 1], [2.9, 3.9, 5], [0, -0.4, 1]]),
        colors: ["#3d8bff", "#5a90ff", "#7f8cf8", "#a184ee", "#c97fc4", "#ec8a7c"],
        across: true,
      },
    ],
    eyes: { x: 1.8, y: 6.9, width: 1.9, height: 2.7, color: INK, smile: 4.7 },
  },
  antigravity: {
    layers: [
      {
        outline: mirrored([[0, 12.8, 4], [4.4, 12.4, 4], [7.4, 0.6, 2], [4.4, -0.2, 1.7], [2.3, 4.6, 2.6], [0, 4.8, 2]]),
        colors: ["#f8bd3f", "#4cb86a", "#4a90f8", "#5b8cfa", "#9a78ee", "#f0644e"],
        across: true,
      },
    ],
    eyes: { x: 2, y: 8.8, width: 2.1, height: 2.9, color: INK, smile: 6.4 },
  },
  copilot: {
    layers: [
      { outline: box(0, 0, 14.4, 7.4, 3.2), colors: ["#f0d0ff", "#d3a2ff", "#b27df7", "#9166ee", "#7656e4", "#664ad2"] },
      { outline: mirrored([[5, 12.6, 4.6], [6.8, 4, 3]]), colors: ["#f3d8ff", "#cf9bfb", "#a878f2", "#8a62ea"] },
      { outline: box(0, 1.3, 10.6, 5.4, 2.3), colors: ["#241f36", "#1b1829", "#262139"], lift: -0.2 },
      { outline: mirrored([[0, 9.8, 1.2], [1.6, 11.4, 2], [6.9, 11.2, 2.4], [6.9, 6.3, 2.4], [1.5, 6.3, 1.8], [0, 8, 1.2]]), colors: ["#4a4266", "#322b4b", "#251f3a"], lift: 0.7 },
      { outline: box(3.9, 7.2, 4, 3.1, 1.5), colors: ["#d5f3ff", "#93d8ff", "#62b4ff"], lift: 0.35 },
      { outline: box(-3.9, 7.2, 4, 3.1, 1.5), colors: ["#d5f3ff", "#93d8ff", "#62b4ff"], lift: 0.35 },
    ],
    eyes: { x: 2.2, y: 4, width: 1.8, height: 2.6, color: "#6ff5b0" },
  },
  cline: {
    layers: [
      { outline: ellipse(0, 11.6, 1.7, 1.6), colors: ["#ffffff", "#e8e6f4", "#c9c5e2"] },
      { outline: box(0, 3.3, 15, 4.4, 1.9), colors: ["#d9d6ea", "#b9b4d4", "#a19bc4"] },
      { outline: mirrored([[5, 11, 4.6], [7, 5.2, 4], [5.2, 0, 4]]), colors: ["#ffffff", "#f0f2ff", "#dbdefb", "#c1c6f4", "#aaacec", "#a199e4"] },
    ],
    eyes: { x: 2.4, y: 6.1, width: 2.5, height: 3.4, color: INK, smile: 3.6 },
  },
  "roo-code": {
    layers: [
      {
        outline: mirrored([[0, 9.4, 2], [2.1, 9.5, 1], [3, 13.6, 1.6], [5.6, 13.4, 1.8], [5.4, 8, 3], [6, 4.4, 4], [3.6, 0, 3.6]]),
        colors: ["#ffd9a8", "#eeb27a", "#d89259", "#bf7544", "#a55f3b", "#8d4e38"],
      },
      { outline: ellipse(3.9, 11.3, 0.7, 1.6), colors: ["#ffe0c4", "#f6bd96"], lift: -0.1 },
      { outline: ellipse(-3.9, 11.3, 0.7, 1.6), colors: ["#ffe0c4", "#f6bd96"], lift: -0.1 },
      { outline: ellipse(0, 2.6, 2.9, 2.2), colors: ["#fff3e2", "#f7dcc0", "#eec7a2"], lift: 0.6 },
      { outline: ellipse(0, 3.7, 1.1, 0.75), colors: ["#4a3a3a", INK], lift: 0.5 },
    ],
    eyes: { x: 2.5, y: 6.7, width: 2.1, height: 2.9, color: INK },
  },
  windsurf: {
    layers: [
      {
        outline: [[-7.8, 0.9, 1.6], [-5.6, 4.9, 3], [0.8, 6.2, 3], [1.4, 8.6, 1.4], [-1.6, 9, 1.4], [-4.4, 7.6, 0.9], [-3.6, 11.4, 3.4], [0.6, 13.4, 4], [5.6, 11.8, 4], [6.6, 6, 5], [7.8, 0.3, 2], [0, 0, 3]],
        colors: ["#e0fff4", "#9cf2de", "#4fdcc4", "#1fbfb0", "#129cac", "#1c7ea8"],
      },
      { outline: [[-4.6, 8.2, 0.7], [-3.7, 11.5, 3], [0.6, 13.3, 3.6], [4.4, 12.6, 1.6], [0.8, 11.6, 3], [-2.2, 10.2, 2]], colors: ["#ffffff", "#f0fffb", "#d2faf0"], lift: 0.15 },
    ],
    eyes: { x: 2.2, y: 3.7, width: 2, height: 2.6, color: INK, smile: 1.6 },
  },
  goose: {
    layers: [
      { outline: mirrored([[4, 13.2, 5], [6.4, 6.4, 5], [5.2, 0, 4]]), colors: ["#ffffff", "#f3f8ff", "#dfeafc", "#c6d7f6", "#b1c0ee", "#a4ade4"] },
      { outline: mirrored([[0, 6.3, 1.6], [3.4, 5.2, 1.6], [2.6, 2.9, 1.6], [0, 2.3, 1.6]]), colors: ["#ffd27a", "#ffab42", "#f58a2c", "#e97526"], lift: 1 },
    ],
    eyes: { x: 2.5, y: 8.7, width: 2.3, height: 3.1, color: INK },
  },
  aider: {
    layers: [
      { outline: box(0, 0, 15, 12, 4), colors: ["#fdf9ec", "#efe9d8", "#dcd5c2", "#c5bea9", "#aba794", "#959482"] },
      { outline: box(0, 2, 11.4, 8, 2.8), colors: ["#1d3a2c", "#12251c", "#173024", "#23483a"], lift: -0.6 },
    ],
    eyes: {
      x: 3,
      y: 6.5,
      width: 1.4,
      height: 2.6,
      color: "#4cf09a",
      strokes: [[-3.8, 7.9, -2.2, 6.6], [-2.2, 6.6, -3.8, 5.3], [3.8, 7.9, 2.2, 6.6], [2.2, 6.6, 3.8, 5.3], [-0.6, 4.1, 0.6, 4.1]],
    },
  },
  amp: {
    layers: [
      {
        outline: [[0.8, 13, 1.6], [7.4, 13, 1.6], [4.4, 8.9, 1], [7.2, 8.7, 1.6], [-2.2, -0.2, 1.4], [-0.6, 4.4, 1], [-6.6, 4.6, 1.7]],
        colors: ["#ffd08a", "#ffa062", "#ff7446", "#f24f36", "#d93a36", "#ba2e3c"],
      },
    ],
    eyes: { x: 1.8, y: 8.1, width: 1.9, height: 2.6, color: INK, smile: 5.8 },
  },
  zed: {
    layers: [
      {
        outline: [[-6.4, 12.4, 1.8], [6.6, 12.4, 1.8], [6.6, 7.8, 1.8], [1.6, 4.2, 0.8], [6.6, 4.2, 1.6], [6.6, 0, 1.6], [-6.6, 0, 1.8], [-6.6, 4.2, 1.6], [-1, 7.6, 0.8], [-6.4, 7.6, 1.6]],
        colors: ["#b5dcff", "#77b2ff", "#3f86fa", "#2a66ea", "#2c4fd6", "#4243c4"],
      },
    ],
    eyes: { x: 2.3, y: 10.3, width: 1.9, height: 2.5, color: "#ffffff", smile: 8.2 },
  },
}

const ROBOT = {
  feeler: ellipse(0, 12, 1.3, 1.2),
  ears: box(0, 3.4, 15.4, 4, 1.8),
  head: box(0, 0, 13.4, 11.2, 4.2),
  visor: box(0, 2.6, 10, 5.8, 2.4),
  eyes: { x: 2.1, y: 5.8, width: 1.8, height: 2.7, color: "#ffffff", smile: 3.5 },
}

/** Any other agent: a small robot in the agent's colour. */
function robot(color: string): Omit<Mascot, "width" | "height"> {
  const own = [0.65, 0.4, 0.15, 0, -0.14, -0.28].map((light) => tone(color, light))
  return {
    layers: [
      { outline: ROBOT.feeler, colors: own.slice(0, 4) },
      { outline: ROBOT.ears, colors: ["#c3c8d8", "#949bb2", "#7b829c"] },
      { outline: ROBOT.head, colors: own },
      { outline: ROBOT.visor, colors: ["#272a3a", "#1a1c28", "#2b2f42"], lift: -0.6 },
    ],
    eyes: ROBOT.eyes,
  }
}

/** Lighter towards warm white, darker towards night blue, the way a painter shades. */
export function tone(hex: string, light: number): string {
  const target = light > 0 ? [255, 250, 238] : [24, 20, 62]
  const part = Math.min(1, Math.abs(light))
  const channel = (i: number) => {
    const own = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16)
    return Math.round(own + (target[i] - own) * part).toString(16).padStart(2, "0")
  }
  return `#${channel(0)}${channel(1)}${channel(2)}`
}

/** The box every face fits in, standing on the origin. */
export const MASCOT_BOX = { width: 16, height: 14 }

const brightness = (hex: string) => [0.3, 0.59, 0.11].reduce((sum, part, i) => sum + part * parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16), 0)

/** A face in other colours: every light shape takes the shade that is as bright as its own. */
function recolored(layers: readonly MascotLayer[], shades: readonly string[]): MascotLayer[] {
  const isBody = ({ colors, lift }: MascotLayer) => !lift && Math.max(...colors.map(brightness)) > 120
  const all = layers.filter(isBody).flatMap(({ colors }) => colors.map(brightness))
  const [darkest, lightest] = [Math.min(...all), Math.max(...all)]
  const shade = (color: string) => shades[Math.round(((lightest - brightness(color)) / (lightest - darkest || 1)) * (shades.length - 1))]
  return layers.map((layer) => (isBody(layer) ? { ...layer, colors: layer.colors.map(shade) } : layer))
}

/** How an agent looks: its colour, and the character it wears when it does not show its own face. */
export interface MascotLook {
  color?: string
  icon?: string
}

/** The face of an agent. One without a face of its own is a robot. */
export function mascotFor(agentId: string, { color, icon }: MascotLook = {}): Mascot {
  const shades = MASCOT_COLORS.find(({ value }) => value === color)?.shades
  const character = CHARACTERS.find(({ id }) => id === icon)
  const face = character
    ? { layers: [{ outline: character.outline, colors: shades ?? character.shades }], eyes: character.eyes }
    : (FACES[agentId] ?? robot(color || "#8f97b6"))
  const layers = shades && !character ? recolored(face.layers, shades) : face.layers
  const corners = layers.flatMap(({ outline }) => outline)
  return {
    layers,
    eyes: face.eyes,
    width: Math.max(...corners.map(([x]) => Math.abs(x))) * 2,
    height: Math.max(...corners.map(([, y]) => y)),
  }
}

/** The two points beside each corner where its curve starts and ends. */
function curves(outline: readonly Corner[]) {
  return outline.map(([x, y, radius], i) => {
    const towards = ([ox, oy]: Corner) => {
      const length = Math.hypot(ox - x, oy - y)
      const part = Math.min(radius, length / 2) / length
      return [x + (ox - x) * part, y + (oy - y) * part] as const
    }
    return {
      from: towards(outline[(i + outline.length - 1) % outline.length]),
      corner: [x, y] as const,
      to: towards(outline[(i + 1) % outline.length]),
    }
  })
}

/** Where the light falls on an outline, and how far it is from there to the deepest colour. */
export function lightOn(outline: readonly Corner[]) {
  const [xs, ys] = [outline.map(([x]) => x), outline.map(([, y]) => y)]
  const [left, right, bottom, top] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
  const [x, y] = [left + (right - left) * 0.1, bottom + (top - bottom) * 0.72]
  return { x, y, reach: Math.max(...outline.map(([cx, cy]) => Math.hypot(cx - x, cy - y))) }
}

const at = (point: readonly [number, number]) => `${+point[0].toFixed(2)} ${+(-point[1]).toFixed(2)}`

/** An outline as an SVG path. SVG has `y` down, so the face stands above the origin. */
export function outlinePath(outline: readonly Corner[]): string {
  const steps = curves(outline).map(({ from, corner, to }) => `${at(from)}Q${at(corner)} ${at(to)}`)
  return `M${steps.join("L")}Z`
}

const CURVE_STEPS = 7

/** An outline as points close enough together to look round. */
export function outlinePoints(outline: readonly Corner[]): [number, number][] {
  return curves(outline).flatMap(({ from, corner, to }) =>
    Array.from({ length: CURVE_STEPS + 1 }, (_, i): [number, number] => {
      const t = i / CURVE_STEPS
      const mix = (axis: 0 | 1) => (1 - t) ** 2 * from[axis] + 2 * t * (1 - t) * corner[axis] + t * t * to[axis]
      return [mix(0), mix(1)]
    }),
  )
}

export const MASCOT_IDS = Object.keys(FACES)
