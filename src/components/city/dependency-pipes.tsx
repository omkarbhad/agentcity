"use client"

import { useRef, useMemo, useEffect, useLayoutEffect, memo } from "react"
import { useFrame } from "@react-three/fiber"
import * as THREE from "three"
import type { CitySnapshot, FileData } from "@/lib/types/city"
import { getRooftopY } from "@/lib/visualization/building-dimensions"
import {
  buildArcGeometry,
  buildSkyArc,
  createSkyArcMaterial,
  updateSkyArcMaterialTheme,
  type ArcData,
} from "@/lib/visualization/sky-arc"
import { useResolvedTheme, useSettings } from "@/lib/settings"
import { useCityStore } from "./use-city-store"

interface DependencyPipesProps {
  snapshot: CitySnapshot
}

const MAX_ARCS = 24

function SkyArcDependencyPipes({ snapshot }: DependencyPipesProps) {
  const selectedFile = useCityStore((s) => s.selectedFile)
  const terrainStyle = useSettings((s) => s.terrainStyle)
  const isLight = useResolvedTheme() === "light"
  const beaconRef = useRef<THREE.InstancedMesh>(null)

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
    const srcY = getRooftopY(src, terrainStyle) + 0.12
    let idx = 0

    for (const imp of src.imports) {
      if (result.length >= MAX_ARCS) break
      if (seen.has(`out-${imp}`)) continue
      seen.add(`out-${imp}`)
      const target = fileMap.get(imp)
      if (!target) continue

      const targetRoofY = getRooftopY(target, terrainStyle)
      const tgtY = targetRoofY + 0.12
      const isBidi = importedBySet.has(imp)
      const built = buildSkyArc(src, target, srcY, tgtY, idx++, isBidi ? 1 : 0)
      if (!built) continue
      result.push({
        key: `out-${imp}`,
        color: outgoingColor,
        curve: built.curve,
        distance: built.distance,
        targetX: target.position.x,
        targetY: targetRoofY + 0.05,
        targetZ: target.position.z,
      })
    }

    for (const dep of src.importedBy) {
      if (result.length >= MAX_ARCS) break
      if (seen.has(`in-${dep}`)) continue
      seen.add(`in-${dep}`)
      const source = fileMap.get(dep)
      if (!source) continue

      const sourceRoofY = getRooftopY(source, terrainStyle)
      const depY = sourceRoofY + 0.12
      const isBidi = importSet.has(dep)
      const built = buildSkyArc(source, src, depY, srcY, idx++, isBidi ? -1 : 0)
      if (!built) continue
      result.push({
        key: `in-${dep}`,
        color: incomingColor,
        curve: built.curve,
        distance: built.distance,
        targetX: source.position.x,
        targetY: sourceRoofY + 0.05,
        targetZ: source.position.z,
      })
    }

    result.sort((a, b) => a.distance - b.distance)
    return result
  }, [selectedFile, fileMap, terrainStyle, isLight])

  const arcGeometry = useMemo(() => {
    if (arcs.length === 0) return null
    return buildArcGeometry(arcs)
  }, [arcs])

  useEffect(() => () => arcGeometry?.dispose(), [arcGeometry])

  const arcMaterial = useMemo(() => createSkyArcMaterial(), [])

  useEffect(() => () => arcMaterial.dispose(), [arcMaterial])

  useEffect(() => {
    updateSkyArcMaterialTheme(arcMaterial, isLight)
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
}

export const DependencyPipes = memo(function DependencyPipes({ snapshot }: DependencyPipesProps) {
  return <SkyArcDependencyPipes snapshot={snapshot} />
})
