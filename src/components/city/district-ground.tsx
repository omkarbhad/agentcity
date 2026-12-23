"use client"

import { memo, useEffect, useMemo } from "react"
import * as THREE from "three"
import type { CitySnapshot, DistrictData, SubDistrictData } from "@/lib/types/city"
import type { CityBounds } from "@/lib/visualization/city-bounds"
import { useSceneLook } from "@/lib/theme"
import { useResolvedTheme, useSettings } from "@/lib/settings"
import { ISLAND_PLAZA_Y } from "@/lib/visualization/building-dimensions"
import { DRAW_ORDER } from "@/lib/visualization/draw-order"
import { buildIslandPlan } from "@/lib/visualization/island-geometry"
import { addBuildingShade, addPark, buildPlots, findParks } from "@/lib/visualization/neighborhoods"
import { buildScenery } from "@/lib/visualization/scenery-kit"
import { sceneryColors } from "@/lib/visualization/scenery-props"
import { useGroundMaterial } from "./ground-material"
import { SceneryMeshes } from "./scenery-meshes"
import { useCityStore } from "./use-city-store"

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

/** A plot in its own colour under every folder, and parks where the deck is open. */
function Neighborhoods({ snapshot, cityBounds }: { snapshot: CitySnapshot; cityBounds: CityBounds }) {
  const look = useSceneLook()
  const isLight = useResolvedTheme() === "light"
  const showTrees = useSettings((s) => s.showTrees)
  const islandLayout = useSettings((s) => s.islandLayout)
  // Other modes give the buildings colours that mean something else, so the ground steps back
  const byFolder = useCityStore((s) => s.visualizationMode === "dependencies")

  const plots = useMemo(() => buildPlots(snapshot), [snapshot])
  useEffect(() => () => plots?.dispose(), [plots])

  const colors = useMemo(() => sceneryColors(look, !isLight), [look, isLight])
  const scenery = useMemo(
    () =>
      buildScenery((kit) => {
        addBuildingShade(kit, colors, snapshot.files, ISLAND_PLAZA_Y + 0.012)
        if (!showTrees) return
        const { islands } = buildIslandPlan(snapshot, cityBounds, islandLayout)
        for (const park of findParks(snapshot.files, islands.map((island) => island.deckContour))) addPark(kit, colors, park)
      }),
    [colors, snapshot, cityBounds, islandLayout, showTrees]
  )
  const plotMaterial = useGroundMaterial("plot", isLight ? "#efece5" : "#474f5c", "#000000", { tint: byFolder ? 1 : 0.35 })

  return (
    <>
      {plots && <mesh geometry={plots} material={plotMaterial} receiveShadow renderOrder={DRAW_ORDER.ground} />}
      <SceneryMeshes scenery={scenery} />
    </>
  )
}

/** Infinite: thin outlines around districts and their folders, on the bare ground. */
function DistrictOutlines({ districts }: { districts: DistrictData[] }) {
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
}

/** What the buildings stand on. `outlined` are the districts whose buildings are all placed already. */
export const DistrictGround = memo(function DistrictGround({
  snapshot,
  cityBounds,
  outlined,
}: {
  snapshot: CitySnapshot
  cityBounds: CityBounds
  outlined: DistrictData[]
}) {
  const isIsland = useSettings((s) => s.terrainStyle) !== "plain"
  return isIsland ? <Neighborhoods snapshot={snapshot} cityBounds={cityBounds} /> : <DistrictOutlines districts={outlined} />
})
