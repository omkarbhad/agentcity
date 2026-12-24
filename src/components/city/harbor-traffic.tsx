"use client"

import { useEffect, useMemo, useRef } from "react"
import * as THREE from "three"
import { useFrame } from "@react-three/fiber"
import { seeded, type BridgeSpan, type Point2D } from "@/lib/visualization/island-geometry"
import { LIGHTHOUSE_LAMP_Y } from "@/lib/visualization/island-scenery"
import { buildScenery, disposeScenery, type Scenery } from "@/lib/visualization/scenery-kit"
import { sailboat, yacht, type SceneryColors } from "@/lib/visualization/scenery-props"
import { LIGHTHOUSE_BEAM_LENGTH, LIGHTHOUSE_BEAM_OFFSET_Z, LIGHTHOUSE_BEAM_ROTATION } from "./lighthouse-beam"
import { useSceneryMaterials } from "./scenery-meshes"

/** What moves around the islands: boats, cars on the bridges and the beams of the lighthouses. */

/** Many copies of one small model; `place` moves copy `i` every frame. */
function Fleet({
  model,
  count,
  place,
  tint,
}: {
  model: Scenery
  count: number
  place: (i: number, time: number, copy: THREE.Object3D) => void
  tint?: readonly string[]
}) {
  const { solid, light } = useSceneryMaterials()
  const solids = useRef<THREE.InstancedMesh>(null)
  const lights = useRef<THREE.InstancedMesh>(null)
  const copy = useMemo(() => new THREE.Object3D(), [])
  useEffect(() => () => disposeScenery(model), [model])
  useEffect(() => {
    const mesh = solids.current
    if (!mesh || !tint) return
    const color = new THREE.Color()
    for (let i = 0; i < count; i++) mesh.setColorAt(i, color.set(tint[i % tint.length]))
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
  }, [count, tint])
  useFrame(({ clock }) => {
    for (let i = 0; i < count; i++) {
      place(i, clock.elapsedTime, copy)
      copy.updateMatrix()
      solids.current?.setMatrixAt(i, copy.matrix)
      lights.current?.setMatrixAt(i, copy.matrix)
    }
    for (const mesh of [solids.current, lights.current]) if (mesh) mesh.instanceMatrix.needsUpdate = true
  })
  return (
    <>
      {model.solids && <instancedMesh ref={solids} args={[model.solids, solid, count]} frustumCulled={false} />}
      {model.lights && <instancedMesh ref={lights} args={[model.lights, light, count]} frustumCulled={false} />}
    </>
  )
}

/** The foam behind a boat: two ribbons that spread and fade, joined by a churned middle. */
function drawWake(): THREE.CanvasTexture {
  const [w, h] = [128, 256]
  const canvas = document.createElement("canvas")
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext("2d")!
  const fade = (strength: number, end: number) => {
    const g = ctx.createLinearGradient(0, 0, 0, end)
    g.addColorStop(0, `rgba(255,255,255,${strength})`)
    g.addColorStop(0.4, `rgba(255,255,255,${strength * 0.36})`)
    g.addColorStop(1, "rgba(255,255,255,0)")
    return g
  }
  ctx.strokeStyle = fade(0.75, h)
  ctx.lineWidth = 10
  ctx.lineCap = "round"
  for (const side of [-1, 1]) {
    ctx.beginPath()
    ctx.moveTo(w / 2 + side * 6, 8)
    ctx.quadraticCurveTo(w / 2 + side * 26, h * 0.45, w / 2 + side * 52, h - 12)
    ctx.stroke()
  }
  ctx.fillStyle = fade(0.45, h * 0.72)
  ctx.beginPath()
  ctx.moveTo(w / 2 - 9, 6)
  ctx.lineTo(w / 2 + 9, 6)
  ctx.lineTo(w / 2 + 24, h * 0.72)
  ctx.lineTo(w / 2 - 24, h * 0.72)
  ctx.fill()
  return new THREE.CanvasTexture(canvas)
}

const BOATS = 8

