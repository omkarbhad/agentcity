import type { TerrainStyle } from "@/lib/settings"
import { seeded, type BridgeSpan, type IslandPlan, type IslandPolygon, type Point2D } from "./island-geometry"
import type { SceneryKit } from "./scenery-kit"
import {
  cargoShip,
  containers,
  crane,
  lamp,
  parasol,
  sailboat,
  shrub,
  tree,
  yacht,
  type SceneryColors,
} from "./scenery-props"

/** Where everything along the shores goes: quays, beaches, cliffs, bridges, lighthouses and islets. */

/** Height of the promenade around a Harbor or Diorama island. */
const QUAY_Y = -0.06
const MAX_SPOTS_PER_SHORE = 150

interface ShoreSpot extends Point2D {
  /** Unit vector out to sea. */
  outX: number
  outZ: number
  /** Turn that points +z out to sea. */
  facing: number
}

/** Evenly spaced places along a closed shore (counter-clockwise from above), moved `inset` inland. */
export function shoreSpots(contour: readonly Point2D[], spacing: number, inset: number): ShoreSpot[] {
  const edges = contour.map((a, i) => {
    const b = contour[(i + 1) % contour.length]
    return { a, dx: b.x - a.x, dz: b.z - a.z, length: Math.hypot(b.x - a.x, b.z - a.z) }
  })
  const total = edges.reduce((sum, e) => sum + e.length, 0)
  const step = Math.max(spacing, total / MAX_SPOTS_PER_SHORE)
  const spots: ShoreSpot[] = []
  let next = step / 2
  for (const { a, dx, dz, length } of edges) {
    for (; next < length; next += step) {
      const outX = -dz / length
      const outZ = dx / length
      spots.push({
        x: a.x + (dx * next) / length - outX * inset,
        z: a.z + (dz * next) / length - outZ * inset,
        outX,
        outZ,
        facing: Math.atan2(outX, outZ),
      })
    }
    next -= length
  }
  return spots
}

/** A point `out` to sea and `along` the shore from a spot. */
function off(spot: ShoreSpot, out: number, along = 0): Point2D {
  return { x: spot.x + spot.outX * out + spot.outZ * along, z: spot.z + spot.outZ * out - spot.outX * along }
}

const near = (points: readonly Point2D[], p: Point2D, distance: number) =>
  points.some((q) => Math.hypot(q.x - p.x, q.z - p.z) < distance)

const bridgeHeads = (plan: IslandPlan) => plan.bridges.flatMap((b) => [b.start, b.end])

/** The middle of a long straight stretch of quay with open water in front, on the side the camera starts from if there is one. */
export function berth(plan: IslandPlan): { spot: ShoreSpot; length: number } | null {
  const [island] = [...plan.islands].sort((a, b) => b.radius - a.radius)
  if (!island) return null
  const heads = bridgeHeads(plan)
  const step = 1.5
  const spots = shoreSpots(island.outerContour, step, 0)
  let best: { spot: ShoreSpot; length: number } | null = null
  let bestScore = 0
  spots.forEach((spot, i) => {
    const straight = (k: number) => {
      const next = spots[(i + k + spots.length) % spots.length]
      return next.outX * spot.outX + next.outZ * spot.outZ > 0.98 && !near(heads, next, 3)
    }
    let reach = 0
    while (reach < 4 && straight(reach + 1) && straight(-reach - 1)) reach++
    const length = reach * 2 * step
    const score = length * (1.6 + spot.outX + spot.outZ)
    if (length < 6 || score <= bestScore) return
    const bow = off(spot, 4)
    const open = plan.islands.every(
      (other) => other === island || Math.hypot(other.center.x - bow.x, other.center.z - bow.z) > other.radius + 4
    )
    if (!open) return
    best = { spot, length }
    bestScore = score
  })
  return best
}

