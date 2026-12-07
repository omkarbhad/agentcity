"use client"

import { memo, useMemo, useEffect } from "react"
import * as THREE from "three"
import type { DistrictData, SubDistrictData } from "@/lib/types/city"

const MAX_SUBDIST_DEPTH = 3
/** The district outline sits a little outside its outermost buildings. */
const BLOCK_MARGIN = 0.2
/** Lines float just above the asphalt: any closer and they flicker at overview distances. */
const LINE_Y = 0.03

/** Level 0 is the district outline; level n+1 is sub-folders nested n deep, fainter and a hair higher. */
const LEVELS = Array.from({ length: MAX_SUBDIST_DEPTH + 1 }, (_, level) => ({
  opacity: level === 0 ? 0.6 : Math.max(0.14, 0.32 - (level - 1) * 0.07),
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

/**
 * Outlines of every district and its sub-folders. No slab under a district: buildings
 * stand on the asphalt, and a thin line in the district colour marks where it ends.
 * All outlines of one nesting level share a single draw call.
 */
export const DistrictGround = memo(function DistrictGround({ districts }: { districts: DistrictData[] }) {
  const geometries = useMemo(() => {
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
      pushRect(levels[0].positions, levels[0].colors, block, LEVELS[0].y, color.set(d.color))
      if (d.subDistricts?.length) walk(d.subDistricts, 0)
    }

    return levels.map(({ positions, colors }) => {
      if (positions.length === 0) return null
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3))
      geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3))
      return geometry
    })
  }, [districts])

  useEffect(() => () => geometries.forEach((g) => g?.dispose()), [geometries])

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
