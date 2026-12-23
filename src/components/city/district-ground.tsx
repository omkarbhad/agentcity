"use client"

import { memo, useEffect, useMemo } from "react"
import type { CitySnapshot } from "@/lib/types/city"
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

/** Low enough on open ground that the marker of the chosen building still lies on top. */
const OPEN_GROUND_RISE = 0.6

/**
 * What the buildings stand on: a plot in its own colour under every folder. Islands also
 * get parks where the deck is open; on Infinite the plots lie flatter, on the bare ground.
 */
export const DistrictGround = memo(function DistrictGround({ snapshot, cityBounds }: { snapshot: CitySnapshot; cityBounds: CityBounds }) {
  const look = useSceneLook()
  const isLight = useResolvedTheme() === "light"
  const isIsland = useSettings((s) => s.terrainStyle) !== "plain"
  const showParks = useSettings((s) => s.showTrees) && isIsland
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
        if (!showParks) return
        const { islands } = buildIslandPlan(snapshot, cityBounds, islandLayout)
        for (const park of findParks(snapshot.files, islands.map((island) => island.deckContour))) addPark(kit, colors, park)
      }),
    [colors, snapshot, cityBounds, islandLayout, showParks]
  )
  const plotMaterial = useGroundMaterial("plot", isLight ? "#efece5" : "#474f5c", "#000000", { tint: byFolder ? 1 : 0 })

  return (
    <group scale-y={isIsland ? 1 : OPEN_GROUND_RISE}>
      {plots && <mesh geometry={plots} material={plotMaterial} receiveShadow renderOrder={DRAW_ORDER.ground} />}
      <SceneryMeshes scenery={scenery} />
    </group>
  )
})