function pier(kit: SceneryKit, c: SceneryColors, spot: ShoreSpot, length: number, waterY: number, seed: number) {
  const width = 0.8
  const ry = spot.facing
  kit.at(spot.x, QUAY_Y, spot.z, ry)
  kit.solid("box", c.wood, [0, -0.24, length / 2 - 0.2], [width, 0.1, length + 0.4])
  kit.solid("box", c.wood, [0, -0.24, length], [width * 2.6, 0.1, width])
  for (let z = 0.8; z <= length; z += 1.2) {
    for (const x of [-width * 0.42, width * 0.42]) kit.solid("post", c.post, [x, waterY - 0.6, z], [0.12, -waterY + 0.55, 0.12])
  }
  const end = off(spot, length)
  lamp(kit, c, end.x, QUAY_Y - 0.14, end.z, 0.6)
  // Boats on both sides, bows to the open water
  let berthNo = 0
  for (let z = 1.1; z < length - 0.7; z += 1.05) {
    for (const side of [-1, 1]) {
      const s = seed + berthNo++ * 17
      if (seeded(s) < 0.22) continue
      const p = off(spot, z, side * (width / 2 + 0.85))
      kit.at(p.x, waterY + 0.08, p.z, ry + (side * Math.PI) / 2, 0.5)
      if (seeded(s + 1) > 0.45) sailboat(kit, c)
      else yacht(kit, c)
    }
  }
}

/** Harbor: a planted promenade, piers full of boats and a container berth. */
export function addHarbor(kit: SceneryKit, c: SceneryColors, plan: IslandPlan, waterY: number, trees: boolean) {
  const taken: Point2D[] = bridgeHeads(plan)

  const dock = berth(plan)
  if (dock) {
    const { spot } = dock
    const scale = Math.min(1, Math.max(0.55, dock.length / 11))
    const ship = off(spot, 1.7 * scale)
    kit.at(ship.x, waterY + 0.05, ship.z, spot.facing + Math.PI / 2, scale)
    cargoShip(kit, c, 41)
    for (const along of [-0.24, 0.2]) {
      const p = off(spot, -0.75 * scale, along * 10 * scale)
      kit.at(p.x, QUAY_Y, p.z, spot.facing - Math.PI / 2, scale)
      crane(kit, c)
      taken.push(p)
    }
    for (const along of [-0.44, -0.02, 0.42]) {
      const p = off(spot, -0.75 * scale, along * 10 * scale)
      kit.at(p.x, QUAY_Y, p.z, spot.facing, scale)
      containers(kit, 0, 0, 0, 3, 2, 60 + Math.round(along * 100))
      taken.push(p)
    }
  }

  for (const island of plan.islands) {
    if (plan.islands.length === 1 || island.radius > 11) {
      const wanted = plan.islands.length === 1 ? 4 : island.radius > 18 ? 2 : 1
      const quay = shoreSpots(island.outerContour, 1, 0)
      for (let k = 0; k < wanted; k++) {
        const first = Math.floor(((k + 0.2 + seeded(island.id * 71 + k * 37) * 0.6) / wanted) * quay.length)
        const spot = Array.from({ length: 12 }, (_, i) => quay[(first + i) % quay.length]).find((s) => !near(taken, s, 4.5))
        if (!spot) continue
        pier(kit, c, spot, 4 + seeded(island.id * 11 + k) * 1.6, waterY, island.id * 100 + k * 31)
        taken.push(spot)
      }
    }

    shoreSpots(island.outerContour, 3.5, 0.5).forEach((spot, i) => {
      if (near(taken, spot, 1.9)) return
      const seed = island.id * 419 + i * 11
      if (i % 2 === 0) lamp(kit, c, spot.x, 0, spot.z, 0.84)
      else if (trees) {
        const p = off(spot, -0.3)
        kit.at(p.x, QUAY_Y, p.z, spot.facing).solid("drum", c.curb, [0, 0, 0], [0.56, 0.12, 0.56])
        tree(kit, c, p.x, QUAY_Y + 0.08, p.z, 0.95 + seeded(seed + 1) * 0.35, seed)
      }
    })
  }
}

/** How strongly the woods grow in this direction from the middle of an island: below 0 is open beach. */
function grove(island: IslandPolygon, p: Point2D): number {
  const phase = seeded(island.id * 97 + 5) * Math.PI * 2
  const angle = Math.atan2(p.z - island.center.z, p.x - island.center.x)
  return Math.sin(angle * 2 + phase) + 0.45 * Math.sin(angle * 3 - phase * 0.7)
}

