import * as THREE from "three"

export type BuildingArchetype = 0 | 1 | 2 | 3 | 4
export const ARCHETYPE_COUNT = 5

/**
 * Shared procedural mesh builder for normalized unit buildings (x,z in [-0.5, 0.5], y in [-0.5, 0.5]).
 * Per-vertex attributes:
 *   - `aPart`: 0 = main facade/cladding, 1 = structural cornice/trim/accent, 2 = recessed lobby, 3 = roof deck
 *   - `aCurved`: 1 on cylindrical/curved facades (shader wraps windows cylindrically), 0 on planar walls
 */
class ArchMeshBuilder {
  positions: number[] = []
  normals: number[] = []
  parts: number[] = []
  curved: number[] = []

  pushTri(
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    nx: number, ny: number, nz: number,
    part: number,
    isCurved = 0
  ) {
    this.positions.push(ax, ay, az, bx, by, bz, cx, cy, cz)
    this.normals.push(nx, ny, nz, nx, ny, nz, nx, ny, nz)
    this.parts.push(part, part, part)
    this.curved.push(isCurved, isCurved, isCurved)
  }

  pushQuad(
    p0: [number, number, number],
    p1: [number, number, number],
    p2: [number, number, number],
    p3: [number, number, number],
    part: number,
    isCurved = 0
  ) {
    const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2]
    const vx = p2[0] - p0[0], vy = p2[1] - p0[1], vz = p2[2] - p0[2]
    let nx = uy * vz - uz * vy
    let ny = uz * vx - ux * vz
    let nz = ux * vy - uy * vx
    const len = Math.hypot(nx, ny, nz) || 1
    nx /= len; ny /= len; nz /= len
    this.pushTri(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2], nx, ny, nz, part, isCurved)
    this.pushTri(p0[0], p0[1], p0[2], p2[0], p2[1], p2[2], p3[0], p3[1], p3[2], nx, ny, nz, part, isCurved)
  }

  /** Axis-aligned box spanning [x0..x1, y0..y1, z0..z1]. */
  addBox(
    x0: number, x1: number,
    y0: number, y1: number,
    z0: number, z1: number,
    sidePart: number,
    topPart = 3,
    withTop = true,
    withBottom = false
  ) {
    // +X
    this.pushQuad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], sidePart)
    // -X
    this.pushQuad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], sidePart)
    // +Z
    this.pushQuad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], sidePart)
    // -Z
    this.pushQuad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], sidePart)
    if (withTop) {
      this.pushQuad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], topPart)
    }
    if (withBottom) {
      this.pushQuad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], sidePart)
    }
  }

  /**
   * Loft a closed CCW-from-above XZ polygon ring from y0 to y1, optionally with
   * a top cap and optional slant along X on the top ring.
   */
  addPrism(
    ringBottom: [number, number][],
    ringTop: [number, number][],
    y0: number,
    y1: number,
    sidePart: number,
    topPart = 3,
    isCurved = 0,
    withTop = true,
    slantX = 0
  ) {
    const n = ringBottom.length
    const topY = (x: number) => y1 - (x + 0.5) * slantX

    for (let i = 0; i < n; i++) {
      const next = (i + 1) % n
      const b0 = ringBottom[i]
      const b1 = ringBottom[next]
      const t0 = ringTop[i]
      const t1 = ringTop[next]

      const p0: [number, number, number] = [b0[0], y0, b0[1]]
      const p1: [number, number, number] = [b1[0], y0, b1[1]]
      const p2: [number, number, number] = [t1[0], topY(t1[0]), t1[1]]
      const p3: [number, number, number] = [t0[0], topY(t0[0]), t0[1]]

      if (isCurved) {
        // Smooth radial normals for curved glass drums
        const n0l = Math.hypot(b0[0], b0[1]) || 1
        const n1l = Math.hypot(b1[0], b1[1]) || 1
        const nx0 = b0[0] / n0l, nz0 = b0[1] / n0l
        const nx1 = b1[0] / n1l, nz1 = b1[1] / n1l
        this.positions.push(
          p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2],
          p0[0], p0[1], p0[2], p2[0], p2[1], p2[2], p3[0], p3[1], p3[2]
        )
        this.normals.push(
          nx0, 0, nz0, nx1, 0, nz1, nx1, 0, nz1,
          nx0, 0, nz0, nx1, 0, nz1, nx0, 0, nz0
        )
        this.parts.push(sidePart, sidePart, sidePart, sidePart, sidePart, sidePart)
        this.curved.push(1, 1, 1, 1, 1, 1)
      } else {
        this.pushQuad(p0, p1, p2, p3, sidePart, 0)
      }
    }

    if (withTop && n >= 3) {
      // Fan from centroid (all our prism cross-sections are convex)
      let cx = 0, cz = 0
      for (const [x, z] of ringTop) { cx += x; cz += z }
      cx /= n; cz /= n
      const cy = topY(cx)
      // Compute normal of top plane (0, 1, 0) tilted by slantX
      const nl = Math.hypot(slantX, 1)
      const tnx = slantX / nl
      const tny = 1 / nl
      for (let i = 0; i < n; i++) {
        const a = ringTop[i]
        const b = ringTop[(i + 1) % n]
        this.pushTri(cx, cy, cz, a[0], topY(a[0]), a[1], b[0], topY(b[0]), b[1], tnx, tny, 0, topPart, 0)
      }
    }
  }

  toGeometry(maxInstances: number): THREE.BufferGeometry {
    const geom = new THREE.BufferGeometry()
    geom.setAttribute("position", new THREE.Float32BufferAttribute(this.positions, 3))
    geom.setAttribute("normal", new THREE.Float32BufferAttribute(this.normals, 3))
    geom.setAttribute("aPart", new THREE.Float32BufferAttribute(this.parts, 1))
    geom.setAttribute("aCurved", new THREE.Float32BufferAttribute(this.curved, 1))
    const safe = Math.max(1, maxInstances)
    geom.setAttribute("aLit", new THREE.InstancedBufferAttribute(new Float32Array(safe).fill(1), 1))
    geom.computeBoundingBox()
    geom.computeBoundingSphere()
    return geom
  }
}

