"use client"

import { useRef, useMemo, useEffect, useLayoutEffect, memo } from "react"
import { useFrame } from "@react-three/fiber"
import * as THREE from "three"
import type { CitySnapshot, FileData } from "@/lib/types/city"
import { getBuildingHeight } from "@/lib/visualization/building-dimensions"
import { useResolvedTheme, useSettings } from "@/lib/settings"
import { ISLAND_PLAZA_Y } from "./district-ground"
import { useCityStore } from "./use-city-store"

interface DependencyPipesProps {
  snapshot: CitySnapshot
}

const MAX_ARCS = 24
const SEGMENTS = 28
const RADIAL_SEGMENTS = 6
const BASE_RADIUS = 0.052

interface ArcData {
  curve: THREE.QuadraticBezierCurve3
  color: string
  key: string
  distance: number
  targetX: number
  targetY: number
  targetZ: number
}

/**
 * Build a soaring rooftop-to-rooftop quadratic sky-arc between two buildings.
 * When bidirectional, bows opposing directions laterally so both paths remain crisp.
 */
function buildSkyArc(
  src: FileData,
  tgt: FileData,
  srcY: number,
  tgtY: number,
  arcIdx: number,
  lateralSign: number
): { curve: THREE.QuadraticBezierCurve3; distance: number } | null {
  const sx = src.position.x
  const sz = src.position.z
  const tx = tgt.position.x
  const tz = tgt.position.z

  if (
    !Number.isFinite(sx) ||
    !Number.isFinite(sz) ||
    !Number.isFinite(tx) ||
    !Number.isFinite(tz) ||
    !Number.isFinite(srcY) ||
    !Number.isFinite(tgtY)
  ) {
    return null
  }

  const dx = tx - sx
  const dz = tz - sz
  const horizDist = Math.hypot(dx, dz)
  if (horizDist < 0.05) return null

  const nx = -dz / horizDist
  const nz = dx / horizDist
  const lateralOffset = lateralSign * Math.min(1.4, horizDist * 0.08)

  const peakY =
    Math.max(srcY, tgtY) +
    Math.max(1.8, Math.min(13.5, horizDist * 0.24)) +
    (arcIdx % 4) * 0.32
  // Boost control-point Y slightly so the actual quadratic apex clears intermediate towers
  const avgEndY = (srcY + tgtY) * 0.5
  const controlY = avgEndY + (peakY - avgEndY) * 1.45

  const start = new THREE.Vector3(sx, srcY, sz)
  const mid = new THREE.Vector3((sx + tx) * 0.5 + nx * lateralOffset, controlY, (sz + tz) * 0.5 + nz * lateralOffset)
  const end = new THREE.Vector3(tx, tgtY, tz)

  return {
    curve: new THREE.QuadraticBezierCurve3(start, mid, end),
    distance: horizDist,
  }
}

