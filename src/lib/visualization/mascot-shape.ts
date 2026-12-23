import * as THREE from "three"
import { lightOn, outlinePoints, type Mascot, type MascotLayer } from "./mascots"

/** The field every shape is measured on, in face units. */
const STEP = 0.25
const LEFT = -8.75
const BOTTOM = -1.25
const COLUMNS = 71
const ROWS = 65
const NODES = COLUMNS * ROWS

/** How thick a face is for its width; 1 blows a circle up to a ball. The back is flatter. */
const FRONT = 0.62
const BACK = 0.45
/** How wide the round edge of a layer that lies on another is. */
const EDGE = 0.8
const ROUNDS = 90
/** Lines along the outline that the mesh follows, where the surface bends the most. */
const RINGS = [0, 0.05, 0.2, 0.5, Infinity]

const nodeX = (i: number) => LEFT + (i % COLUMNS) * STEP
const nodeY = (i: number) => BOTTOM + Math.floor(i / COLUMNS) * STEP
/** Right, left, up and down. */
const BESIDE = [1, -1, COLUMNS, -COLUMNS]

/** How far every node lies inside an outline; negative is outside. */
function insideBy(outline: readonly (readonly [number, number])[]): Float32Array {
  return Float32Array.from({ length: NODES }, (_, i) => {
    const [x, y] = [nodeX(i), nodeY(i)]
    let near = Infinity
    let inside = false
    for (let a = outline.length - 1, b = 0; b < outline.length; a = b++) {
      const [ax, ay] = outline[a]
      const [bx, by] = outline[b]
      const [dx, dy] = [bx - ax, by - ay]
      const part = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)))
      near = Math.min(near, (x - ax - dx * part) ** 2 + (y - ay - dy * part) ** 2)
      if (ay > y !== by > y && x < ax + ((y - ay) / dy) * dx) inside = !inside
    }
    return Math.sqrt(near) * (inside ? 1 : -1)
  })
}

/**
 * Blows an outline up like a balloon. The result times the distance to the outline is the
 * square of its height. This is a membrane under even pressure (`Δh² = -4`): a circle
 * becomes a ball and a wide shape a cushion, without the ridges a plain distance would
 * leave. Next to the outline the real distance to it counts, so the rim is as smooth as
 * the outline.
 */
function inflate(inside: Float32Array): Float32Array {
  const square = new Float32Array(NODES)
  const nodes: { i: number; reach: number[] }[] = []
  for (let i = 0; i < NODES; i++) {
    if (inside[i] <= 0) continue
    nodes.push({ i, reach: BESIDE.map((to) => (inside[i + to] > 0 ? 1 : Math.max(0.08, inside[i] / (inside[i] - inside[i + to])))) })
  }
  for (let round = 0; round < ROUNDS; round++) {
    for (const { i, reach: [e, w, n, s] } of nodes) {
      const sum =
        square[i + 1] / (e * (e + w)) + square[i - 1] / (w * (e + w)) + square[i + COLUMNS] / (n * (n + s)) + square[i - COLUMNS] / (s * (n + s))
      const next = (2 * STEP * STEP + sum) / (1 / (e * w) + 1 / (n * s))
      square[i] += (next - square[i]) * 1.86
    }
  }
  // It carries on outside, so that it can be read between a node inside and one outside.
  // A node on the outline itself says nothing about how the shape rises from there.
  const known = inside.map((by, i) => (by > STEP / 5 ? square[i] / by : 0))
  for (let ring = 0; ring < 2; ring++) {
    const before = known.slice()
    for (let i = COLUMNS; i < NODES - COLUMNS; i++) {
      if (before[i] > 0) continue
      const near = [...BESIDE, COLUMNS + 1, COLUMNS - 1, 1 - COLUMNS, -1 - COLUMNS].map((to) => before[i + to]).filter((own) => own > 0)
      if (near.length > 0) known[i] = near.reduce((sum, own) => sum + own, 0) / near.length
    }
  }
  return known
}

const slope = (values: ArrayLike<number>, i: number) => [
  (values[i + 1] - values[i - 1]) / (2 * STEP),
  (values[i + COLUMNS] - values[i - COLUMNS]) / (2 * STEP),
]

/** One surface of a face. */
interface Sheet {
  layer: number
  inside: Float32Array
  /** What a layer lies on; for a solid what `inflate` returns. */
  height: Float32Array
  /** What the way the surface faces follows from: the heights, for a solid their squares. */
  bend: Float32Array
  /** For a solid: its thickness, negative for the back. */
  depth?: number
  lift: number
}

/** How far a layer stands out here: it rises round from its outline, or sinks in slowly. */
function raised(inside: number, lift: number): number {
  const part = Math.min(1, Math.max(0, inside) / EDGE)
  return lift * (lift > 0 ? Math.sqrt(part * (2 - part)) : part * part * (3 - 2 * part))
}