/** Coastal: woods on the headlands, parasols on the beaches between them, rocks and jetties at the water. */
export function addCoast(kit: SceneryKit, c: SceneryColors, plan: IslandPlan, waterY: number, trees: boolean) {
  const heads = bridgeHeads(plan)
  for (const island of plan.islands) {
    const { organicTurfContour: turf, organicBeachContour: beach } = island

    shoreSpots(turf, 1.05, 0.5).forEach((spot, i) => {
      const seed = island.id * 211 + i * 7
      const woods = grove(island, spot)
      if (near(heads, spot, 2.2)) return
      const p = off(spot, -seeded(seed + 9) * 0.6, (seeded(seed + 27) - 0.5) * 0.7)
      if (i % 6 === 0) lamp(kit, c, spot.x, -0.06, spot.z, 0.8)
      else if (!trees) return
      else if (woods > 0.1 && seeded(seed + 5) > 0.24) {
        tree(kit, c, p.x, -0.1, p.z, 1.0 + seeded(seed + 13) * 1.1, seed, seeded(seed + 14) > 0.42)
      } else if (seeded(seed + 6) > 0.5) shrub(kit, c, p.x, -0.08, p.z, 0.36 + seeded(seed + 8) * 0.3, seed)
    })

    // The sand slopes from the grass (-0.26) down to the edge of the beach (-0.88)
    const onSand = (i: number, share: number): Point2D & { y: number } => {
      const a = turf[i % turf.length]
      const b = beach[i % beach.length]
      return { x: a.x + (b.x - a.x) * share, y: -0.26 - 0.62 * share, z: a.z + (b.z - a.z) * share }
    }
    beach.forEach((edge, i) => {
      const seed = island.id * 100 + i * 3
      const woods = grove(island, edge)
      if (near(heads, edge, 2.6)) return
      if (woods > 0.35 && seeded(seed + 3) > 0.4) {
        const count = 1 + Math.floor(seeded(seed + 7) * 3)
        for (let k = 0; k < count; k++) {
          const s = seed + k * 53
          const size = (0.9 + seeded(s + 11) * 1.3) * (k === 0 ? 1 : 0.5)
          kit
            .at(edge.x + (seeded(s + 19) - 0.5) * 1.3, waterY - 0.25, edge.z + (seeded(s + 29) - 0.5) * 1.3, seeded(s + 43) * 6)
            .solid("rock", c.cliff, [0, 0, 0], [size, size * (0.5 + seeded(s + 37) * 0.35), size * 0.85], {
              rotation: [0.18, 0, 0.12],
              tone: 0.95 + seeded(s + 47) * 0.4,
            })
        }
      } else if (woods < -0.1) {
        const p = onSand(i, 0.45)
        if (seeded(seed + 5) > 0.42) parasol(kit, c, p.x, p.y + 0.02, p.z, seed)
        else if (seeded(seed + 6) > 0.7) {
          kit
            .at(p.x, p.y + 0.08, p.z, seeded(seed + 8) * 6)
            .solid("post", c.wood, [-0.5, 0, 0], [0.14, 1, 0.14], { rotation: [0, 0, -Math.PI / 2], tone: 1.2 })
        }
      }
    })

    if (island.radius >= 8) {
      const open = shoreSpots(beach, 1, 0.3).filter((s) => grove(island, s) < -0.2 && !near(heads, s, 4))
      for (let j = 0; j < Math.min(island.radius > 16 ? 2 : 1, open.length); j++) {
        const spot = open[Math.floor(((j + 0.4) / 2) * open.length)]
        const length = 3 + seeded(island.id * 41 + j * 19)
        kit.at(spot.x, 0, spot.z, spot.facing).solid("box", c.wood, [0, -0.68, length / 2 - 0.5], [0.7, 0.09, length])
        for (let z = 0.3; z < length; z += 0.9) {
          for (const x of [-0.3, 0.3]) kit.solid("post", c.post, [x, waterY - 0.7, z], [0.1, 1.3, 0.1])
        }
        for (const side of [-1, 1]) {
          const p = off(spot, length * (side < 0 ? 0.42 : 0.66), side * 0.95)
          kit.at(p.x, waterY + 0.08, p.z, spot.facing + side * 0.2, 0.55)
          if (side < 0) sailboat(kit, c)
          else yacht(kit, c)
        }
      }
    }
  }
}