/** Build a single merged tapered tube BufferGeometry with per-vertex `aColor` and curve `aProgress`. */
function buildArcGeometry(arcs: ArcData[]): THREE.BufferGeometry {
  const positions: number[] = []
  const colors: number[] = []
  const progress: number[] = []
  const up = new THREE.Vector3(0, 1, 0)
  const tmpColor = new THREE.Color()

  for (const arc of arcs) {
    const pts: THREE.Vector3[] = []
    for (let i = 0; i <= SEGMENTS; i++) {
      pts.push(arc.curve.getPoint(i / SEGMENTS))
    }
    tmpColor.set(arc.color)

    for (let i = 0; i < SEGMENTS; i++) {
      const t0 = i / SEGMENTS
      const t1 = (i + 1) / SEGMENTS
      const p0 = pts[i]
      const p1 = pts[i + 1]
      const tangent = new THREE.Vector3().subVectors(p1, p0)
      if (tangent.lengthSq() < 1e-8) continue
      tangent.normalize()

      const normal = new THREE.Vector3().crossVectors(tangent, up)
      if (normal.lengthSq() < 1e-4) normal.set(1, 0, 0)
      else normal.normalize()
      const binormal = new THREE.Vector3().crossVectors(tangent, normal).normalize()

      const r0 = BASE_RADIUS * (1.0 - 0.38 * Math.sin(t0 * Math.PI))
      const r1 = BASE_RADIUS * (1.0 - 0.38 * Math.sin(t1 * Math.PI))

      for (let j = 0; j < RADIAL_SEGMENTS; j++) {
        const th0 = (j / RADIAL_SEGMENTS) * Math.PI * 2
        const th1 = ((j + 1) / RADIAL_SEGMENTS) * Math.PI * 2
        const c0 = Math.cos(th0)
        const s0 = Math.sin(th0)
        const c1 = Math.cos(th1)
        const s1 = Math.sin(th1)

        const ax = p0.x + (normal.x * c0 + binormal.x * s0) * r0
        const ay = p0.y + (normal.y * c0 + binormal.y * s0) * r0
        const az = p0.z + (normal.z * c0 + binormal.z * s0) * r0

        const bx = p0.x + (normal.x * c1 + binormal.x * s1) * r0
        const by = p0.y + (normal.y * c1 + binormal.y * s1) * r0
        const bz = p0.z + (normal.z * c1 + binormal.z * s1) * r0

        const cx = p1.x + (normal.x * c0 + binormal.x * s0) * r1
        const cy = p1.y + (normal.y * c0 + binormal.y * s0) * r1
        const cz = p1.z + (normal.z * c0 + binormal.z * s0) * r1

        const dx = p1.x + (normal.x * c1 + binormal.x * s1) * r1
        const dy = p1.y + (normal.y * c1 + binormal.y * s1) * r1
        const dz = p1.z + (normal.z * c1 + binormal.z * s1) * r1

        positions.push(
          ax, ay, az, cx, cy, cz, bx, by, bz,
          bx, by, bz, cx, cy, cz, dx, dy, dz
        )
        progress.push(t0, t1, t0, t0, t1, t1)
        for (let k = 0; k < 6; k++) {
          colors.push(tmpColor.r, tmpColor.g, tmpColor.b)
        }
      }
    }
  }

  const geom = new THREE.BufferGeometry()
  geom.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3))
  geom.setAttribute("aColor", new THREE.Float32BufferAttribute(colors, 3))
  geom.setAttribute("aProgress", new THREE.Float32BufferAttribute(progress, 1))
  return geom
}

