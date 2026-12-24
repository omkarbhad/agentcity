"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { useFrame } from "@react-three/fiber"
import { Html } from "@react-three/drei"
import * as THREE from "three"
import type { CitySnapshot } from "@/lib/types/city"
import type { AgentProfile, AgentSession } from "@/lib/tauri"
import { crewAction, crewText, flightLift, nameRise, sidestep, type CrewMember, type NamePlace } from "@/lib/visualization/agent-motion"
import {
  getBuildingWidth,
  getRooftopY,
  ISLAND_PLAZA_Y,
  standingOut,
} from "@/lib/visualization/building-dimensions"
import { filesInWork } from "@/lib/visualization/agent-hops"
import { TRAIL_RIBBON, trailMaterial } from "@/lib/visualization/flight-trail"
import { glassMaterial } from "@/lib/visualization/glass-tower"
import {
  flightArc,
  followPose,
  mascotPose,
  mascotSparks,
  SPARK_COUNT,
  walkerPose,
} from "@/lib/visualization/mascot-pose"
import { mascotMaterial, paintPose } from "@/lib/visualization/mascot-material"
import { mascotGeometry } from "@/lib/visualization/mascot-shape"
import { mascotFor } from "@/lib/visualization/mascots"
import { useSettings } from "@/lib/settings"
import { resolveAgentMeta } from "./use-agent-activity"
import { useAgentCrew, useReducedMotion } from "./use-agent-crew"
import { useCityStore } from "./use-city-store"
import { cx } from "@/utils/cx"

interface AgentWorkersProps {
  snapshot: CitySnapshot
  sessions: AgentSession[]
  profiles?: AgentProfile[]
}

interface WorkerSite {
  index: number
  x: number
  z: number
  width: number
  baseY: number
  height: number
}

/** The room between a building and the glass around it. */
const GLASS_GAP = 0.14

/** Size of one face unit in the city, and the least it may measure on screen. */
const MASCOT_UNIT = 0.1
const MIN_UNIT_SIZE = 2
const MAX_GROWTH = 14
/** The room one face needs, in its own units. */
const ELBOW_ROOM = { x: 19, y: 16 }
/** More agents than this and their full names cover each other. */
const CROWD = 5
/** How far above the face its name is, in face units. */
const NAME_GAP = 2.4
/** Half the width of the trail behind a flying agent, in face units. */
const TRAIL_WIDTH = 5
/** How far above the roof an agent appears from and leaves to. */
const SKY_HEIGHT = 13
const SPARKS = new THREE.MeshBasicMaterial({ toneMapped: false, fog: false })
const DOT = new THREE.SphereGeometry(0.5, 10, 8)

/** The middle of the roof, also while the building stands out. */
function standOn(site: WorkerSite, out: THREE.Vector3) {
  const scale = standingOut.get(site.index) ?? 1
  return out.set(site.x, site.baseY + (site.height - site.baseY) * scale, site.z)
}

/** Flights take longer the further they go, but never so long that the agent falls behind. */
function flightSeconds(from: WorkerSite, to: WorkerSite): number {
  return THREE.MathUtils.clamp(0.6 + Math.hypot(to.x - from.x, to.z - from.z) / 60, 0.75, 1.9)
}

/** The buildings agents are working on, each in a case of rainbow glass. */
function GlassTowers({ sites }: { sites: WorkerSite[] }) {
  const still = useReducedMotion()
  const material = useMemo(glassMaterial, [])
  useEffect(() => () => material.dispose(), [material])
  const mesh = useMemo(() => {
    const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry().translate(0, 0.5, 0), material, sites.length)
    sites.forEach(({ x, z, width, baseY, height }, i) => {
      const wide = width + GLASS_GAP * 2
      mesh.setMatrixAt(i, new THREE.Matrix4().makeScale(wide, height + GLASS_GAP - baseY, wide).setPosition(x, baseY, z))
    })
    mesh.frustumCulled = false
    return mesh
  }, [sites, material])
  useEffect(
    () => () => {
      mesh.geometry.dispose()
      mesh.dispose()
    },
    [mesh],
  )
  useFrame(({ clock }) => {
    if (!still) material.uniforms.uTime.value = clock.elapsedTime
  })
  return <primitive object={mesh} />
}