/** Octagonal chamfered-corner square ring (CCW from +Y, half-extent `r`, chamfer `c`). */
function chamferedRing(r: number, c: number): [number, number][] {
  const k = r - c
  return [
    [-k, r], [k, r],
    [r, k], [r, -k],
    [k, -r], [-k, -r],
    [-r, -k], [-r, k],
  ]
}

/** Regular N-gon circle ring (CCW from +Y, radius `r`). */
function circleRing(r: number, segments = 16): [number, number][] {
  const pts: [number, number][] = []
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2
    // CCW from +Y means x = cos(a), z = -sin(a)
    pts.push([Math.cos(a) * r, -Math.sin(a) * r])
  }
  return pts
}

/**
 * Archetype 0: Sculpted Octagonal / Chamfered-Corner Skyscraper
 * Recessed lobby + 4 corner columns + main octagonal shaft + protruding 3D cornice rings +
 * stepped narrower upper crown + crisp rooftop mechanical penthouse.
 */
function buildBeveledSkyscraper(maxInstances: number): THREE.BufferGeometry {
  const b = new ArchMeshBuilder()
  // Recessed dark glass ground-floor lobby
  const lobbyRing = chamferedRing(0.42, 0.08)
  b.addPrism(lobbyRing, lobbyRing, -0.5, -0.37, 2, 1, 0, false)
  // 4 corner structural columns framing the lobby
  const col = 0.085
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const cx = sx * 0.42
      const cz = sz * 0.42
      b.addBox(cx - col * 0.5, cx + col * 0.5, -0.5, -0.36, cz - col * 0.5, cz + col * 0.5, 1, 1, false)
    }
  }
  // Podium cornice slab
  const cornice0 = chamferedRing(0.49, 0.11)
  b.addPrism(cornice0, cornice0, -0.37, -0.34, 1, 1, 0, true)

  // Main chamfered tower shaft
  const shaft = chamferedRing(0.46, 0.11)
  b.addPrism(shaft, shaft, -0.34, 0.22, 0, 3, 0, true)

  // Protruding mid-shaft & upper architectural cornice bands
  const band = chamferedRing(0.485, 0.115)
  b.addPrism(band, band, -0.06, -0.04, 1, 1, 0, true)
  b.addPrism(band, band, 0.21, 0.24, 1, 1, 0, true)

  // Stepped narrower octagonal upper crown
  const crown = chamferedRing(0.35, 0.09)
  b.addPrism(crown, crown, 0.24, 0.46, 0, 3, 0, true)
  // Crown accent parapet collar
  const crownCap = chamferedRing(0.37, 0.095)
  b.addPrism(crownCap, crownCap, 0.455, 0.485, 1, 3, 0, true)
  // Subtle recessed rooftop mechanical penthouse
  const pent = chamferedRing(0.21, 0.05)
  b.addPrism(pent, pent, 0.485, 0.5, 1, 3, 0, true)

  return b.toGeometry(maxInstances)
}

