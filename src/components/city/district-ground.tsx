"use client"

import { memo, useMemo, useEffect, useRef } from "react"
import * as THREE from "three"
import { useThree } from "@react-three/fiber"
import type { DistrictData, FileData, SubDistrictData } from "@/lib/types/city"
import { useResolvedTheme, useSettings } from "@/lib/settings"
import { getInternalFolderKey } from "@/lib/district-colors"
import { getBuildingWidth, ISLAND_PLAZA_Y } from "@/lib/visualization/building-dimensions"
import { buildCentroidMst } from "@/lib/visualization/road-network"
import {
  buildLoftedGeometry,
  buildRoundedHullContour,
  scaleContour,
  type Point2D,
} from "@/lib/visualization/island-geometry"

export { ISLAND_PLAZA_Y }

const MAX_SUBDIST_DEPTH = 3
const BLOCK_MARGIN = 0.28
const LINE_Y = 0.035

const LEVELS = Array.from({ length: MAX_SUBDIST_DEPTH + 1 }, (_, level) => ({
  opacity: level === 0 ? 0.65 : Math.max(0.14, 0.3 - (level - 1) * 0.07),
  y: LINE_Y + level * 0.01 + 0.01,
}))

type Bounds = { x: number; z: number; width: number; depth: number }

function pushRect(positions: number[], colors: number[], b: Bounds, y: number, color: THREE.Color) {
  const x0 = b.x
  const z0 = b.z
  const x1 = b.x + b.width
  const z1 = b.z + b.depth
  positions.push(
    x0, y, z0, x1, y, z0,
    x1, y, z0, x1, y, z1,
    x1, y, z1, x0, y, z1,
    x0, y, z1, x0, y, z0
  )
  for (let i = 0; i < 8; i++) colors.push(color.r, color.g, color.b)
}

function seeded(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123
  return s - Math.floor(s)
}

/** Merge multiple non-indexed BufferGeometries (with position + normal) into 1 draw call. */
function mergeGeometries(parts: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  let totalFloats = 0
  for (const g of parts) {
    const pos = g.getAttribute("position")
    if (pos) totalFloats += pos.count * 3
  }
  if (totalFloats === 0) return null

  const positions = new Float32Array(totalFloats)
  const normals = new Float32Array(totalFloats)
  let offset = 0
  for (const g of parts) {
    const pos = g.getAttribute("position")
    const norm = g.getAttribute("normal")
    if (!pos || !norm) continue
    positions.set(pos.array as Float32Array, offset)
    normals.set(norm.array as Float32Array, offset)
    offset += pos.count * 3
  }
  const merged = new THREE.BufferGeometry()
  merged.setAttribute("position", new THREE.BufferAttribute(positions, 3))
  merged.setAttribute("normal", new THREE.BufferAttribute(normals, 3))
  return merged
}

interface RoadSegment {
  mx: number
  mz: number
  length: number
  angle: number
}

interface TreePlacement {
  x: number
  z: number
  r: number
  h: number
  ry: number
  aspect: number
  shade: number
  species: 0 | 1
}

interface ShrubPlacement {
  x: number
  z: number
  r: number
  h: number
  ry: number
  shade: number
}

interface ParkPocket {
  x: number
  z: number
  rx: number
  rz: number
  ry: number
}

function distToSeg(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const abx = bx - ax
  const abz = bz - az
  const len2 = abx * abx + abz * abz
  const t = len2 > 1e-6 ? Math.max(0, Math.min(1, ((px - ax) * abx + (pz - az) * abz) / len2)) : 0
  return Math.hypot(px - (ax + abx * t), pz - (az + abz * t))
}