/** Every surface of a face, from back to front. */
function sheetsOf(layers: readonly MascotLayer[]): Sheet[] {
  const sheets: Sheet[] = []
  let top = new Float32Array(NODES)
  layers.forEach(({ outline, lift }, layer) => {
    const inside = insideBy(outlinePoints(outline))
    if (lift === undefined) {
      const height = inflate(inside)
      const bend = height.map((rise, i) => rise * inside[i])
      sheets.push({ layer, inside, height, bend, depth: -BACK, lift: 0 }, { layer, inside, height, bend, depth: FRONT, lift: 0 })
      top = top.map((z, i) => Math.max(z, Math.sqrt(Math.max(0, bend[i])) * FRONT))
      return
    }
    const height = top.map((z) => z + 0.05)
    const bend = height.map((z, i) => z + raised(inside[i], lift))
    sheets.push({ layer, inside, height, bend, lift })
    top = top.map((z, i) => (inside[i] > 0 ? bend[i] : z))
  })
  return sheets
}

/** A place on a sheet: where it is, how far inside, how high and how the height changes there. */
type Point = number[]
const BY = 2

const between = (a: Point, b: Point, part: number): Point => a.map((own, k) => own + (b[k] - own) * part)

/** The part of a flat shape that lies further inside than `line`, or less far with `side` -1. */
function clip(shape: Point[], line: number, side: 1 | -1): Point[] {
  return shape.flatMap((a, k) => {
    const b = shape[(k + 1) % shape.length]
    const [da, db] = [(a[BY] - line) * side, (b[BY] - line) * side]
    const own = da >= 0 ? [a] : []
    return da >= 0 === db >= 0 ? own : [...own, between(a, b, da / (da - db))]
  })
}

const made = new WeakMap<MascotLayer["outline"], THREE.BufferGeometry>()

/** The solid of a face. Making one takes a few frames' time, so every colour of a face shares it. */
export function mascotGeometry({ layers }: Pick<Mascot, "layers">): THREE.BufferGeometry {
  let geometry = made.get(layers[0].outline)
  if (!geometry) made.set(layers[0].outline, (geometry = solid(layers)))
  return geometry
}

/**
 * A face as one solid. `tone` holds where on its colours a point lies, 0 to 1, and the
 * number of its layer.
 */
function solid(layers: Mascot["layers"]): THREE.BufferGeometry {
  const position: number[] = []
  const normal: number[] = []
  const tone: number[] = []
  const index: number[] = []
  const sheets = sheetsOf(layers)
  const facing = new THREE.Vector3()
  for (const { layer, inside, height, bend, depth, lift } of sheets) {
    const { outline, across } = layers[layer]
    const light = lightOn(outline)
    const [left, right] = [Math.min(...outline.map(([x]) => x)), Math.max(...outline.map(([x]) => x))]
    const over = depth !== undefined && depth < 0 ? [] : sheets.filter((other) => other.layer > layer && other.depth === undefined)
    const points = new Map<string, number>()

    const add = ([x, y, by, h, dx, dy, ...under]: Point) => {
      const key = `${x.toFixed(4)} ${y.toFixed(4)}`
      const known = points.get(key)
      if (known !== undefined) return known
      let z = h + raised(by, lift)
      if (depth === undefined) facing.set(-dx, -dy, 1)
      else {
        z = Math.sqrt(Math.max(0, h * by)) * depth
        facing.set((-dx * depth * depth) / 2, (-dy * depth * depth) / 2, z)
      }
      // What another layer lies on gives way, so that the layer can also lie deeper.
      over.forEach((other, k) => {
        const [covered, base] = [under[k * 2], under[k * 2 + 1]]
        if (covered > 0) z = Math.min(z, base + Math.min(0, other.lift) - 0.1)
      })
      points.set(key, position.length / 3)
      position.push(x, y, z)
      normal.push(...facing.normalize().toArray())
      tone.push(across ? (x - left) / (right - left) : Math.hypot(x - light.x, y - light.y) / light.reach, layer)
      return position.length / 3 - 1
    }

    for (let i = COLUMNS; i < NODES - 2 * COLUMNS; i++) {
      const column = i % COLUMNS
      const square = [i, i + 1, i + 1 + COLUMNS, i + COLUMNS]
      if (column === 0 || column > COLUMNS - 3 || square.every((at) => inside[at] <= 0)) continue
      const cell = square.map((at): Point => [
        nodeX(at),
        nodeY(at),
        inside[at],
        height[at],
        ...slope(bend, at),
        ...over.flatMap((other) => [other.inside[at], other.height[at]]),
      ])
      for (let ring = 1; ring < RINGS.length; ring++) {
        const band = clip(clip(cell, RINGS[ring - 1], 1), RINGS[ring], -1)
        if (band.length < 3) continue
        const around = band.map(add)
        for (let k = 2; k < around.length; k++) {
          const next = [around[k - 1], around[k]]
          index.push(around[0], ...(depth !== undefined && depth < 0 ? next.reverse() : next))
        }
      }
    }
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(position, 3))
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(normal, 3))
  geometry.setAttribute("tone", new THREE.Float32BufferAttribute(tone, 2))
  geometry.setIndex(index)
  return geometry
}