/**
 * Archetype 1: Sleek Cylindrical Modern Glass Tower
 * Curved 16-sided glass drum with horizontal metallic spandrel rings & stepped top drum.
 */
function buildCylinderTower(maxInstances: number): THREE.BufferGeometry {
  const b = new ArchMeshBuilder()
  // Recessed cylindrical ground lobby
  const lobby = circleRing(0.40, 16)
  b.addPrism(lobby, lobby, -0.5, -0.38, 2, 1, 1, false)
  // Base podium ring
  const baseRing = circleRing(0.47, 16)
  b.addPrism(baseRing, baseRing, -0.38, -0.35, 1, 1, 1, true)

  // Main curved glass drum
  const mainDrum = circleRing(0.44, 16)
  b.addPrism(mainDrum, mainDrum, -0.35, 0.27, 0, 3, 1, true)

  // Protruding aluminum spandrel accent rings
  const spandrel = circleRing(0.465, 16)
  b.addPrism(spandrel, spandrel, -0.14, -0.122, 1, 1, 1, true)
  b.addPrism(spandrel, spandrel, 0.07, 0.088, 1, 1, 1, true)
  b.addPrism(spandrel, spandrel, 0.26, 0.285, 1, 1, 1, true)

  // Stepped upper glass crown drum
  const topDrum = circleRing(0.32, 16)
  b.addPrism(topDrum, topDrum, 0.285, 0.47, 0, 3, 1, true)
  // Top crown rim
  const topRim = circleRing(0.34, 16)
  b.addPrism(topRim, topRim, 0.465, 0.5, 1, 3, 1, true)

  return b.toGeometry(maxInstances)
}

/**
 * Archetype 2: Modern Slanted-Crown Glass Skyscraper
 * Clean chamfered tower with a dramatic diagonal glass roof cut + vertical corner fins.
 */
function buildSlantedTower(maxInstances: number): THREE.BufferGeometry {
  const b = new ArchMeshBuilder()
  // Recessed dark lobby
  const lobby = chamferedRing(0.41, 0.06)
  b.addPrism(lobby, lobby, -0.5, -0.38, 2, 1, 0, false)
  const collar = chamferedRing(0.47, 0.07)
  b.addPrism(collar, collar, -0.38, -0.35, 1, 1, 0, true)

  // Main tower rising into a dramatic architectural diagonal crown cut
  const shaft = chamferedRing(0.45, 0.07)
  b.addPrism(shaft, shaft, -0.35, 0.5, 0, 3, 0, true, 0.2)

  // Subtle protruding mid-tower architectural fascia ring
  const midBand = chamferedRing(0.472, 0.075)
  b.addPrism(midBand, midBand, 0.04, 0.065, 1, 1, 0, true)

  return b.toGeometry(maxInstances)
}

/**
 * Archetype 3: L-Shaped / Stepped-Terrace Modern Headquarters
 * Asymmetric two-wing architecture: lower terrace wing + taller primary wing with cantilevered overhang.
 */
function buildTerracedBlock(maxInstances: number): THREE.BufferGeometry {
  const b = new ArchMeshBuilder()
  // Ground plinth
  b.addBox(-0.48, 0.48, -0.5, -0.43, -0.48, 0.48, 1, 1, true)
  // Lower wide courtyard wing (full footprint up to 54% height)
  b.addBox(-0.46, 0.46, -0.43, 0.04, -0.46, 0.46, 0, 3, true)
  // Cantilevered terrace cornice around lower wing
  b.addBox(-0.485, 0.485, 0.03, 0.065, -0.485, 0.485, 1, 3, true)

  // Taller offset primary wing (back-left L-volume rising to full height)
  b.addBox(-0.45, 0.14, 0.065, 0.46, -0.45, 0.34, 0, 3, true)
  // Crisp cantilevered roof overhang on upper wing
  b.addBox(-0.475, 0.165, 0.455, 0.5, -0.475, 0.365, 1, 3, true)

  // Secondary lower mechanical / stair core on front-right terrace
  b.addBox(0.18, 0.42, 0.065, 0.24, -0.42, -0.06, 0, 3, true)
  b.addBox(0.165, 0.435, 0.23, 0.26, -0.435, -0.045, 1, 3, true)

  return b.toGeometry(maxInstances)
}