/** Yachts and sailing boats circling the islands. */
export function Boats({
  colors,
  center,
  safeRadius,
  waterY,
}: {
  colors: SceneryColors
  center: readonly [number, number]
  safeRadius: number
  waterY: number
}) {
  const yachts = useMemo(() => buildScenery((kit) => yacht(kit, colors)), [colors])
  const sails = useMemo(() => buildScenery((kit) => sailboat(kit, colors)), [colors])
  const wakes = useRef<THREE.InstancedMesh>(null)
  const wake = useMemo(() => {
    const map = drawWake()
    // Flat on the water, its strong end at the stern
    const geometry = new THREE.PlaneGeometry(1.9, 3.4).rotateX(-Math.PI / 2).rotateY(Math.PI).translate(0, -0.05, -2.7)
    const material = new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 })
    return { map, geometry, material }
  }, [])
  useEffect(
    () => () => {
      wake.map.dispose()
      wake.geometry.dispose()
      wake.material.dispose()
    },
    [wake]
  )
  useEffect(() => {
    wake.material.color.set(colors.waterFoam)
    wake.material.opacity = colors.night ? 0.4 : 0.6
  }, [wake, colors])

  const place = useMemo(() => {
    const routes = Array.from({ length: BOATS }, (_, i) => {
      const r = safeRadius + 9 + (i % 4) * 5.5 + seeded(i * 19 + 3) * 4
      return {
        rx: r * (0.94 + seeded(i * 23 + 5) * 0.16),
        rz: r * (0.94 + seeded(i * 29 + 7) * 0.16),
        speed: (i % 4 < 2 ? 1 : -1) * (0.036 + seeded(i * 31 + 11) * 0.022),
        phase: (i / BOATS) * Math.PI * 2 + seeded(i * 37) * 0.5,
        scale: 1.45 + seeded(i * 41 + 13) * 0.45,
      }
    })
    return (i: number, t: number, copy: THREE.Object3D) => {
      const { rx, rz, speed, phase, scale } = routes[i]
      const angle = phase + t * speed
      copy.position.set(center[0] + Math.cos(angle) * rx, waterY + 0.12 + Math.sin(t * 1.9 + i * 1.3) * 0.04, center[1] + Math.sin(angle) * rz)
      copy.rotation.set(Math.sin(t * 1.5 + i) * 0.02, Math.atan2(-rx * Math.sin(angle) * speed, rz * Math.cos(angle) * speed), Math.sin(t * 1.3 + i) * 0.03)
      copy.scale.setScalar(scale)
      copy.updateMatrix()
      wakes.current?.setMatrixAt(i, copy.matrix)
      if (wakes.current) wakes.current.instanceMatrix.needsUpdate = true
    }
  }, [center, safeRadius, waterY])

  const even = useMemo(() => (i: number, t: number, copy: THREE.Object3D) => place(i * 2, t, copy), [place])
  const odd = useMemo(() => (i: number, t: number, copy: THREE.Object3D) => place(i * 2 + 1, t, copy), [place])
  return (
    <>
      <Fleet model={yachts} count={BOATS / 2} place={even} />
      <Fleet model={sails} count={BOATS / 2} place={odd} />
      <instancedMesh ref={wakes} args={[wake.geometry, wake.material, BOATS]} frustumCulled={false} />
    </>
  )
}

const CAR_COLORS = ["#e2e8f0", "#94a3b8", "#38bdf8", "#f59e0b", "#f43f5e", "#cbd5e1"]

