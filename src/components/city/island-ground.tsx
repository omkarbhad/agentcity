"use client"

import { useEffect, useMemo } from "react"
import * as THREE from "three"
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js"
import type { CitySnapshot } from "@/lib/types/city"
import type { CityBounds } from "@/lib/visualization/city-bounds"
import { getCityBounds } from "@/lib/visualization/city-bounds"
import { useSceneLook } from "@/lib/theme"
import { useResolvedTheme, useSettings, type IslandLayout, type TerrainStyle } from "@/lib/settings"
import { DRAW_ORDER } from "@/lib/visualization/draw-order"
import { buildIslandPlan, buildLoftedGeometry, scaleContour, type IslandPolygon } from "@/lib/visualization/island-geometry"
import {
  addBridges,
  addCoast,
  addDiorama,
  addHarbor,
  addIslets,
  addLighthouse,
  lighthouseSpots,
} from "@/lib/visualization/island-scenery"
import { buildScenery } from "@/lib/visualization/scenery-kit"
import { sceneryColors } from "@/lib/visualization/scenery-props"
import { useGroundMaterial } from "./ground-material"
import { Boats, BridgeCars, LighthouseBeams } from "./harbor-traffic"
import { OceanWater, WATER_Y } from "./ocean-water"
import { RisingGroup } from "./rising-group"
import { SceneryMeshes } from "./scenery-meshes"

interface IslandGroundProps {
  snapshot?: CitySnapshot
  cityBounds?: CityBounds
  farPlane: number
  terrainStyle: Exclude<TerrainStyle, "plain">
  islandLayout: IslandLayout
  layout: string
}

/** One mesh per material for all islands together, from the deck under the city down into the water. */
function buildIslands(islands: readonly IslandPolygon[], terrain: IslandGroundProps["terrainStyle"]) {
  const merge = (build: (island: IslandPolygon) => THREE.BufferGeometry) => {
    const parts = islands.map(build)
    const merged = mergeGeometries(parts)
    parts.forEach((part) => part.dispose())
    return merged
  }
  const deck = merge(({ deckContour, center }) =>
    buildLoftedGeometry([{ contour: deckContour, y: 0 }, { contour: scaleContour(deckContour, center, 1.008), y: -0.09 }], true)
  )
  if (terrain === "organic") {
    return {
      deck,
      rim: merge(({ organicTurfContour: turf, center }) =>
        buildLoftedGeometry([{ contour: turf, y: -0.08 }, { contour: scaleContour(turf, center, 1.02), y: -0.32 }], true)
      ),
      side: merge(({ organicTurfContour: turf, organicBeachContour: beach, center }) =>
        buildLoftedGeometry(
          [{ contour: turf, y: -0.26 }, { contour: beach, y: -0.88 }, { contour: scaleContour(beach, center, 1.08), y: -2.1 }],
          false
        )
      ),
    }
  }
  const rim = merge(({ outerContour }) =>
    buildLoftedGeometry([{ contour: outerContour, y: -0.06 }, { contour: outerContour, y: -0.36 }], true)
  )
  const side = merge(({ outerContour, center, id }) => {
    const ring = (factor: number, y: number, jitter = 0, seed = 0) => ({
      contour: scaleContour(outerContour, center, factor, jitter, (id + 1) * seed),
      y,
    })
    return buildLoftedGeometry(
      terrain === "seawall"
        ? [ring(0.99, -0.36), ring(0.994, -0.46), ring(1.012, -1.4), ring(1.035, -3.2)]
        : [
            ring(0.99, -0.36),
            ring(1, -0.48),
            ring(1.025, -1.45, 0.03, 3),
            ring(0.94, -2.75, 0.055, 7),
            ring(0.84, -4.2, 0.06, 11),
            ring(0.72, -6.4, 0.05, 17),
          ],
      false
    )
  })
  return { deck, rim, side }
}