/**
 * Archetype 4: Modern Sculpted Pavilion / Studio (for small files, docs, configs, scripts)
 * Replaces flat cubes with crisp chamfered studio blocks topped by a subtle hipped skylight roof.
 */
function buildPavilion(maxInstances: number): THREE.BufferGeometry {
  const b = new ArchMeshBuilder()
  // Ground plinth
  const plinth = chamferedRing(0.47, 0.065)
  b.addPrism(plinth, plinth, -0.5, -0.42, 1, 1, 0, true)
  // Main pavilion walls (74% of building height so small 1-story studios show crisp facades & windows)
  const body = chamferedRing(0.44, 0.065)
  b.addPrism(body, body, -0.42, 0.32, 0, 3, 0, true)
  // Sleek overhanging eaves
  const eaves = chamferedRing(0.465, 0.065)
  b.addPrism(eaves, eaves, 0.31, 0.36, 1, 3, 0, true)
  // Clean low-profile skylight roof rising to a flat ridge
  const roofBase = chamferedRing(0.42, 0.06)
  const roofTop = chamferedRing(0.28, 0.045)
  b.addPrism(roofBase, roofTop, 0.36, 0.5, 3, 1, 0, true)

  return b.toGeometry(maxInstances)
}

export function createArchetypeGeometries(maxInstances: number | readonly number[]): THREE.BufferGeometry[] {
  const countFor = (arch: number) =>
    typeof maxInstances === "number" ? maxInstances : (maxInstances[arch] ?? 1)
  return [
    buildBeveledSkyscraper(countFor(0)),
    buildCylinderTower(countFor(1)),
    buildSlantedTower(countFor(2)),
    buildTerracedBlock(countFor(3)),
    buildPavilion(countFor(4)),
  ]
}

/**
 * Choose one of the 5 sculpted 3D building archetypes from the file's real code role & size:
 *   0 — Octagonal Beveled Skyscraper (tall core hubs & large backend/system files)
 *   1 — Cylindrical Glass Drum Tower (React components & prominent UI/frontend files)
 *   2 — Slanted Modern Glass Tower (tall TS/JS/Python feature modules)
 *   3 — L-Shaped Terraced Headquarters (mid-rise services, controllers, multi-function files)
 *   4 — Sculpted Modern Pavilion (small files, configs, docs, tests, helpers)
 */
export function pickBuildingArchetype(
  file: { path: string; isReactComponent?: boolean; inDegree?: number; functions?: { name: string }[] },
  height: number
): BuildingArchetype {
  if (height < 2.2) return 4
  const ext = file.path.split(".").pop()?.toLowerCase() ?? ""
  if (ext === "md" || ext === "json" || ext === "toml" || ext === "yaml" || ext === "yml" || ext === "txt") {
    return height >= 5.0 ? 3 : 4
  }
  if (file.isReactComponent || ext === "tsx" || ext === "jsx" || ext === "vue" || ext === "svelte") {
    return height >= 3.6 ? 1 : 3
  }
  if (ext === "rs" || ext === "go" || ext === "cpp" || ext === "c") {
    if (height >= 6.5 || (file.inDegree ?? 0) >= 12) return 0
    return 3
  }
  if (ext === "ts" || ext === "py" || ext === "js") {
    if (height >= 8.0 || (file.inDegree ?? 0) >= 15) return 0
    if (height >= 4.2) return 2
    return 3
  }
  return height >= 6.5 ? 0 : 3
}

/** Approximate top roof width for placing spires/antennas cleanly on each archetype. */
export function getArchetypeRoofWidth(
  dim: { height: number; width: number; depth: number },
  arch: BuildingArchetype
): number {
  const minSide = Math.min(dim.width, dim.depth)
  if (arch === 0) return minSide * 0.62
  if (arch === 1) return minSide * 0.64
  if (arch === 3) return minSide * 0.56
  return minSide * 0.68
}
