"use client"

import { useEffect, useMemo } from "react"
import { useThree } from "@react-three/fiber"
import * as THREE from "three"
import { disposeScenery, type Scenery } from "@/lib/visualization/scenery-kit"

/** White in the middle, fading to nothing at the rim: the shape of every pool of light or shade. */
function createPoolTexture(): THREE.DataTexture {
  const size = 32
  const data = new Uint8Array(size * size * 4)
  for (let i = 0; i < size * size; i++) {
    const x = ((i % size) + 0.5) / size - 0.5
    const y = (Math.floor(i / size) + 0.5) / size - 0.5
    const near = Math.max(0, 1 - Math.hypot(x, y) * 2)
    data.fill(Math.round(255 * near * near * (3 - 2 * near)), i * 4, i * 4 + 4)
  }
  const texture = new THREE.DataTexture(data, size, size)
  texture.magFilter = THREE.LinearFilter
  texture.minFilter = THREE.LinearFilter
  texture.needsUpdate = true
  return texture
}

/** Shared by all solids of the scenery, also by the ones that move. */
export function useSceneryMaterials() {
  const materials = useMemo(
    () => ({
      solid: new THREE.MeshLambertMaterial({ vertexColors: true }),
      light: new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false }),
    }),
    []
  )
  useEffect(
    () => () => {
      materials.solid.dispose()
      materials.light.dispose()
    },
    [materials]
  )
  return materials
}

function usePoolMaterial() {
  const { material, texture } = useMemo(() => {
    const texture = createPoolTexture()
    const material = new THREE.MeshBasicMaterial({
      vertexColors: true,
      alphaMap: texture,
      transparent: true,
      depthWrite: false,
      // Lies on the ground, never in it
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    })
    return { material, texture }
  }, [])
  useEffect(
    () => () => {
      material.dispose()
      texture.dispose()
    },
    [material, texture]
  )
  return material
}

/** Draws a kit's scenery (see scenery-kit.ts) and frees it when it is replaced. */
export function SceneryMeshes({ scenery }: { scenery: Scenery }) {
  const { solid, light } = useSceneryMaterials()
  const pool = usePoolMaterial()
  const { gl, invalidate } = useThree()
  useEffect(() => {
    // The shadow map is only drawn on request: trees that come or go take their shadows along
    gl.shadowMap.needsUpdate = true
    invalidate()
    return () => disposeScenery(scenery)
  }, [scenery, gl, invalidate])
  return (
    <>
      {scenery.solids && <mesh geometry={scenery.solids} material={solid} castShadow receiveShadow />}
      {scenery.lights && <mesh geometry={scenery.lights} material={light} />}
      {scenery.pools && <mesh geometry={scenery.pools} material={pool} />}
    </>
  )
}