/** Diorama: a garden terrace along the rim, ivy over the edge and boulders where the cliff meets the sea. */
export function addDiorama(kit: SceneryKit, c: SceneryColors, plan: IslandPlan, waterY: number, trees: boolean) {
  const heads = bridgeHeads(plan)
  for (const island of plan.islands) {
    shoreSpots(island.outerContour, 1.3, 0.34).forEach((spot, i) => {
      if (near(heads, spot, 2.4)) return
      const seed = island.id * 307 + i * 13
      if (i % 6 === 0) {
        lamp(kit, c, spot.x, 0, spot.z, 0.8)
        return
      }
      if (!trees) return
      kit
        .at(spot.x, QUAY_Y, spot.z, spot.facing)
        .solid("box", c.leaves[i % c.leaves.length], [0, 0, 0.06], [1.06, 0.2, 0.26], { tone: 0.8 + seeded(seed) * 0.2 })
      if (i % 3 === 1) {
        const p = off(spot, -0.5)
        tree(kit, c, p.x, QUAY_Y, p.z, 0.95 + seeded(seed + 1) * 0.6, seed, seeded(seed + 2) > 0.6)
      }
      if (seeded(seed + 3) > 0.45) {
        const drop = 0.5 + seeded(seed + 4) * 1.1
        const p = off(spot, 0.36)
        kit
          .at(p.x, -0.14 - drop, p.z, spot.facing)
          .solid("leaves", c.leaves[(i + 1) % c.leaves.length], [0, 0, 0], [0.5 + seeded(seed + 5) * 0.7, drop + 0.1, 0.24], { tone: 0.9 })
      }
    })
    // The cliff has drawn in to about nine tenths of the island by the time it reaches the water
    const foot = island.outerContour.map((p) => ({
      x: island.center.x + (p.x - island.center.x) * 0.9,
      z: island.center.z + (p.z - island.center.z) * 0.9,
    }))
    shoreSpots(foot, 2.2, 0).forEach((spot, i) => {
      const seed = island.id * 173 + i * 5
      if (seeded(seed) < 0.35) return
      const size = 0.9 + seeded(seed + 1) * 1.7
      kit.at(spot.x, waterY - 0.3, spot.z, seeded(seed + 2) * 6).solid("rock", c.cliff, [0, 0, 0], [size, size * 0.7, size * 0.8], {
        rotation: [0.15, 0, 0.1],
        tone: 0.8 + seeded(seed + 3) * 0.35,
      })
    })
  }
}

/** A straight bar between two points of the bridge's side view. */
function bar(kit: SceneryKit, color: string, from: [number, number], to: [number, number], z: number, thickness: number) {
  const dx = to[0] - from[0]
  const dy = to[1] - from[1]
  kit.solid("box", color, [from[0], from[1], z], [thickness, Math.hypot(dx, dy), thickness], { rotation: [0, 0, Math.atan2(-dx, dy)] })
}

/**
 * Bridges differ by what they carry: the busiest gets two cable towers, long ones
 * one tower or an arch, short ones are plain causeways. A lit lane marks imports.
 */
