import * as THREE from "three"
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js"
import type { FileData } from "@/lib/types/city"
import { buildFolderColorMap, getFolderAreas, getInternalFolderKey } from "@/lib/district-colors"
import { getBuildingWidth, ISLAND_PLAZA_Y } from "./building-dimensions"
import { buildLoftedGeometry, buildRoundedHullContour, distToSegmentSq, pointInPolygon, seeded, type Point2D } from "./island-geometry"
import type { SceneryKit } from "./scenery-kit"
import { bench, tree, type SceneryColors } from "./scenery-props"

export type GroundFile = Pick<FileData, "path" | "district" | "position" | "width" | "functions">

export interface Park extends Point2D {
  r: number
  seed: number
}

const PART_Y = 0.045
const MAX_PARKS = 16
/** Far enough apart that parks stay landmarks instead of turning into a pattern. */
const PARK_SPACING = 9
/** Only ground this open becomes a park, so none ever stands between the files of a folder. */
const PARK_SIZES = [4.4, 3.2, 2.3]

/** Answers "is there room for a circle here?" against circles added so far, without trying them all. */
class Occupied {
  private cells = new Map<string, { p: Point2D; r: number }[]>()
  private widest = 0

  add(p: Point2D, r: number) {
    this.widest = Math.max(this.widest, r)
    const key = `${Math.floor(p.x / 4)},${Math.floor(p.z / 4)}`
    const cell = this.cells.get(key)
    if (cell) cell.push({ p, r })
    else this.cells.set(key, [{ p, r }])
  }

  hasRoom(p: Point2D, r: number): boolean {
    const reach = r + this.widest
    for (let x = Math.floor((p.x - reach) / 4); x <= Math.floor((p.x + reach) / 4); x++) {
      for (let z = Math.floor((p.z - reach) / 4); z <= Math.floor((p.z + reach) / 4); z++) {
        for (const other of this.cells.get(`${x},${z}`) ?? []) {
          if (Math.hypot(p.x - other.p.x, p.z - other.p.z) < r + other.r) return false
        }
      }
    }
    return true
  }
}

/** Where a round lawn fits between the buildings and the edge of the deck, large ones first. */
export function findParks(files: readonly GroundFile[], decks: readonly Point2D[][]): Park[] {
  const taken = new Occupied()
  for (const f of files) taken.add(f.position, getBuildingWidth(f) * 0.56 + 0.7)

  const parks: Park[] = []
  for (const r of PARK_SIZES) {
    for (const deck of decks) {
      const xs = deck.map((p) => p.x)
      const zs = deck.map((p) => p.z)
      const step = r * 0.8
      for (let x = Math.min(...xs) + r; x < Math.max(...xs); x += step) {
        for (let z = Math.min(...zs) + r; z < Math.max(...zs); z += step) {
          if (parks.length >= MAX_PARKS) return parks
          const p = { x, z }
          if (!taken.hasRoom(p, r) || !pointInPolygon(x, z, deck)) continue
          const shore = (r + 0.5) ** 2
          if (deck.some((a, i) => distToSegmentSq(x, z, a.x, a.z, deck[(i + 1) % deck.length].x, deck[(i + 1) % deck.length].z) < shore)) continue
          taken.add(p, r + PARK_SPACING)
          parks.push({ x, z, r, seed: Math.round(x * 73 + z * 139) })
        }
      }
    }
  }
  return parks
}

/** A slab under a group of files. `aTint` is its colour and how strongly that shows; the rim shows it most. */
function plot(files: readonly GroundFile[], hex: string, top: number, margin: number, strength: number): THREE.BufferGeometry {
  let [x0, x1, z0, z1] = [Infinity, -Infinity, Infinity, -Infinity]
  for (const f of files) {
    const half = getBuildingWidth(f) / 2
    x0 = Math.min(x0, f.position.x - half)
    x1 = Math.max(x1, f.position.x + half)
    z0 = Math.min(z0, f.position.z - half)
    z1 = Math.max(z1, f.position.z + half)
  }
  const corners = [{ x: x0, z: z0 }, { x: x1, z: z0 }, { x: x1, z: z1 }, { x: x0, z: z1 }]
  const ring = (grow: number) => buildRoundedHullContour(corners, grow, 0.5)
  const face = buildLoftedGeometry([{ contour: ring(margin - 0.12), y: top }], true)
  const rim = buildLoftedGeometry(
    [{ contour: ring(margin - 0.12), y: top }, { contour: ring(margin), y: top }, { contour: ring(margin), y: 0 }],
    false
  )
  const color = new THREE.Color(hex)
  for (const [part, share] of [[face, strength], [rim, 0.85]] as const) {
    const tint = new Float32Array(part.getAttribute("position").count * 4)
    for (let i = 0; i < tint.length; i += 4) tint.set([color.r, color.g, color.b, share], i)
    part.setAttribute("aTint", new THREE.BufferAttribute(tint, 4))
  }
  const slab = mergeGeometries([face, rim])
  face.dispose()
  rim.dispose()
  return slab
}