interface AgentWorkerProps {
  member: CrewMember
  live: boolean
  color: string
  icon?: string
  name: string
  sites: ReadonlyMap<string, WorkerSite>
  showBadge: boolean
  /** With many at work, each face wears only the short name of its task. */
  crowded: boolean
  /** Where each agent stands on screen, by slot. A later slot makes room for the earlier ones. */
  taken: Map<number, { x: number; y: number }>
  /** Where the name of each agent is on screen, by slot. */
  names: Map<number, NamePlace>
}

/**
 * An agent in the city: its face as a small solid that floats above the roof and turns to
 * the camera. It flies from roof to roof, and its look shows what it does.
 */
function AgentMascot({ member, live, color, icon, name, sites, showBadge, crowded, taken, names }: AgentWorkerProps) {
  const { walker, slot } = member
  const agentId = member.session.agent
  const [text, setText] = useState(() => crewText(member, live))
  const root = useRef<THREE.Group>(null)
  const figure = useRef<THREE.Mesh>(null)
  const shadow = useRef<THREE.Mesh>(null)
  const sparks = useRef<THREE.InstancedMesh>(null)
  const ribbon = useRef<THREE.Mesh>(null)
  const badge = useRef<HTMLDivElement>(null)

  // Sparks have colors from the start, or the graphics driver prepares them twice
  useEffect(() => sparks.current?.setColorAt(0, new THREE.Color()), [])
  const mascot = useMemo(() => mascotFor(agentId, { color, icon }), [agentId, color, icon])
  const geometry = useMemo(() => mascotGeometry(mascot), [mascot])
  const material = useMemo(() => mascotMaterial(mascot), [mascot])
  const trail = useMemo(() => trailMaterial(color), [color])
  useEffect(() => () => trail.dispose(), [trail])
  useEffect(
    () => () => {
      material.uniforms.uRamp.value.dispose()
      material.dispose()
    },
    [material],
  )
  useEffect(
    () => () => {
      taken.delete(slot)
      names.delete(slot)
    },
    [taken, names, slot],
  )

  const motion = useMemo(
    () => ({
      pose: mascotPose("idle", 0),
      lift: 0,
      heading: 0,
      aside: 0,
      rise: 0,
      at: new THREE.Vector3(),
      from: new THREE.Vector3(),
      right: new THREE.Vector3(),
      view: new THREE.Vector3(),
      dot: new THREE.Matrix4(),
      dotColor: new THREE.Color(),
    }),
    [],
  )

  useFrame(({ clock, camera, size, invalidate }, rawDelta) => {
    if (!root.current || !figure.current) return
    const dt = Math.min(rawDelta, 0.1)
    walker.step(dt, (from, to) => {
      const a = sites.get(from)
      const b = sites.get(to)
      if (!a || !b) return 0.75
      motion.lift = flightLift(a, b, sites.values())
      return flightSeconds(a, b)
    })
    const span = walker.trail
    // Agents at work redraw at the scene's own rate; a flight and its trail need every frame.
    if (walker.moving || span.tail < 1) invalidate()
    const nextAction = crewAction(member, live)
    setText(crewText(member, live))

    const { presence, progress } = walker
    const target = sites.get(walker.stop.path)
    root.current.visible = target !== undefined && presence > 0.02
    if (badge.current) badge.current.style.opacity = root.current.visible ? String(presence) : "0"
    if (ribbon.current) ribbon.current.visible = target !== undefined && span.tail < 1
    if (!target) return

    const { at, from, right, view } = motion
    standOn(target, at)
    right.setFromMatrixColumn(camera.matrixWorld, 0)

    // Seen from far away the agent grows, so it can still be followed.
    const fov = camera instanceof THREE.PerspectiveCamera ? camera.fov : 50
    const unitsPerPixel =
      (2 * camera.position.distanceTo(at) * Math.tan(THREE.MathUtils.degToRad(fov / 2))) / size.height
    const unit = MASCOT_UNIT * THREE.MathUtils.clamp((MIN_UNIT_SIZE * unitsPerPixel) / MASCOT_UNIT, 1, MAX_GROWTH)

    view.copy(at).project(camera)
    const spot = { x: (view.x * size.width) / 2, y: (view.y * size.height) / 2 }
    const step = sidestep(
      spot,
      [...taken].filter(([other]) => other < slot).map(([, place]) => place),
      { x: (ELBOW_ROOM.x * unit) / unitsPerPixel, y: (ELBOW_ROOM.y * unit) / unitsPerPixel },
    )
    taken.set(slot, { x: spot.x + step, y: spot.y })
    motion.aside += (step * unitsPerPixel - motion.aside) * (1 - Math.exp(-9 * dt))

    at.addScaledVector(right, motion.aside)
    const start = sites.get(walker.from)
    const arc = flightArc(walker)
    let heading = 0
    if (start && (progress < 1 || span.tail < 1)) {
      standOn(start, from).addScaledVector(right, motion.aside)
      const middle = mascot.height * 0.45 * unit
      const { uFrom, uTo, uLift, uSpan, uWidth, uGlow } = trail.uniforms
      uFrom.value.copy(from).y += middle
      uTo.value.copy(at).y += middle
      uLift.value = motion.lift
      uSpan.value.set(span.tail, span.head)
      uWidth.value = TRAIL_WIDTH * unit
      uGlow.value = 1 - span.tail ** 2
      if (progress < 1) {
        heading = Math.sign(right.dot(view.subVectors(at, from)))
        at.lerpVectors(from, at, progress)
        at.y += arc * motion.lift
      }
    }
    at.y += (1 - presence) * SKY_HEIGHT
    motion.heading += (heading - motion.heading) * (1 - Math.exp(-10 * dt))
    root.current.position.copy(at)
    root.current.scale.setScalar(unit * (0.35 + 0.65 * presence))

    if (badge.current) {
      root.current.localToWorld(view.set(0, mascot.height + NAME_GAP, 0)).project(camera)
      const place = { x: (view.x * size.width) / 2, y: (view.y * size.height) / 2, width: badge.current.offsetWidth }
      const rise = nameRise(place, [...names].filter(([other]) => other < slot).map(([, name]) => name))
      names.set(slot, { ...place, y: place.y + rise })
      motion.rise += (rise - motion.rise) * (1 - Math.exp(-9 * dt))
      badge.current.style.transform = `translate(-50%, calc(-100% - ${motion.rise}px))`
    }

    const t = walker.instant ? 0 : clock.elapsedTime + slot * 1.3
    const pose = followPose(motion.pose, walkerPose(walker, nextAction, t, motion.heading), dt)
    // It faces the camera, leans back to look up at it and turns to where it goes.
    view.subVectors(camera.position, at)
    const yaw = Math.atan2(view.x, view.z)
    const elevation = Math.atan2(view.y, Math.hypot(view.x, view.z))
    root.current.rotation.set(-elevation * 0.55, yaw, 0, "YXZ")
    figure.current.position.y = pose.hop
    figure.current.rotation.set(-pose.nod, pose.turn + Math.sin(t * 0.7) * 0.16, -pose.tilt, "YXZ")
    figure.current.scale.set(1 + pose.squash * 0.7, 1 - pose.squash, 1 + pose.squash * 0.7)
    paintPose(material, mascot, pose, t)
    if (shadow.current) shadow.current.visible = arc === 0 && presence === 1

    const mesh = sparks.current
    if (!mesh) return
    const dots = mascotSparks(walker, nextAction, t, mascot, color)
    mesh.count = dots.length
    dots.forEach((dot, i) => {
      mesh.setMatrixAt(i, motion.dot.makeScale(dot.size, dot.size, dot.size).setPosition(dot.x, dot.y, i % 2 ? 2.6 : -1))
      mesh.setColorAt(i, motion.dotColor.set(dot.color))
    })
    mesh.instanceMatrix.needsUpdate = true
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
  })

  return (
    <>
      <mesh ref={ribbon} geometry={TRAIL_RIBBON} material={trail} visible={false} frustumCulled={false} />
      <group ref={root} visible={false}>
        <mesh ref={shadow} position={[0, 0.06, 0]} rotation={[-Math.PI / 2, 0, 0]} scale={[mascot.width * 0.36, 2.6, 1]}>
          <circleGeometry args={[1, 24]} />
          <meshBasicMaterial color="#07090e" transparent opacity={0.4} depthWrite={false} />
        </mesh>
        <mesh ref={figure} geometry={geometry} material={material} />
        <instancedMesh ref={sparks} args={[DOT, SPARKS, SPARK_COUNT]} frustumCulled={false} />
        <Html
          position={[0, mascot.height + NAME_GAP, 0]}
          zIndexRange={[14, 14]}
          style={{ pointerEvents: "none", visibility: showBadge ? "visible" : "hidden" }}
        >
          <div ref={badge} className={cx("cc-agent-label w-max truncate", crowded ? "max-w-32" : "max-w-64")}>
            {crowded ? member.session.title || name : name}
            {!crowded && <span className="ml-1 font-normal opacity-75">{text}</span>}
          </div>
        </Html>
      </group>
    </>
  )
}