export const DependencyPipes = memo(function DependencyPipes({ snapshot }: DependencyPipesProps) {
  const selectedFile = useCityStore((s) => s.selectedFile)
  const terrainStyle = useSettings((s) => s.terrainStyle)
  const isLight = useResolvedTheme() === "light"
  const beaconRef = useRef<THREE.InstancedMesh>(null)

  const baseY = terrainStyle !== "plain" ? ISLAND_PLAZA_Y : 0

  const fileMap = useMemo(() => {
    const map = new Map<string, FileData>()
    for (const f of snapshot.files) map.set(f.path, f)
    return map
  }, [snapshot.files])

  const arcs: ArcData[] = useMemo(() => {
    if (!selectedFile) return []
    const src = fileMap.get(selectedFile)
    if (!src) return []

    const outgoingColor = isLight ? "#e11d48" : "#fb7185"
    const incomingColor = isLight ? "#0284c7" : "#38bdf8"

    const importSet = new Set(src.imports)
    const importedBySet = new Set(src.importedBy)
    const result: ArcData[] = []
    const seen = new Set<string>()
    const srcY = baseY + getBuildingHeight(src) + 0.12
    let idx = 0

    for (const imp of src.imports) {
      if (result.length >= MAX_ARCS) break
      if (seen.has(`out-${imp}`)) continue
      seen.add(`out-${imp}`)
      const target = fileMap.get(imp)
      if (!target) continue

      const tgtY = baseY + getBuildingHeight(target) + 0.12
      const isBidi = importedBySet.has(imp)
      const built = buildSkyArc(src, target, srcY, tgtY, idx++, isBidi ? 1 : 0)
      if (!built) continue
      result.push({
        key: `out-${imp}`,
        color: outgoingColor,
        curve: built.curve,
        distance: built.distance,
        targetX: target.position.x,
        targetY: baseY + getBuildingHeight(target) + 0.05,
        targetZ: target.position.z,
      })
    }

    for (const dep of src.importedBy) {
      if (result.length >= MAX_ARCS) break
      if (seen.has(`in-${dep}`)) continue
      seen.add(`in-${dep}`)
      const source = fileMap.get(dep)
      if (!source) continue

      const depY = baseY + getBuildingHeight(source) + 0.12
      const isBidi = importSet.has(dep)
      const built = buildSkyArc(source, src, depY, srcY, idx++, isBidi ? -1 : 0)
      if (!built) continue
      result.push({
        key: `in-${dep}`,
        color: incomingColor,
        curve: built.curve,
        distance: built.distance,
        targetX: source.position.x,
        targetY: baseY + getBuildingHeight(source) + 0.05,
        targetZ: source.position.z,
      })
    }

    result.sort((a, b) => a.distance - b.distance)
    return result
  }, [selectedFile, fileMap, baseY, isLight])

  const arcGeometry = useMemo(() => {
    if (arcs.length === 0) return null
    return buildArcGeometry(arcs)
  }, [arcs])

  useEffect(() => () => arcGeometry?.dispose(), [arcGeometry])

  const arcMaterial = useMemo(
    () =>
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        toneMapped: false,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uTime: { value: 0 },
          uIsLight: { value: 0 },
        },
        vertexShader: /* glsl */ `
          attribute vec3 aColor;
          attribute float aProgress;
          varying vec3 vColor;
          varying float vProgress;
          void main() {
            vColor = aColor;
            vProgress = aProgress;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float uTime;
          uniform float uIsLight;
          varying vec3 vColor;
          varying float vProgress;
          void main() {
            float endFade = smoothstep(0.0, 0.06, vProgress) * smoothstep(1.0, 0.94, vProgress);
            float baseAlpha = mix(0.24, 0.34, uIsLight);
            float phase = fract(vProgress * 2.0 - uTime * 0.55);
            float comet = pow(max(smoothstep(0.55, 0.98, phase), 0.0), 2.4) * smoothstep(1.0, 0.98, phase);
            float alpha = clamp(baseAlpha + comet * 0.85, 0.0, 0.96) * endFade;
            if (alpha < 0.004) discard;
            vec3 col = mix(vColor, vec3(1.0), comet * 0.72);
            gl_FragColor = vec4(col, alpha);
            #include <colorspace_fragment>
          }
        `,
      }),
    []
  )

  useEffect(() => () => arcMaterial.dispose(), [arcMaterial])

  useEffect(() => {
    arcMaterial.uniforms.uIsLight.value = isLight ? 1 : 0
    const nextBlending = isLight ? THREE.NormalBlending : THREE.AdditiveBlending
    if (arcMaterial.blending !== nextBlending) {
      arcMaterial.blending = nextBlending
      arcMaterial.needsUpdate = true
    }
  }, [arcMaterial, isLight])

  useLayoutEffect(() => {
    const mesh = beaconRef.current
    if (!mesh || arcs.length === 0) return
    const dummy = new THREE.Object3D()
    const c = new THREE.Color()
    arcs.forEach((arc, i) => {
      dummy.position.set(arc.targetX, arc.targetY, arc.targetZ)
      dummy.rotation.set(-Math.PI / 2, 0, 0)
      dummy.scale.set(1, 1, 1)
      dummy.updateMatrix()
      mesh.setMatrixAt(i, dummy.matrix)
      mesh.setColorAt(i, c.set(arc.color))
    })
    mesh.instanceMatrix.needsUpdate = true
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
  }, [arcs])

  useFrame(({ clock }) => {
    if (arcs.length === 0) return
    arcMaterial.uniforms.uTime.value = clock.elapsedTime
  })

  if (arcs.length === 0 || !arcGeometry) return null

  return (
    <group>
      {/* Single-draw-call soaring rooftop Sky-Arcs with animated directional light comets */}
      <mesh geometry={arcGeometry} material={arcMaterial} renderOrder={3} frustumCulled={false} />

      {/* Crisp rooftop target beacons on connected neighbor buildings */}
      <instancedMesh
        ref={beaconRef}
        key={selectedFile ?? ""}
        args={[undefined, undefined, arcs.length]}
        renderOrder={3}
        frustumCulled={false}
      >
        <ringGeometry args={[0.22, 0.36, 24]} />
        <meshBasicMaterial color="#ffffff" transparent opacity={0.85} depthWrite={false} side={THREE.DoubleSide} />
      </instancedMesh>
    </group>
  )
})