function usePlazaMaterial() {
  const isLight = useResolvedTheme() === "light"
  const invalidate = useThree((s) => s.invalidate)

  const material = useMemo(() => {
    const m = new THREE.MeshStandardMaterial({ roughness: 0.84, metalness: 0.05 })
    const uniforms = {
      uGrainCol: { value: new THREE.Color() },
    }
    m.userData.plaza = uniforms
    m.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms)
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec2 vPlazaXZ;\nvarying vec3 vPlazaNormal;")
        .replace(
          "#include <begin_vertex>",
          "#include <begin_vertex>\nvPlazaXZ = (modelMatrix * vec4(transformed, 1.0)).xz;\nvPlazaNormal = normalize(mat3(modelMatrix) * objectNormal);"
        )
      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>
varying vec2 vPlazaXZ;
varying vec3 vPlazaNormal;
uniform vec3 uGrainCol;
float ccPlHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float ccPlNoise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(ccPlHash(i), ccPlHash(i + vec2(1.0, 0.0)), f.x),
             mix(ccPlHash(i + vec2(0.0, 1.0)), ccPlHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float ccPlFbm(vec2 p) {
  const mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  float v = 0.56 * ccPlNoise(p);
  p = rot * p * 2.05 + vec2(4.7, 9.1);
  v += 0.30 * ccPlNoise(p);
  p = rot * p * 2.15 + vec2(11.3, 2.4);
  v += 0.14 * ccPlNoise(p);
  return v;
}`
        )
        .replace(
          "#include <color_fragment>",
          `#include <color_fragment>
float plGrain = ccPlFbm(vPlazaXZ * 0.48);
float plMicro = ccPlNoise(vPlazaXZ * 5.2);
diffuseColor.rgb = mix(diffuseColor.rgb, uGrainCol, (plGrain - 0.5) * 0.46 + (plMicro - 0.5) * 0.10);

// Staggered running-bond stone pavers with subtle warm/cool slab variation and crisp bevel joints
float isTop = smoothstep(0.82, 0.96, vPlazaNormal.y);
vec2 pUv = vPlazaXZ * 1.45;
float rowId = floor(pUv.y);
pUv.x += mod(rowId, 2.0) * 0.5;
vec2 pId = floor(pUv);
vec2 pFr = fract(pUv);
vec2 pFw = max(fwidth(pUv), vec2(1e-4));
float farFade = 1.0 - smoothstep(0.14, 0.38, max(pFw.x, pFw.y));
float slabHash = ccPlHash(pId);
float slabTone = (slabHash - 0.5) * 0.13 * farFade * isTop;
float lineX = smoothstep(0.0, pFw.x * 1.6, pFr.x) * smoothstep(1.0, 1.0 - pFw.x * 1.6, pFr.x);
float lineY = smoothstep(0.0, pFw.y * 1.6, pFr.y) * smoothstep(1.0, 1.0 - pFw.y * 1.6, pFr.y);
float joint = (1.0 - lineX * lineY) * 0.19 * farFade * isTop;
float bevel = smoothstep(0.04, 0.14, pFr.x) * smoothstep(0.04, 0.14, pFr.y) * (1.0 - smoothstep(0.14, 0.28, min(pFr.x, pFr.y))) * 0.055 * farFade * isTop;
diffuseColor.rgb *= (1.0 + slabTone + bevel - joint);

float isSide = 1.0 - smoothstep(0.75, 0.92, vPlazaNormal.y);
diffuseColor.rgb *= mix(1.0, 0.68, isSide);`
        )
    }
    m.customProgramCacheKey = () => "codecity-plaza-stone-v4"
    return m
  }, [])

  useEffect(() => () => material.dispose(), [material])

  useEffect(() => {
    material.color.set(isLight ? "#e8e4dc" : "#2b3549")
    material.userData.plaza.uGrainCol.value.set(isLight ? "#d1cabf" : "#1f2839")
    invalidate()
  }, [material, isLight, invalidate])

  return material
}

function useParkLawnMaterial() {
  const isLight = useResolvedTheme() === "light"
  const invalidate = useThree((s) => s.invalidate)

  const material = useMemo(() => {
    const m = new THREE.MeshStandardMaterial({ roughness: 0.92, metalness: 0.02 })
    const uniforms = {
      uTuftCol: { value: new THREE.Color() },
    }
    m.userData.lawn = uniforms
    m.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms)
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec2 vLawnWorldXZ;\nvarying vec2 vLawnLocalXZ;")
        .replace(
          "#include <begin_vertex>",
          `#include <begin_vertex>
vLawnLocalXZ = transformed.xz;
#ifdef USE_INSTANCING
  vLawnWorldXZ = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xz;
#else
  vLawnWorldXZ = (modelMatrix * vec4(transformed, 1.0)).xz;
#endif`
        )
      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>
varying vec2 vLawnWorldXZ;
varying vec2 vLawnLocalXZ;
uniform vec3 uTuftCol;
float ccPkHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float ccPkNoise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(ccPkHash(i), ccPkHash(i + vec2(1.0, 0.0)), f.x),
             mix(ccPkHash(i + vec2(0.0, 1.0)), ccPkHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float ccPkFbm(vec2 p) {
  const mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  float v = 0.58 * ccPkNoise(p);
  p = rot * p * 2.07 + vec2(3.1, 7.4);
  v += 0.28 * ccPkNoise(p);
  p = rot * p * 2.13 + vec2(9.2, 1.8);
  v += 0.14 * ccPkNoise(p);
  return v;
}`
        )
        .replace(
          "#include <color_fragment>",
          `#include <color_fragment>
float meadow = ccPkFbm(vLawnWorldXZ * 1.45);
float mowStripe = sin((vLawnWorldXZ.x + vLawnWorldXZ.y) * 2.2) * 0.045;
float clover = smoothstep(0.72, 0.92, ccPkNoise(vLawnWorldXZ * 5.8)) * 0.08;
diffuseColor.rgb = mix(diffuseColor.rgb, uTuftCol, (meadow - 0.42) * 0.62 + clover);
diffuseColor.rgb *= (1.0 + mowStripe);
float edgeShade = 1.0 - smoothstep(0.62, 1.05, length(vLawnLocalXZ)) * 0.24;
diffuseColor.rgb *= edgeShade;`
        )
    }
    m.customProgramCacheKey = () => "codecity-park-lawn-v2"
    return m
  }, [])

  useEffect(() => () => material.dispose(), [material])

  useEffect(() => {
    material.color.set(isLight ? "#5a8e4e" : "#224633")
    material.userData.lawn.uTuftCol.value.set(isLight ? "#7bb062" : "#356648")
    invalidate()
  }, [material, isLight, invalidate])

  return material
}

function useRoadDashMaterial() {
  const isLight = useResolvedTheme() === "light"
  const invalidate = useThree((s) => s.invalidate)
  const material = useMemo(
    () =>
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        uniforms: {
          uColor: { value: new THREE.Color("#e2e8f0") },
        },
        vertexShader: /* glsl */ `
          varying float vLocalX;
          void main() {
            #ifdef USE_INSTANCING
              float roadLen = length(instanceMatrix[0].xyz);
              vLocalX = position.x * roadLen;
              vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
            #else
              vLocalX = position.x;
              vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
            #endif
            gl_Position = projectionMatrix * mvPosition;
          }
        `,
        fragmentShader: /* glsl */ `
          uniform vec3 uColor;
          varying float vLocalX;
          void main() {
            float dash = smoothstep(0.42, 0.48, fract(vLocalX * 0.75));
            if (dash < 0.05) discard;
            gl_FragColor = vec4(uColor, dash * 0.72);
            #include <colorspace_fragment>
          }
        `,
      }),
    []
  )
  useEffect(() => () => material.dispose(), [material])
  useEffect(() => {
    material.uniforms.uColor.value.set(isLight ? "#e2e8f0" : "#4b5a75")
    invalidate()
  }, [material, isLight, invalidate])
  return material
}

/**
 * Replaces sharp colored rectangular folder slabs with organic architectural urban neighborhoods:
 * - Tight rounded bevelled travertine/basalt courtyard plazas with running-bond pavers
 * - Orthogonal Minimum-Spanning-Tree urban avenues with dashed center lines and junction pads (instanced)
 * - Organic landscaped meadow pocket-parks & multi-species tree groves (broadleaf, pine, shrubs)
 */
function UrbanNeighborhoods({
  districts,
  files,
}: {
  districts: DistrictData[]
  files: Pick<FileData, "path" | "district" | "subFolder" | "position" | "width" | "functions">[]
}) {
  const isLight = useResolvedTheme() === "light"
  const showTrees = useSettings((s) => s.showTrees)
  const invalidate = useThree((s) => s.invalidate)
  const roadMeshRef = useRef<THREE.InstancedMesh>(null)
  const roadCurbRef = useRef<THREE.InstancedMesh>(null)
  const roadDashRef = useRef<THREE.InstancedMesh>(null)
  const intersectionRef = useRef<THREE.InstancedMesh>(null)
  const parkRimRef = useRef<THREE.InstancedMesh>(null)
  const parkLawnRef = useRef<THREE.InstancedMesh>(null)
  const trunkRef = useRef<THREE.InstancedMesh>(null)
  const broadleafRef = useRef<THREE.InstancedMesh>(null)
  const pineRef = useRef<THREE.InstancedMesh>(null)
  const shrubRef = useRef<THREE.InstancedMesh>(null)
  const fountainRimRef = useRef<THREE.InstancedMesh>(null)
  const fountainWaterRef = useRef<THREE.InstancedMesh>(null)
  const fountainSpireRef = useRef<THREE.InstancedMesh>(null)
  const benchRef = useRef<THREE.InstancedMesh>(null)
  const streetLampPostRef = useRef<THREE.InstancedMesh>(null)
  const streetLampGlobeRef = useRef<THREE.InstancedMesh>(null)
  const plazaMaterial = usePlazaMaterial()
  const lawnMaterial = useParkLawnMaterial()
  const dashMaterial = useRoadDashMaterial()

  const {
    plazaGeo,
    roads,
    intersections,
    parks,
    trees,
    broadleafTrees,
    pineTrees,
    shrubs,
    fountains,
    benches,
    streetLamps,
  } = useMemo(() => {
    const plazaParts: THREE.BufferGeometry[] = []
    const roads: RoadSegment[] = []
    const roadLines: { ax: number; az: number; bx: number; bz: number }[] = []
    const intersections: Point2D[] = []
    const parkCandidates: { x: number; z: number; r: number; seed: number }[] = []

    const byDistrict = new Map<string, Map<string, typeof files>>()
    const filesByDist = new Map<string, typeof files>()
    for (const f of files) {
      let dm = byDistrict.get(f.district)
      if (!dm) {
        dm = new Map()
        byDistrict.set(f.district, dm)
      }
      const key = getInternalFolderKey(f)
      let list = dm.get(key)
      if (!list) {
        list = []
        dm.set(key, list)
      }
      list.push(f)

      let df = filesByDist.get(f.district)
      if (!df) {
        df = []
        filesByDist.set(f.district, df)
      }
      df.push(f)
    }

    const districtMap = new Map(districts.map((d) => [d.name, d]))
    let seedIdx = 1

    const pushRoadSeg = (pA: Point2D, pB: Point2D) => {
      const d = Math.hypot(pB.x - pA.x, pB.z - pA.z)
      if (d < 0.8) return
      roads.push({
        mx: (pA.x + pB.x) * 0.5,
        mz: (pA.z + pB.z) * 0.5,
        length: d,
        angle: Math.atan2(pB.z - pA.z, pB.x - pA.x),
      })
      roadLines.push({ ax: pA.x, az: pA.z, bx: pB.x, bz: pB.z })
    }

    const minClearanceToBuildings = (px: number, pz: number, distFiles: typeof files) => {
      let minD = Infinity
      for (const f of distFiles) {
        const d = Math.hypot(px - f.position.x, pz - f.position.z) - getBuildingWidth(f) * 0.5
        if (d < minD) minD = d
      }
      return minD
    }

    for (const [distName, subMap] of byDistrict) {
      const distData = districtMap.get(distName)
      if (!distData) continue
      const distFiles = filesByDist.get(distName) ?? []
      const centroids: Point2D[] = []

      for (const [, subFiles] of subMap) {
        if (subFiles.length === 0) continue

        let cx = 0
        let cz = 0
        for (const f of subFiles) {
          cx += f.position.x
          cz += f.position.z
        }
        cx /= subFiles.length
        cz /= subFiles.length
        const center = { x: cx, z: cz }
        centroids.push(center)

        const pts: Point2D[] = []
        for (const f of subFiles) {
          const half = getBuildingWidth(f) * 0.5
          pts.push(
            { x: f.position.x - half, z: f.position.z - half },
            { x: f.position.x + half, z: f.position.z - half },
            { x: f.position.x + half, z: f.position.z + half },
            { x: f.position.x - half, z: f.position.z + half }
          )
        }

        const topContour = buildRoundedHullContour(pts, 0.34, 0.42)
        if (topContour.length < 3) continue
        const curbBaseContour = scaleContour(topContour, center, 1.022)
        const geo = buildLoftedGeometry(
          [
            { contour: topContour, y: ISLAND_PLAZA_Y },
            { contour: curbBaseContour, y: 0.03 },
            { contour: curbBaseContour, y: 0.0 },
          ],
          true
        )
        plazaParts.push(geo)

        const step = Math.max(4, Math.floor(topContour.length / 4))
        for (let k = 0; k < topContour.length; k += step) {
          const s = seedIdx * 31 + k * 13
          if (seeded(s + 2) < 0.25) continue
          const pt = topContour[k]
          const dx = pt.x - cx
          const dz = pt.z - cz
          const len = Math.hypot(dx, dz) || 1
          parkCandidates.push({
            x: pt.x + (dx / len) * 0.55,
            z: pt.z + (dz / len) * 0.55,
            r: 0.45 + seeded(s + 5) * 0.35,
            seed: s,
          })
        }
        seedIdx++
      }

      const b = distData.bounds
      if (b.width > 4 && b.depth > 4) {
        const pad = 0.7
        const spacing = 2.8
        for (let gx = b.x + pad; gx <= b.x + b.width - pad; gx += spacing) {
          for (let gz = b.z + pad; gz <= b.z + b.depth - pad; gz += spacing) {
            const s = Math.round(gx * 73 + gz * 139) + distName.length * 17
            if (seeded(s) < 0.35) continue
            parkCandidates.push({
              x: gx + (seeded(s + 1) - 0.5) * 1.1,
              z: gz + (seeded(s + 3) - 0.5) * 1.1,
              r: 0.55 + seeded(s + 5) * 0.55,
              seed: s,
            })
          }
        }
      }

      for (const { a, b, length } of buildCentroidMst(centroids)) {
        const pA = centroids[a]
        const pB = centroids[b]
        if (length > 1.5) {
          if (Math.abs(pB.x - pA.x) > 1.2 && Math.abs(pB.z - pA.z) > 1.2) {
            const e1 = { x: pB.x, z: pA.z }
            const e2 = { x: pA.x, z: pB.z }
            const elbow =
              minClearanceToBuildings(e1.x, e1.z, distFiles) >= minClearanceToBuildings(e2.x, e2.z, distFiles)
                ? e1
                : e2
            pushRoadSeg(pA, elbow)
            pushRoadSeg(elbow, pB)
            intersections.push(elbow)
          } else {
            pushRoadSeg(pA, pB)
          }
        }
      }
    }

    const plazaGeo = mergeGeometries(plazaParts)
    plazaParts.forEach((g) => g.dispose())

    // Build a 2D spatial hash grid over buildings so park/tree/shrub clearance checks are O(1) amortized
    const GRID_CELL = 4
    type IndexedBuilding = { x: number; z: number; halfW: number }
    const buildingGrid = new Map<number, IndexedBuilding[]>()
    let maxHalfW = 0.5
    const gridKey = (gx: number, gz: number) => ((gx + 32768) << 16) ^ (gz + 32768)
    for (const f of files) {
      const halfW = getBuildingWidth(f) * 0.5
      if (halfW > maxHalfW) maxHalfW = halfW
      const gx = Math.floor(f.position.x / GRID_CELL)
      const gz = Math.floor(f.position.z / GRID_CELL)
      const k = gridKey(gx, gz)
      let bucket = buildingGrid.get(k)
      if (!bucket) {
        bucket = []
        buildingGrid.set(k, bucket)
      }
      bucket.push({ x: f.position.x, z: f.position.z, halfW })
    }

    const isClearOfBuildings = (px: number, pz: number, extraPad: number): boolean => {
      const reach = extraPad + maxHalfW
      const minGX = Math.floor((px - reach) / GRID_CELL)
      const maxGX = Math.floor((px + reach) / GRID_CELL)
      const minGZ = Math.floor((pz - reach) / GRID_CELL)
      const maxGZ = Math.floor((pz + reach) / GRID_CELL)
      for (let gx = minGX; gx <= maxGX; gx++) {
        for (let gz = minGZ; gz <= maxGZ; gz++) {
          const bucket = buildingGrid.get(gridKey(gx, gz))
          if (!bucket) continue
          for (let bi = 0; bi < bucket.length; bi++) {
            const b = bucket[bi]
            const minDist = b.halfW + extraPad
            const dx = px - b.x
            const dz = pz - b.z
            if (dx * dx + dz * dz < minDist * minDist) {
              return false
            }
          }
        }
      }
      return true
    }

    const parks: ParkPocket[] = []
    const trees: TreePlacement[] = []
    const shrubs: ShrubPlacement[] = []

    for (const pc of parkCandidates) {
      if (parks.length >= 90) break

      if (!isClearOfBuildings(pc.x, pc.z, pc.r * 0.95 + 0.35)) continue

      let clear = true
      for (const rl of roadLines) {
        if (distToSeg(pc.x, pc.z, rl.ax, rl.az, rl.bx, rl.bz) < pc.r * 0.8 + 0.72) {
          clear = false
          break
        }
      }
      if (!clear) continue

      for (const ex of parks) {
        const minSep = Math.max(1.8, Math.max(ex.rx, ex.rz) + pc.r + 0.55)
        if (Math.hypot(pc.x - ex.x, pc.z - ex.z) < minSep) {
          clear = false
          break
        }
      }
      if (!clear) continue

      const aspectRatio = 0.78 + seeded(pc.seed + 7) * 0.45
      const pocket: ParkPocket = {
        x: pc.x,
        z: pc.z,
        rx: pc.r,
        rz: pc.r * aspectRatio,
        ry: seeded(pc.seed + 9) * Math.PI,
      }
      parks.push(pocket)

      const count = pc.r > 0.78 ? (seeded(pc.seed + 11) > 0.45 ? 3 : 2) : 1
      for (let ti = 0; ti < count; ti++) {
        const ts = pc.seed + ti * 29 + 13
        const ang = (ti / Math.max(1, count)) * Math.PI * 2 + seeded(ts) * 1.4
        const off = count === 1 ? 0 : pc.r * (0.28 + seeded(ts + 1) * 0.25)
        const tx = pc.x + Math.cos(ang) * off
        const tz = pc.z + Math.sin(ang) * off
        const tr = 0.2 + seeded(ts + 3) * 0.14

        if (!isClearOfBuildings(tx, tz, tr + 0.55)) continue
        let treeClear = true
        for (const rl of roadLines) {
          if (distToSeg(tx, tz, rl.ax, rl.az, rl.bx, rl.bz) < 0.85) {
            treeClear = false
            break
          }
        }
        if (!treeClear) continue

        trees.push({
          x: tx,
          z: tz,
          r: tr,
          h: 0.58 + seeded(ts + 5) * 0.58,
          ry: seeded(ts + 7) * Math.PI * 2,
          aspect: 0.82 + seeded(ts + 9) * 0.52,
          shade: Math.floor(seeded(ts + 11) * 3) % 3,
          species: seeded(ts + 17) > 0.42 ? 0 : 1,
        })
      }

      // Add a low rounded garden shrub near larger pocket parks
      if (pc.r > 0.72) {
        const ss = pc.seed + 83
        const sang = seeded(ss) * Math.PI * 2
        const sx = pc.x + Math.cos(sang) * pc.r * 0.55
        const sz = pc.z + Math.sin(sang) * pc.r * 0.55
        const sr = 0.16 + seeded(ss + 1) * 0.1
        let shrubClear = isClearOfBuildings(sx, sz, sr + 0.45)
        if (shrubClear) {
          for (const rl of roadLines) {
            if (distToSeg(sx, sz, rl.ax, rl.az, rl.bx, rl.bz) < 0.78) {
              shrubClear = false
              break
            }
          }
        }
        if (shrubClear) {
          shrubs.push({
            x: sx,
            z: sz,
            r: sr,
            h: 0.14 + seeded(ss + 3) * 0.08,
            ry: seeded(ss + 5) * Math.PI * 2,
            shade: Math.floor(seeded(ss + 7) * 3) % 3,
          })
        }
      }
    }

    const broadleafTrees = trees.filter((t) => t.species === 0)
    const pineTrees = trees.filter((t) => t.species === 1)

    // Park focal fountains & benches on roomy neighborhood pocket-parks
    const fountains: { x: number; z: number; r: number }[] = []
    const benches: { x: number; z: number; ry: number }[] = []
    for (const p of parks) {
      const minR = Math.min(p.rx, p.rz)
      if (minR >= 1.05 && fountains.length < 24) {
        fountains.push({ x: p.x, z: p.z, r: Math.min(0.46, minR * 0.34) })
      }
      if (minR >= 0.8 && benches.length < 64) {
        const ang = p.ry + 0.6
        const dist = minR * 0.72
        benches.push({ x: p.x + Math.cos(ang) * dist, z: p.z + Math.sin(ang) * dist, ry: -ang + Math.PI / 2 })
        if (minR >= 1.2) {
          const ang2 = ang + Math.PI
          benches.push({ x: p.x + Math.cos(ang2) * dist, z: p.z + Math.sin(ang2) * dist, ry: -ang2 + Math.PI / 2 })
        }
      }
    }

    // Sleek boulevard streetlamps alternating along longer avenues
    const streetLamps: { x: number; z: number }[] = []
    for (let ri = 0; ri < roads.length && streetLamps.length < 240; ri++) {
      const r = roads[ri]
      if (r.length < 3.6) continue
      const cos = Math.cos(r.angle)
      const sin = Math.sin(r.angle)
      const nx = -sin
      const nz = cos
      const count = Math.min(5, Math.floor(r.length / 4.2))
      for (let k = 0; k < count && streetLamps.length < 240; k++) {
        const along = ((k + 0.5) / count - 0.5) * (r.length - 1.4)
        const side = (ri + k) % 2 === 0 ? 0.72 : -0.72
        streetLamps.push({
          x: r.mx + cos * along + nx * side,
          z: r.mz + sin * along + nz * side,
        })
      }
    }

    return {
      plazaGeo,
      roads,
      intersections,
      parks,
      trees,
      broadleafTrees,
      pineTrees,
      shrubs,
      fountains,
      benches,
      streetLamps,
    }
  }, [districts, files])

  useEffect(() => () => plazaGeo?.dispose(), [plazaGeo])

  useEffect(() => {
    const dummy = new THREE.Object3D()

    const roadMesh = roadMeshRef.current
    const curbMesh = roadCurbRef.current
    const dashMesh = roadDashRef.current
    if (roads.length > 0) {
      if (roadMesh) {
        roads.forEach((r, i) => {
          dummy.position.set(r.mx, 0.022, r.mz)
          dummy.rotation.set(0, -r.angle, 0)
          dummy.scale.set(r.length, 1, 1)
          dummy.updateMatrix()
          roadMesh.setMatrixAt(i, dummy.matrix)
        })
        roadMesh.instanceMatrix.needsUpdate = true
      }
      if (curbMesh) {
        roads.forEach((r, i) => {
          const sx = -Math.sin(r.angle) * 0.62
          const sz = Math.cos(r.angle) * 0.62
          dummy.rotation.set(0, -r.angle, 0)
          dummy.scale.set(r.length, 1, 1)

          dummy.position.set(r.mx + sx, 0.03, r.mz + sz)
          dummy.updateMatrix()
          curbMesh.setMatrixAt(i * 2, dummy.matrix)

          dummy.position.set(r.mx - sx, 0.03, r.mz - sz)
          dummy.updateMatrix()
          curbMesh.setMatrixAt(i * 2 + 1, dummy.matrix)
        })
        curbMesh.instanceMatrix.needsUpdate = true
      }
      if (dashMesh) {
        roads.forEach((r, i) => {
          dummy.position.set(r.mx, 0.036, r.mz)
          dummy.rotation.set(0, -r.angle, 0)
          dummy.scale.set(r.length * 0.92, 1, 1)
          dummy.updateMatrix()
          dashMesh.setMatrixAt(i, dummy.matrix)
        })
        dashMesh.instanceMatrix.needsUpdate = true
      }
    }

    const jctMesh = intersectionRef.current
    if (jctMesh && intersections.length > 0) {
      intersections.forEach((pt, i) => {
        dummy.position.set(pt.x, 0.022, pt.z)
        dummy.rotation.set(0, 0, 0)
        dummy.scale.set(1, 1, 1)
        dummy.updateMatrix()
        jctMesh.setMatrixAt(i, dummy.matrix)
      })
      jctMesh.instanceMatrix.needsUpdate = true
    }

    const lampPost = streetLampPostRef.current
    const lampGlobe = streetLampGlobeRef.current
    if (lampPost && lampGlobe && streetLamps.length > 0) {
      streetLamps.forEach((l, i) => {
        dummy.rotation.set(0, 0, 0)
        dummy.scale.set(1, 1, 1)
        dummy.position.set(l.x, 0.34, l.z)
        dummy.updateMatrix()
        lampPost.setMatrixAt(i, dummy.matrix)

        dummy.position.set(l.x, 0.68, l.z)
        dummy.updateMatrix()
        lampGlobe.setMatrixAt(i, dummy.matrix)
      })
      lampPost.instanceMatrix.needsUpdate = true
      lampGlobe.instanceMatrix.needsUpdate = true
    }
  }, [roads, intersections, streetLamps])

  useEffect(() => {
    if (!showTrees) return
    const dummy = new THREE.Object3D()

    const rim = parkRimRef.current
    const lawn = parkLawnRef.current
    if (parks.length > 0) {
      if (rim) {
        parks.forEach((p, i) => {
          dummy.position.set(p.x, 0.022, p.z)
          dummy.scale.set(p.rx * 1.08, 1, p.rz * 1.08)
          dummy.rotation.set(0, p.ry, 0)
          dummy.updateMatrix()
          rim.setMatrixAt(i, dummy.matrix)
        })
        rim.instanceMatrix.needsUpdate = true
      }
      if (lawn) {
        parks.forEach((p, i) => {
          dummy.position.set(p.x, 0.036, p.z)
          dummy.scale.set(p.rx, 1, p.rz)
          dummy.rotation.set(0, p.ry, 0)
          dummy.updateMatrix()
          lawn.setMatrixAt(i, dummy.matrix)
        })
        lawn.instanceMatrix.needsUpdate = true
      }
    }

    const trunk = trunkRef.current
    if (trunk && trees.length > 0) {
      trees.forEach((t, i) => {
        const trunkH = t.h * (t.species === 1 ? 0.34 : 0.42)
        dummy.position.set(t.x, 0.07 + trunkH * 0.5, t.z)
        dummy.scale.set(t.r, trunkH, t.r)
        dummy.rotation.set(0, t.ry, 0)
        dummy.updateMatrix()
        trunk.setMatrixAt(i, dummy.matrix)
      })
      trunk.instanceMatrix.needsUpdate = true
    }

    const broadleaf = broadleafRef.current
    if (broadleaf && broadleafTrees.length > 0) {
      broadleafTrees.forEach((t, i) => {
        const canopyY = 0.07 + t.h * 0.65
        dummy.position.set(t.x, canopyY, t.z)
        dummy.scale.set(t.r * 1.12, t.h * 0.45 * t.aspect, t.r * 1.12)
        dummy.rotation.set(0, t.ry, 0)
        dummy.updateMatrix()
        broadleaf.setMatrixAt(i, dummy.matrix)
      })
      broadleaf.instanceMatrix.needsUpdate = true
    }

    const pine = pineRef.current
    if (pine && pineTrees.length > 0) {
      pineTrees.forEach((t, i) => {
        const coneH = t.h * 0.72
        dummy.position.set(t.x, 0.07 + t.h * 0.3 + coneH * 0.5, t.z)
        dummy.scale.set(t.r * 1.05, coneH, t.r * 1.05)
        dummy.rotation.set(0, t.ry, 0)
        dummy.updateMatrix()
        pine.setMatrixAt(i, dummy.matrix)
      })
      pine.instanceMatrix.needsUpdate = true
    }

    const shrub = shrubRef.current
    if (shrub && shrubs.length > 0) {
      shrubs.forEach((s, i) => {
        dummy.position.set(s.x, 0.068 + s.h * 0.45, s.z)
        dummy.scale.set(s.r, s.h, s.r * 0.88)
        dummy.rotation.set(0, s.ry, 0)
        dummy.updateMatrix()
        shrub.setMatrixAt(i, dummy.matrix)
      })
      shrub.instanceMatrix.needsUpdate = true
    }

    const fRim = fountainRimRef.current
    const fWater = fountainWaterRef.current
    const fSpire = fountainSpireRef.current
    if (fRim && fWater && fSpire && fountains.length > 0) {
      fountains.forEach((f, i) => {
        dummy.rotation.set(0, 0, 0)
        dummy.position.set(f.x, 0.11, f.z)
        dummy.scale.set(f.r, 1, f.r)
        dummy.updateMatrix()
        fRim.setMatrixAt(i, dummy.matrix)

        dummy.position.set(f.x, 0.145, f.z)
        dummy.scale.set(f.r * 0.82, 1, f.r * 0.82)
        dummy.updateMatrix()
        fWater.setMatrixAt(i, dummy.matrix)

        dummy.position.set(f.x, 0.25, f.z)
        dummy.scale.set(f.r * 0.26, 1, f.r * 0.26)
        dummy.updateMatrix()
        fSpire.setMatrixAt(i, dummy.matrix)
      })
      fRim.instanceMatrix.needsUpdate = true
      fWater.instanceMatrix.needsUpdate = true
      fSpire.instanceMatrix.needsUpdate = true
    }

    const bench = benchRef.current
    if (bench && benches.length > 0) {
      benches.forEach((b, i) => {
        dummy.position.set(b.x, 0.11, b.z)
        dummy.rotation.set(0, b.ry, 0)
        dummy.scale.set(1, 1, 1)
        dummy.updateMatrix()
        bench.setMatrixAt(i, dummy.matrix)
      })
      bench.instanceMatrix.needsUpdate = true
    }
    invalidate()
  }, [parks, trees, broadleafTrees, pineTrees, shrubs, fountains, benches, showTrees, invalidate])

  // Theme-only color update: avoid rebuilding instance matrices when toggling Light/Dark
  useEffect(() => {
    if (!showTrees) return
    const shades = (isLight ? ["#3a6b41", "#4b834e", "#619956"] : ["#1d4b36", "#265c41", "#326c4b"]).map(
      (hex) => new THREE.Color(hex)
    )

    const broadleaf = broadleafRef.current
    if (broadleaf && broadleafTrees.length > 0) {
      broadleafTrees.forEach((t, i) => {
        broadleaf.setColorAt(i, shades[t.shade % shades.length])
      })
      if (broadleaf.instanceColor) broadleaf.instanceColor.needsUpdate = true
    }

    const pine = pineRef.current
    if (pine && pineTrees.length > 0) {
      pineTrees.forEach((t, i) => {
        pine.setColorAt(i, shades[t.shade % shades.length])
      })
      if (pine.instanceColor) pine.instanceColor.needsUpdate = true
    }

    const shrub = shrubRef.current
    if (shrub && shrubs.length > 0) {
      shrubs.forEach((s, i) => {
        shrub.setColorAt(i, shades[s.shade % shades.length])
      })
      if (shrub.instanceColor) shrub.instanceColor.needsUpdate = true
    }
    invalidate()
  }, [broadleafTrees, pineTrees, shrubs, isLight, showTrees, invalidate])

  const roadColor = isLight ? "#4e5a6b" : "#0d131e"
  const curbColor = isLight ? "#b8c1cf" : "#273247"
  const rimColor = isLight ? "#cbc6bc" : "#2b364c"
  const trunkColor = isLight ? "#6b5443" : "#3a2f2a"

  return (
    <group>
      {/* Merged rounded bevelled architectural courtyard stone plazas (1 draw call) */}
      {plazaGeo && (
        <mesh geometry={plazaGeo} material={plazaMaterial} receiveShadow />
      )}

      {/* Orthogonal urban boulevards, curbs, and dashed lane stripes collapsed to 4 InstancedMeshes */}
      {roads.length > 0 && (
        <>
          <instancedMesh ref={roadMeshRef} args={[undefined, undefined, roads.length]} receiveShadow>
            <boxGeometry args={[1, 0.022, 1.18]} />
            <meshStandardMaterial color={roadColor} roughness={0.92} metalness={0.04} />
          </instancedMesh>
          <instancedMesh ref={roadCurbRef} args={[undefined, undefined, roads.length * 2]} receiveShadow>
            <boxGeometry args={[1, 0.018, 0.07]} />
            <meshStandardMaterial color={curbColor} roughness={0.86} metalness={0.05} />
          </instancedMesh>
          <instancedMesh ref={roadDashRef} args={[undefined, undefined, roads.length]} material={dashMaterial}>
            <boxGeometry args={[1, 0.006, 0.07]} />
          </instancedMesh>
        </>
      )}

      {/* Flush circular asphalt elbow junction pads (1 InstancedMesh) */}
      {intersections.length > 0 && (
        <instancedMesh ref={intersectionRef} args={[undefined, undefined, intersections.length]} receiveShadow>
          <cylinderGeometry args={[0.6, 0.6, 0.022, 12]} />
          <meshStandardMaterial color={roadColor} roughness={0.92} metalness={0.04} />
        </instancedMesh>
      )}

      {/* Boulevard streetlamps (dark iron poles + warm glowing globes) */}
      {streetLamps.length > 0 && (
        <>
          <instancedMesh ref={streetLampPostRef} args={[undefined, undefined, streetLamps.length]}>
            <cylinderGeometry args={[0.022, 0.032, 0.64, 6]} />
            <meshStandardMaterial color={isLight ? "#475569" : "#1e293b"} roughness={0.55} metalness={0.45} />
          </instancedMesh>
          <instancedMesh ref={streetLampGlobeRef} args={[undefined, undefined, streetLamps.length]}>
            <sphereGeometry args={[0.068, 8, 6]} />
            {isLight ? (
              <meshStandardMaterial color="#fef3c7" roughness={0.25} metalness={0.1} />
            ) : (
              <meshBasicMaterial color="#ffdf9e" toneMapped={false} />
            )}
          </instancedMesh>
        </>
      )}
    </group>
  )
}

/**
 * District & sub-folder grounding:
 * - In Island / Archipelago modes: uses rounded stone sidewalk plazas, connecting urban boulevards,
 *   and pocket-park street trees wrapping real building footprints (zero ugly floor rectangles).
 * - In Infinite ("plain") mode: keeps the original crisp perimeter outlines.
 */
export const DistrictGround = memo(function DistrictGround({
  districts,
  files,
}: {
  districts: DistrictData[]
  files?: Pick<FileData, "path" | "district" | "subFolder" | "position" | "width" | "functions">[]
}) {
  const terrainStyle = useSettings((s) => s.terrainStyle)
  const isIsland = terrainStyle !== "plain"

  const geometries = useMemo(() => {
    if (isIsland) return []
    const levels = LEVELS.map(() => ({ positions: [] as number[], colors: [] as number[] }))
    const color = new THREE.Color()

    const walk = (subs: SubDistrictData[], depth: number) => {
      if (depth >= MAX_SUBDIST_DEPTH) return
      const level = levels[depth + 1]
      for (const sub of subs) {
        pushRect(level.positions, level.colors, sub.bounds, LEVELS[depth + 1].y, color.set(sub.color))
        if (sub.subDistricts?.length) walk(sub.subDistricts, depth + 1)
      }
    }

    for (const d of districts) {
      const block = {
        x: d.bounds.x - BLOCK_MARGIN,
        z: d.bounds.z - BLOCK_MARGIN,
        width: d.bounds.width + BLOCK_MARGIN * 2,
        depth: d.bounds.depth + BLOCK_MARGIN * 2,
      }
      color.set(d.color)
      pushRect(levels[0].positions, levels[0].colors, block, LEVELS[0].y, color)
      if (d.subDistricts?.length) walk(d.subDistricts, 0)
    }

    return levels.map(({ positions, colors }) => {
      if (positions.length === 0) return null
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3))
      geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3))
      return geometry
    })
  }, [districts, isIsland])

  useEffect(() => () => geometries.forEach((g) => g?.dispose()), [geometries])

  if (isIsland) {
    if (!files?.length) return null
    return <UrbanNeighborhoods districts={districts} files={files} />
  }

  return (
    <group>
      {geometries.map((geometry, level) =>
        geometry ? (
          <lineSegments key={level} geometry={geometry}>
            <lineBasicMaterial vertexColors transparent opacity={LEVELS[level].opacity} depthWrite={false} />
          </lineSegments>
        ) : null
      )}
    </group>
  )
})