export function BridgeCars({ bridges }: { bridges: readonly BridgeSpan[] }) {
  const model = useMemo(
    () =>
      buildScenery((kit) =>
        kit
          .solid("box", "#ffffff", [0, 0, 0], [0.44, 0.1, 0.22])
          .solid("box", "#8fa0b8", [-0.02, 0.1, 0], [0.24, 0.07, 0.2])
          .light("box", "#fff7d6", [0.21, 0.04, 0], [0.04, 0.05, 0.18])
          .light("box", "#ef4444", [-0.21, 0.04, 0], [0.04, 0.05, 0.18])
      ),
    []
  )
  const cars = useMemo(
    () =>
      bridges.flatMap((b, bi) =>
        b.length < 4.5
          ? []
          : Array.from({ length: Math.min(4, Math.max(2, Math.floor(b.length / 4.8))) }, (_, ci) => ({
              x: (b.start.x + b.end.x) / 2,
              z: (b.start.z + b.end.z) / 2,
              cos: Math.cos(b.angle),
              sin: Math.sin(b.angle),
              angle: b.angle,
              reach: b.length * 0.9,
              way: ci % 2 === 0 ? 1 : -1,
              lane: Math.max(0.24, b.width * 0.22),
              speed: 0.14 + seeded(bi * 31 + ci * 13) * 0.1,
              phase: seeded(bi * 17 + ci * 29),
            }))
      ),
    [bridges]
  )
  const place = useMemo(
    () => (i: number, t: number, copy: THREE.Object3D) => {
      const c = cars[i]
      const along = (((c.phase + t * c.speed) % 1) - 0.5) * c.reach * c.way
      const lane = c.lane * c.way
      copy.position.set(c.x + c.cos * along - c.sin * lane, 0.05, c.z + c.sin * along + c.cos * lane)
      copy.rotation.set(0, -c.angle + (c.way === 1 ? 0 : Math.PI), 0)
    },
    [cars]
  )
  if (cars.length === 0) return null
  return <Fleet key={cars.length} model={model} count={cars.length} place={place} tint={CAR_COLORS} />
}

/** The turning searchlights, at night. */
export function LighthouseBeams({ spots }: { spots: readonly Point2D[] }) {
  const beams = useRef<(THREE.Group | null)[]>([])
  const material = useMemo(
    () =>
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false,
        blending: THREE.AdditiveBlending,
        vertexShader: /* glsl */ `
          varying float vNear;
          varying vec3 vPos;
          varying vec3 vViewDir;
          void main() {
            vNear = uv.y;
            vPos = position;
            vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
            vViewDir = -mvPos.xyz;
            gl_Position = projectionMatrix * mvPos;
          }
        `,
        // Fades to the end and to the sides: a haze of light, not a blade. The normal is worked
        // out for each pixel, because one from the corners would draw every triangle as a sharp ray.
        fragmentShader: /* glsl */ `
          uniform mat3 normalMatrix;
          varying float vNear;
          varying vec3 vPos;
          varying vec3 vViewDir;
          void main() {
            vec2 around = normalize(vPos.xz);
            float facing = abs(dot(normalize(normalMatrix * vec3(around.x, 0.39, around.y)), normalize(vViewDir)));
            float middle = pow(abs(around.y), 3.5);
            float reach = pow(vNear, 1.6) * (1.0 - 0.2 * smoothstep(0.7, 1.0, vNear));
            gl_FragColor = vec4(1.0, 0.84, 0.56, 0.8 * facing * middle * reach);
            #include <colorspace_fragment>
          }
        `,
      }),
    []
  )
  useEffect(() => () => material.dispose(), [material])
  useFrame(({ clock }) => {
    beams.current.forEach((beam, i) => {
      if (beam) beam.rotation.y = clock.elapsedTime * (i % 2 === 0 ? 0.55 : -0.48) + i * 2.1
    })
  })
  return spots.map((spot, i) => (
    <group
      key={i}
      position={[spot.x, LIGHTHOUSE_LAMP_Y, spot.z]}
      ref={(el) => {
        beams.current[i] = el
      }}
    >
      {/* Wider than high, so it spreads over the sea without dipping into it */}
      <mesh
        position={[0, -0.05, LIGHTHOUSE_BEAM_OFFSET_Z]}
        rotation={LIGHTHOUSE_BEAM_ROTATION}
        scale={[1, 1, 0.28]}
        material={material}
      >
        <cylinderGeometry args={[0.5, 9, LIGHTHOUSE_BEAM_LENGTH, 48, 1, true]} />
      </mesh>
    </group>
  ))
}