/**
 * Agent mode in the city: rainbow glass around the building each agent works on
 * right now, and the mascot of every working agent, which flies from file to file.
 */
export function AgentWorkers({ snapshot, sessions, profiles = [] }: AgentWorkersProps) {
  const terrainStyle = useSettings((s) => s.terrainStyle)
  const hiddenAgentIds = useCityStore((s) => s.hiddenAgentIds)
  const selectedSessionId = useCityStore((s) => s.selectedAgentSessionId)
  const cursor = useCityStore((s) => s.agentTrailCursor)
  const showBuildingLabels = useCityStore((s) => s.showBuildingLabels)
  const baseY = terrainStyle === "plain" ? 0 : ISLAND_PLAZA_Y

  const sites = useMemo(() => {
    const map = new Map<string, WorkerSite>()
    snapshot.files.forEach((file, index) => {
      map.set(file.path, {
        index,
        x: file.position.x,
        z: file.position.z,
        width: getBuildingWidth(file),
        baseY,
        height: getRooftopY(file, terrainStyle),
      })
    })
    return map
  }, [snapshot.files, baseY, terrainStyle])

  // As text, so the glass stays while a poll brings the same answer again
  const inWork = [...filesInWork(sessions, { hiddenAgentIds, selectedSessionId, cursor })].join("\n")
  const lit = useMemo(() => inWork.split("\n").flatMap((path) => sites.get(path) ?? []), [inWork, sites])

  const { crew, live } = useAgentCrew(sessions, sites)
  const [taken] = useState(() => new Map<number, { x: number; y: number }>())
  const [names] = useState(() => new Map<number, NamePlace>())

  return (
    <group>
      <GlassTowers sites={lit} />

      {crew.map((member) => (
        <AgentMascot
          key={member.key}
          member={member}
          live={live}
          {...resolveAgentMeta(member.session.agent, profiles)}
          sites={sites}
          showBadge={showBuildingLabels}
          crowded={crew.length > CROWD}
          taken={taken}
          names={names}
        />
      ))}
    </group>
  )
}