export function IslandGround({ snapshot, cityBounds, farPlane, terrainStyle, islandLayout, layout }: IslandGroundProps) {
  const look = useSceneLook()
  const isLight = useResolvedTheme() === "light"
  const showTrees = useSettings((s) => s.showTrees)
  const waterY = WATER_Y[terrainStyle]

  const { bounds, center, fadeStart, fadeEnd } = useMemo(() => {
    const bounds = cityBounds ?? (snapshot ? getCityBounds(snapshot.files) : null)
    const spread = Math.max(bounds?.spread ?? 100, 100)
    const fadeEnd = Math.min(farPlane * 0.6, spread * 3)
    return {
      bounds,
      center: [bounds?.centerX ?? 0, bounds?.centerZ ?? 0] as const,
      fadeStart: Math.min(spread * 0.9, fadeEnd * 0.5),
      fadeEnd,
    }
  }, [cityBounds, snapshot, farPlane])
  const plan = useMemo(() => buildIslandPlan(snapshot, bounds, islandLayout), [snapshot, bounds, islandLayout])

  const islands = useMemo(() => buildIslands(plan.islands, terrainStyle), [plan, terrainStyle])
  useEffect(() => () => Object.values(islands).forEach((geometry) => geometry.dispose()), [islands])

  const { island } = look
  const deckMaterial = useGroundMaterial("deck", island.deck, island.deckGrain)
  const promenadeMaterial = useGroundMaterial("promenade", island.promenade, isLight ? "#c6c0b3" : "#434b59")
  const turfMaterial = useGroundMaterial("turf", island.grass, isLight ? "#8dbb62" : "#386a4b")
  const wallMaterial = useGroundMaterial("wall", island.seawall, island.cliff, { waterY })
  const cliffMaterial = useGroundMaterial("wall", island.cliff, isLight ? "#7d756b" : "#454b5c", { waterY, flatShading: true })
  const sandMaterial = useGroundMaterial("sand", island.sand, isLight ? "#cbb182" : "#5c4c38", { waterY })
  const rimMaterial = terrainStyle === "organic" ? turfMaterial : promenadeMaterial
  const sideMaterial = terrainStyle === "organic" ? sandMaterial : terrainStyle === "seawall" ? wallMaterial : cliffMaterial

  // How far from the middle the last island reaches: boats and islets keep outside it
  const safeRadius = useMemo(
    () =>
      plan.islands.reduce(
        (far, isl) => Math.max(far, Math.hypot(isl.center.x - center[0], isl.center.z - center[1]) + isl.radius),
        Math.max(plan.spread * 0.55, 20)
      ),
    [plan, center]
  )
  const colors = useMemo(() => sceneryColors(look, !isLight), [look, isLight])
  const lighthouses = useMemo(
    () => (terrainStyle === "plinth" ? [] : lighthouseSpots(plan, center, terrainStyle)),
    [plan, center, terrainStyle]
  )
  const scenery = useMemo(
    () =>
      buildScenery((kit) => {
        const addShore = { seawall: addHarbor, organic: addCoast, plinth: addDiorama }[terrainStyle]
        addShore(kit, colors, plan, waterY, showTrees)
        addBridges(kit, colors, plan.bridges, waterY)
        for (const spot of lighthouses) addLighthouse(kit, colors, spot)
        addIslets(kit, colors, center, safeRadius, waterY, showTrees)
      }),
    [terrainStyle, colors, plan, waterY, showTrees, lighthouses, center, safeRadius]
  )

  return (
    <group>
      <OceanWater
        plan={plan}
        center={center}
        fadeStart={fadeStart}
        fadeEnd={fadeEnd}
        terrainStyle={terrainStyle}
      />
      <RisingGroup version={layout}>
        <mesh geometry={islands.deck} material={deckMaterial} receiveShadow renderOrder={DRAW_ORDER.ground} />
        <mesh geometry={islands.rim} material={rimMaterial} receiveShadow renderOrder={DRAW_ORDER.ground} />
        <mesh geometry={islands.side} material={sideMaterial} receiveShadow renderOrder={DRAW_ORDER.ground} />
        <SceneryMeshes scenery={scenery} />
        {!isLight && <LighthouseBeams spots={lighthouses} />}
        <BridgeCars bridges={plan.bridges} />
      </RisingGroup>
      <Boats colors={colors} center={center} safeRadius={safeRadius} waterY={waterY} />
    </group>
  )
}
