import * as THREE from "three"

/**
 * Collects the still scenery of the city (trees, piers, bridges, lamps, rocks)
 * into a few meshes. Each prop is a handful of small solids; drawing them one by
 * one costs a draw call each, while one merged, vertex-coloured mesh costs one
 * for everything.
 */

/** Unit solids: one wide, high and deep, standing on y = 0 around the origin. */
export type Solid = "box" | "post" | "taper" | "cone" | "rock" | "leaves" | "drum" | "disc" | "hull"

type Vec3 = readonly [number, number, number]

/** Seen from above: a pointed bow towards +z and a square stern. */
function hull(): THREE.BufferGeometry {
  const shape = new THREE.Shape()
  shape.moveTo(0, -0.5)
  shape.quadraticCurveTo(0.5, -0.24, 0.5, 0.12)
  shape.lineTo(0.42, 0.5)
  shape.lineTo(-0.42, 0.5)
  shape.lineTo(-0.5, 0.12)
  shape.quadraticCurveTo(-0.5, -0.24, 0, -0.5)
  return new THREE.ExtrudeGeometry(shape, { depth: 1, bevelEnabled: false, curveSegments: 4 }).rotateX(-Math.PI / 2)
}

/** The faces of a solid someone looking down at a city can see, scaled to the unit box. */
function unitSolid(source: THREE.BufferGeometry): Float32Array {
  const geometry = source.index ? source.toNonIndexed() : source
  geometry.computeBoundingBox()
  const { min, max } = geometry.boundingBox!
  const position = geometry.getAttribute("position")
  const seen: number[] = []
  const corner = new THREE.Vector3()
  for (let i = 0; i < position.count; i += 3) {
    const face: number[] = []
    let lowest = true
    for (let k = 0; k < 3; k++) {
      corner.fromBufferAttribute(position, i + k)
      const y = (corner.y - min.y) / Math.max(max.y - min.y, 1e-6)
      if (y > 1e-4) lowest = false
      face.push(corner.x / (max.x - min.x), y, corner.z / (max.z - min.z))
    }
    // The underside only ever faces the ground
    if (!lowest) seen.push(...face)
  }
  geometry.dispose()
  source.dispose()
  return new Float32Array(seen)
}

const BUILD: Record<Solid, () => THREE.BufferGeometry> = {
  box: () => new THREE.BoxGeometry(1, 1, 1),
  post: () => new THREE.CylinderGeometry(0.5, 0.5, 1, 6),
  taper: () => new THREE.CylinderGeometry(0.32, 0.5, 1, 8),
  cone: () => new THREE.CylinderGeometry(0, 0.5, 1, 7),
  rock: () => new THREE.DodecahedronGeometry(0.5, 0),
  leaves: () => new THREE.IcosahedronGeometry(0.5, 1),
  drum: () => new THREE.CylinderGeometry(0.5, 0.5, 1, 16),
  disc: () => new THREE.CylinderGeometry(0.5, 0.5, 1, 32),
  hull,
}
const units = new Map<Solid, Float32Array>()

function unit(solid: Solid): Float32Array {
  let found = units.get(solid)
  if (!found) {
    found = unitSolid(BUILD[solid]())
    units.set(solid, found)
  }
  return found
}

/** Solids darken a little towards the ground, as if they stood in their own shade. */
const FOOT_SHADE = 0.72

class Layer {
  positions: number[] = []
  colors: number[] = []
  uvs: number[] = []

  toGeometry(): THREE.BufferGeometry | null {
    if (this.positions.length === 0) return null
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(this.positions, 3))
    // Pools carry their strength as alpha and need a place on the soft-edged texture; solids need normals
    const flat = this.uvs.length > 0
    geometry.setAttribute("color", new THREE.Float32BufferAttribute(this.colors, flat ? 4 : 3))
    if (flat) geometry.setAttribute("uv", new THREE.Float32BufferAttribute(this.uvs, 2))
    else geometry.computeVertexNormals()
    return geometry
  }
}

export interface Scenery {
  /** Lit by the scene. */
  solids: THREE.BufferGeometry | null
  /** Lamps, lit windows, beacons: always at full colour. */
  lights: THREE.BufferGeometry | null
  /** Soft round patches on the ground: light under a lamp, shade under a building. */
  pools: THREE.BufferGeometry | null
}

export class SceneryKit {
  private solids = new Layer()
  private lights = new Layer()
  private pools = new Layer()
  private spot = new THREE.Matrix4()
  private local = new THREE.Matrix4()
  private turn = new THREE.Quaternion()
  private euler = new THREE.Euler()
  private point = new THREE.Vector3()
  private size = new THREE.Vector3()
  private palette = new Map<string, THREE.Color>()

  private colorOf(hex: string): THREE.Color {
    let color = this.palette.get(hex)
    if (!color) {
      color = new THREE.Color(hex)
      this.palette.set(hex, color)
    }
    return color
  }

  /** Everything added until the next call is placed relative to this spot, turned by `ry` and scaled. */
  at(x: number, y: number, z: number, ry = 0, scale = 1): this {
    this.spot.makeRotationY(ry).scale(this.size.setScalar(scale)).setPosition(x, y, z)
    return this
  }

  private push(layer: Layer, solid: Solid, hex: string, position: Vec3, size: Vec3, rotation: Vec3, tone: number, foot: number) {
    this.local
      .compose(
        this.point.set(...position),
        this.turn.setFromEuler(this.euler.set(...rotation)),
        this.size.set(...size)
      )
      .premultiply(this.spot)
    const color = this.colorOf(hex)
    const shape = unit(solid)
    for (let i = 0; i < shape.length; i += 3) {
      const shade = tone * (foot + (1 - foot) * shape[i + 1])
      this.point.set(shape[i], shape[i + 1], shape[i + 2]).applyMatrix4(this.local)
      layer.positions.push(this.point.x, this.point.y, this.point.z)
      layer.colors.push(color.r * shade, color.g * shade, color.b * shade)
    }
  }

  /** `position` is the middle of the foot; `tone` makes this one lighter or darker. */
  solid(solid: Solid, hex: string, position: Vec3, size: Vec3, { rotation = [0, 0, 0] as Vec3, tone = 1 } = {}): this {
    this.push(this.solids, solid, hex, position, size, rotation, tone, FOOT_SHADE)
    return this
  }

  light(solid: Solid, hex: string, position: Vec3, size: Vec3): this {
    this.push(this.lights, solid, hex, position, size, [0, 0, 0], 1, 1)
    return this
  }

  pool(hex: string, position: Vec3, width: number, depth: number, strength: number): this {
    const color = this.colorOf(hex)
    for (const [u, v] of [[0, 0], [0, 1], [1, 1], [0, 0], [1, 1], [1, 0]]) {
      this.point
        .set(position[0] + (u - 0.5) * width, position[1], position[2] + (v - 0.5) * depth)
        .applyMatrix4(this.spot)
      this.pools.positions.push(this.point.x, this.point.y, this.point.z)
      this.pools.colors.push(color.r, color.g, color.b, strength)
      this.pools.uvs.push(u, v)
    }
    return this
  }

  build(): Scenery {
    return { solids: this.solids.toGeometry(), lights: this.lights.toGeometry(), pools: this.pools.toGeometry() }
  }
}

export function buildScenery(fill: (kit: SceneryKit) => void): Scenery {
  const kit = new SceneryKit()
  fill(kit)
  return kit.build()
}

export function disposeScenery(scenery: Scenery) {
  scenery.solids?.dispose()
  scenery.lights?.dispose()
  scenery.pools?.dispose()
}