export function addBridges(kit: SceneryKit, c: SceneryColors, bridges: readonly BridgeSpan[], waterY: number) {
  const busiest = Math.max(0, ...bridges.map((b) => b.dependencyCount))
  const weight = (b: BridgeSpan) => b.dependencyCount * 4 + b.length
  const grandest = [...bridges].sort((a, b) => weight(b) - weight(a))[0]
  bridges.forEach((b, i) => {
    const place = () => kit.at((b.start.x + b.end.x) / 2, 0, (b.start.z + b.end.z) / 2, -b.angle)
    const L = b.length
    const side = b.width / 2 - 0.06
    const grand = b === grandest || (busiest > 0 && b.dependencyCount === busiest)
    const style = grand ? "towers" : L < 6.8 ? "plain" : i % 2 === 0 ? "tower" : "arch"

    place()
    kit.solid("box", c.bridge, [0, -0.14, 0], [L, 0.18, b.width])
    if (b.dependencyCount > 0) kit.light("box", c.bridgeGlow, [0, 0.04, 0], [L * 0.94, 0.02, Math.max(0.1, b.width * 0.08)])
    for (const z of [-side, side]) kit.solid("box", c.bridgeRail, [0, 0.04, z], [L, 0.13, 0.1])

    const piers = Math.max(2, Math.min(5, Math.floor(L / 4.4)))
    for (let p = 1; p <= piers; p++) {
      const x = (p / (piers + 1) - 0.5) * L * 0.84
      kit.solid("box", c.seawall, [x, waterY - 1.4, 0], [0.34, -waterY + 1.28, b.width * 0.72], { tone: 1.2 })
    }

    if (style === "arch") {
      const rise = Math.min(2.2, L * 0.2)
      const at = (t: number): [number, number] => [(t - 0.5) * L * 0.86, 0.1 + rise * 4 * t * (1 - t)]
      for (const z of [-side, side]) {
        for (let k = 0; k < 10; k++) {
          bar(kit, c.bridgeRail, at(k / 10), at((k + 1) / 10), z, 0.13)
          if (k > 0) bar(kit, c.bridgeRail, [at(k / 10)[0], 0.1], at(k / 10), z, 0.035)
        }
      }
    }
    const towers = style === "towers" ? [-0.24, 0.24] : style === "tower" ? [0] : []
    const height = style === "towers" ? Math.max(2.6, Math.min(5.2, L * 0.26)) : Math.max(2, Math.min(3.8, L * 0.2))
    for (const tower of towers) {
      const x = tower * L
      for (const z of [-side, side]) {
        kit.solid("box", c.bridgeRail, [x, -0.1, z], [0.18, height, 0.16], { tone: 1.15 })
        for (const reach of style === "towers" ? [0.08, 0.14, 0.2, 0.25] : [0.12, 0.22, 0.32]) {
          for (const way of [-1, 1]) bar(kit, c.bridgeRail, [x + way * reach * L, 0.12], [x, height - 0.2 - reach], z, 0.03)
        }
        if (c.night) kit.light("rock", "#ff6a4d", [x, height - 0.08, z], [0.14, 0.14, 0.14])
      }
      kit.solid("box", c.bridgeRail, [x, height - 0.3, 0], [0.14, 0.14, b.width])
      kit.solid("box", c.bridgeRail, [x, height * 0.55, 0], [0.12, 0.1, b.width])
    }

    const lamps = Math.min(8, Math.max(2, Math.round(L / 2.6)))
    for (let k = 0; k < lamps; k++) {
      const x = ((k + 0.5) / lamps - 0.5) * L
      const z = k % 2 === 0 ? side : -side
      const [cos, sin] = [Math.cos(b.angle), Math.sin(b.angle)]
      lamp(kit, c, (b.start.x + b.end.x) / 2 + x * cos - z * sin, 0.05, (b.start.z + b.end.z) / 2 + x * sin + z * cos, 0.5)
    }

    // Where the bridge lands: a stone apron with a zebra crossing
    for (const [head, way] of [[b.start, -1], [b.end, 1]] as const) {
      const x = head.x + Math.cos(b.angle) * way * 1.15
      const z = head.z + Math.sin(b.angle) * way * 1.15
      kit.at(x, 0, z, -b.angle).solid("box", c.seawall, [0, -0.04, 0], [1.3, 0.055, b.width * 1.12])
      for (let s = -2; s <= 2; s++) kit.solid("box", c.white, [0, 0.012, (s * b.width) / 5.2], [0.68, 0.012, b.width * 0.1])
    }
  })
}

