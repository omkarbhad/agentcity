"use client"

import { useLayoutEffect, useMemo, useRef, type ReactNode } from "react"
import { useFrame, useThree } from "@react-three/fiber"
import type * as THREE from "three"
import { prefersReducedMotion } from "@/lib/visualization/building-motion"

const SECONDS = 0.85
/** Deep enough for the water to cover every kind of island. */
const DEPTH = 4.2

/** Lets the ground come up out of the water: when the city opens, and each time `version` changes. */
export function RisingGroup({ version, children }: { version: string; children: ReactNode }) {
  const ref = useRef<THREE.Group>(null)
  const invalidate = useThree((s) => s.invalidate)
  const still = useMemo(prefersReducedMotion, [])
  const age = useRef(SECONDS)

  // Before the first frame with the new ground, or it would show at full height once
  useLayoutEffect(() => {
    if (still || !ref.current) return
    age.current = 0
    ref.current.position.y = -DEPTH
    invalidate()
  }, [version, still, invalidate])

  useFrame((_, delta) => {
    if (age.current >= SECONDS || !ref.current) return
    age.current = Math.min(SECONDS, age.current + Math.min(delta, 1 / 20))
    ref.current.position.y = -DEPTH * (1 - age.current / SECONDS) ** 3
    invalidate()
  })

  return <group ref={ref}>{children}</group>
}
