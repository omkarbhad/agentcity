"use client"

import { useEffect, useMemo } from "react"
import { useThree } from "@react-three/fiber"
import * as THREE from "three"
import { saveCityPhoto } from "@/lib/city-thumbnail"
import { useResolvedTheme } from "@/lib/settings"
import type { CitySnapshot } from "@/lib/types/city"
import { getBuildingHeight } from "@/lib/visualization/building-dimensions"
import type { CityBounds } from "@/lib/visualization/city-bounds"
import { getCityBox, getOverview } from "./camera-controller"

const WIDTH = 960
const HEIGHT = 600
/** The tallest tower stands in the middle, where there is room, so the ground decides how close the camera gets. */
const SKYLINE = 0.45
/** The buildings have grown and the shadows lie by then. */
const SETTLED_MS = 2000

/**
 * Takes the picture that stands for a city on the home page: one frame of the whole city, once it
 * is built and again when its layout or its light changes. Goes inside the canvas.
 */
export function CityPhotographer({ snapshot, cityBounds, projectId }: { snapshot: CitySnapshot; cityBounds: CityBounds; projectId: string }) {
  const get = useThree((state) => state.get)
  const theme = useResolvedTheme()
  const box = useMemo(
    () => getCityBox(snapshot, cityBounds, snapshot.files.reduce((max, file) => Math.max(max, getBuildingHeight(file)), 0) * SKYLINE),
    [snapshot, cityBounds],
  )

  useEffect(() => {
    if (!cityBounds.hasFiles) return
    const timer = setTimeout(() => {
      const { gl, scene, camera, size } = get()
      const picture = document.createElement("canvas")
      picture.width = WIDTH
      picture.height = HEIGHT
      const ctx = picture.getContext("2d")
      const width = Math.min(size.width, (size.height * WIDTH) / HEIGHT)
      const height = (width * HEIGHT) / WIDTH
      if (!ctx || width < 1) return

      const lens = (camera as THREE.PerspectiveCamera).clone()
      // The name of the city stands on the lower part of the picture
      const { position, target } = getOverview(box, lens, { width, height }, { top: height * 0.07, bottom: height * 0.17 })
      lens.aspect = WIDTH / HEIGHT
      lens.position.copy(position)
      lens.lookAt(target)
      lens.updateProjectionMatrix()

      // Both frames are drawn before the browser shows either, so the view on screen stays as it is.
      gl.setViewport(0, 0, width, height)
      gl.render(scene, lens)
      const { domElement } = gl
      const scale = gl.getPixelRatio()
      ctx.imageSmoothingQuality = "high"
      ctx.drawImage(domElement, 0, domElement.height - height * scale, width * scale, height * scale, 0, 0, WIDTH, HEIGHT)
      gl.setViewport(0, 0, size.width, size.height)
      gl.render(scene, camera)
      saveCityPhoto(projectId, theme, picture.toDataURL("image/jpeg", 0.82))
    }, SETTLED_MS)
    return () => clearTimeout(timer)
  }, [get, box, cityBounds, projectId, theme])

  return null
}
