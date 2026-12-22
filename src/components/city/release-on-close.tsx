"use client"

import { useEffect, useRef } from "react"
import { useFrame, useThree } from "@react-three/fiber"
import type { Texture } from "three"
import { findSharedLookupTexture, releaseRenderer } from "@/lib/visualization/release-renderer"

/** Free the renderer's memory when the view closes (see release-renderer.ts for why it would stay). */
export function ReleaseOnClose() {
  const gl = useThree((s) => s.gl)
  const shared = useRef<Texture | null>(null)
  useFrame(({ scene }) => {
    shared.current ??= findSharedLookupTexture(gl, scene)
  })
  useEffect(() => {
    const canvas = gl.domElement
    return () => {
      if (!canvas.isConnected) releaseRenderer(canvas, shared.current)
    }
  }, [gl])
  return null
}