/** The headlands of the two outermost smaller islands. */
export function lighthouseSpots(plan: IslandPlan, center: readonly [number, number], terrain: TerrainStyle): Point2D[] {
  if (plan.islands.length <= 1) return []
  const reach = (p: Point2D) => Math.hypot(p.x - center[0], p.z - center[1])
  const bySize = [...plan.islands].sort((a, b) => a.radius - b.radius)
  return bySize
    .slice(0, Math.max(2, bySize.length - 1))
    .sort((a, b) => reach(b.center) - reach(a.center))
    .slice(0, 2)
    .map((island) => {
      const shore = terrain === "organic" ? island.organicTurfContour : island.outerContour
      const tip = shore.reduce((far, p) => (reach(p) > reach(far) ? p : far))
      const inland = Math.hypot(island.center.x - tip.x, island.center.z - tip.z) || 1
      return {
        x: tip.x + ((island.center.x - tip.x) / inland) * 0.6,
        z: tip.z + ((island.center.z - tip.z) / inland) * 0.6,
      }
    })
}

/** Height of the lamp room above the headland; the turning beam starts there. */
export const LIGHTHOUSE_LAMP_Y = 2.7

export function addLighthouse(kit: SceneryKit, c: SceneryColors, { x, z }: Point2D) {
  kit
    .at(x, QUAY_Y, z)
    .solid("drum", c.curb, [0, 0, 0], [1.1, 0.2, 1.1])
    .solid("taper", c.white, [0, 0.2, 0], [0.86, 2.3, 0.86])
    .solid("drum", c.red, [0, 0.72, 0], [0.8, 0.42, 0.8])
    .solid("drum", c.red, [0, 1.56, 0], [0.68, 0.42, 0.68])
    .solid("drum", c.trim, [0, 2.44, 0], [0.74, 0.1, 0.74])
    .solid("cone", c.red, [0, 2.88, 0], [0.62, 0.32, 0.62])
  const room = [0.4, 0.36, 0.4] as const
  if (c.night) kit.light("drum", c.glass, [0, 2.54, 0], room).pool(c.glow, [0, 0.1, 0], 6, 6, 0.4)
  else kit.solid("drum", c.glass, [0, 2.54, 0], room)
}

/** Five small uninhabited islands out at sea. */
export function addIslets(kit: SceneryKit, c: SceneryColors, center: readonly [number, number], safeRadius: number, waterY: number, trees: boolean) {
  type Rock = [x: number, foot: number, z: number, wide: number, high: number, deep: number, green?: boolean]
  const kinds: Rock[][] = [
    [[-0.6, -0.9, 0.2, 2.4, 4.2, 2], [0.9, -0.7, -0.3, 1.8, 2.8, 1.7], [0.3, -0.5, 1.2, 1.6, 0.9, 1.4]],
    [[0, -0.4, 0, 6.8, 1.0, 4.2], [1.4, -0.3, 0.5, 2.2, 1.3, 1.8]],
    [[0, -0.6, 0, 6, 1.9, 4.8], [0.15, 0.4, -0.1, 4.6, 1.0, 3.8, true]],
    [[0, -1.2, 0, 3.6, 4.8, 3], [-1.4, -0.3, 0.7, 1.8, 1, 1.6]],
    [[-0.7, -0.5, 0, 4.8, 1.7, 4], [1.1, -0.6, 0.3, 3.2, 2.3, 2.8], [1.1, 0.8, 0.3, 2.4, 0.9, 2, true], [-0.9, 0.5, 0.1, 3.2, 0.8, 2.6, true]],
  ]
  kinds.forEach((rocks, i) => {
    const angle = 0.38 + i * 1.22
    const r = safeRadius + 18 + seeded(i * 61 + 2) * 22
    const x = center[0] + Math.cos(angle) * r
    const z = center[1] + Math.sin(angle) * r
    kit.at(x, waterY, z)
    for (const [rx, foot, rz, wide, high, deep, green] of rocks) {
      kit.solid("rock", green ? c.grass : c.cliff, [rx, foot, rz], [wide, high, deep], { rotation: [0.06, rx, -0.05], tone: green ? 1.1 : 1.05 })
    }
    const [top] = rocks.filter((rock) => rock[6])
    if (!trees || !top) return
    for (let k = 0; k < 5; k++) {
      const s = i * 90 + k * 13
      const spread = (seeded(s) - 0.5) * top[3] * 0.5
      tree(kit, c, x + top[0] + spread, waterY + top[1] + top[4] * 0.82, z + top[2] + (seeded(s + 1) - 0.5) * top[5] * 0.5, 1.1 + seeded(s + 2), s, k % 3 !== 0)
    }
  })
}