/**
 * The ground as a map of the project: a plot in its own colour under every
 * folder, on a wider, fainter one under the part of the project it belongs to.
 */
export function buildPlots(snapshot: { files: readonly GroundFile[] }): THREE.BufferGeometry | null {
  const { files } = snapshot
  if (files.length === 0) return null
  const areaOf = getFolderAreas(snapshot)
  const colors = buildFolderColorMap(snapshot)
  const folders = new Map<string, GroundFile[]>()
  const parts = new Map<string, GroundFile[]>()
  for (const f of files) {
    const folder = getInternalFolderKey(f)
    for (const [groups, name] of [[folders, folder], [parts, areaOf.get(folder)!]] as const) {
      const key = `${f.district}::${name}`
      const members = groups.get(key)
      if (members) members.push(f)
      else groups.set(key, [f])
    }
  }
  const slabs: THREE.BufferGeometry[] = []
  for (const members of folders.values()) {
    slabs.push(plot(members, colors.get(getInternalFolderKey(members[0]))!, ISLAND_PLAZA_Y, 0.46, 0.3))
  }
  for (const members of parts.values()) {
    // A part with a single folder is that folder's plot already
    if (new Set(members.map(getInternalFolderKey)).size === 1) continue
    const area = areaOf.get(getInternalFolderKey(members[0]))!
    const color = colors.get(area) ?? colors.get(getInternalFolderKey(members[0]))!
    slabs.push(plot(members, color, PART_Y, 1.05, 0.16))
  }
  const plots = mergeGeometries(slabs)
  slabs.forEach((slab) => slab.dispose())
  return plots
}

/** Every building stands in its own soft shade. */
export function addBuildingShade(kit: SceneryKit, c: SceneryColors, files: readonly GroundFile[], y: number) {
  for (const f of files) {
    const width = getBuildingWidth(f)
    kit.at(f.position.x, y, f.position.z).pool(c.shade, [0, 0, 0], width * 2, width * 2, c.shadeStrength)
  }
}

/** A lawn in the shape of two overlapping circles, with a pond, a bench and a loose group of trees. */
export function addPark(kit: SceneryKit, c: SceneryColors, { x, z, r, seed }: Park) {
  const top = 0.12
  const ry = seeded(seed) * Math.PI * 2
  const lobes = [[-0.3, 0.7], [0.42, 0.56]] as const
  const place = () => kit.at(x, 0, z, ry)
  place()
  for (const [at, wide] of lobes) kit.solid("disc", c.curb, [at * r, 0, 0], [wide * 2 * r + 0.16, top - 0.03, wide * 2 * r + 0.16])
  for (const [at, wide] of lobes) kit.solid("disc", c.lawn, [at * r, 0, 0], [wide * 2 * r, top, wide * 2 * r])
  kit
    .solid("disc", c.curb, [0.44 * r, top - 0.05, 0.02 * r], [0.62 * r, 0.06, 0.5 * r])
    .solid("disc", c.water, [0.44 * r, top - 0.04, 0.02 * r], [0.54 * r, 0.06, 0.42 * r])
  const turned = (px: number, pz: number): Point2D => ({
    x: x + px * r * Math.cos(ry) + pz * r * Math.sin(ry),
    z: z - px * r * Math.sin(ry) + pz * r * Math.cos(ry),
  })
  const seat = turned(0.06, 0.3)
  bench(kit, c, seat.x, top, seat.z, ry)
  const trees = r > 3 ? 7 : 5
  for (let i = 0; i < trees; i++) {
    const s = seed + i * 29
    const turn = ((i + seeded(s) * 0.6) / trees) * Math.PI * 2
    const p = turned(-0.34 + Math.cos(turn) * (0.2 + seeded(s + 1) * 0.24), Math.sin(turn) * (0.2 + seeded(s + 1) * 0.28))
    tree(kit, c, p.x, top, p.z, 1 + seeded(s + 5) * 0.6, s, i % 3 === 2)
  }
}
