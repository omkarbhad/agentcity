"use client"

import { memo, useEffect, useLayoutEffect, useMemo, useRef } from "react"
import { useFrame, useThree } from "@react-three/fiber"
import * as THREE from "three"
import type { CitySnapshot, FileData } from "@/lib/types/city"
import type { AgentProfile, AgentSession } from "@/lib/tauri"
import {
  buildAgentHops,
  buildAgentTrailKey,
  DEFAULT_MAX_AGENT_HOPS,
  showsStepNumbers,
} from "@/lib/visualization/agent-hops"
import { getRooftopY } from "@/lib/visualization/building-dimensions"
import {
  buildArcGeometry,
  buildSkyArc,
  createSkyArcMaterial,
  updateSkyArcMaterialTheme,
  type ArcData,
} from "@/lib/visualization/sky-arc"
import { useResolvedTheme, useSettings } from "@/lib/settings"
import { resolveAgentMeta } from "./use-agent-activity"
import { useCityStore } from "./use-city-store"
import type {
  AgentWaypointChannel,
  ProjectedAgentWaypoint,
} from "./agent-waypoints-overlay"
import { CHOOSE_EVERY_MS } from "./screen-pins"

interface AgentTrailsProps {
  snapshot: CitySnapshot
  sessions: AgentSession[]
  profiles: AgentProfile[]
  channel: AgentWaypointChannel
}

interface ResolvedWaypointAnchor {
  key: string
  path: string
  x: number
  roofY: number
  z: number
  stepIndex: number
  touchCount: number
  agentName: string
  color: string
  isEdit: boolean
  alpha: number
}

const MAX_PROJECTED_BADGES = 8
const BADGE_HALF_W = 48
const BADGE_HALF_H = 22
const TOOLBAR_CLEARANCE_PX = 64

function AgentTrailsInner({
  snapshot,
  sessions,
  profiles,
  channel,
}: AgentTrailsProps) {
  const showAgentTrails = useCityStore((s) => s.showAgentTrails)
  const includeReads = useCityStore((s) => s.agentTrailIncludeReads)
  const selectedSessionId = useCityStore((s) => s.selectedAgentSessionId)
  const hiddenAgentIds = useCityStore((s) => s.hiddenAgentIds)
  const cursor = useCityStore((s) => s.agentTrailCursor)
  const terrainStyle = useSettings((s) => s.terrainStyle)
  const isLight = useResolvedTheme() === "light"
  const numbered = showAgentTrails && showsStepNumbers({ cursor, selectedSessionId })
  const { camera, size, invalidate } = useThree()

  const beaconRef = useRef<THREE.InstancedMesh>(null)
  const scratch = useMemo(() => new THREE.Vector3(), [])

  const fileMap = useMemo(() => {
    const map = new Map<string, FileData>()
    for (const f of snapshot.files) map.set(f.path, f)
    return map
  }, [snapshot.files])

  // Deterministic trail key ignores `idleSeconds` so 2.5s idle polls never rebuild GPU geometry.
  const trailKey = buildAgentTrailKey(sessions, {
    selectedSessionId,
    hiddenAgentIds,
    includeReads,
    cursor,
    maxHops: DEFAULT_MAX_AGENT_HOPS,
  })
  const profilesKey = profiles.map((p) => `${p.id}:${p.name}:${p.color}`).join("|")

  const latestInputsRef = useRef({
    sessions,
    profiles,
    selectedSessionId,
    hiddenAgentIds,
    includeReads,
    cursor,
  })
  latestInputsRef.current = {
    sessions,
    profiles,
    selectedSessionId,
    hiddenAgentIds,
    includeReads,
    cursor,
  }

  // Strictly memoized on `trailKey` (NOT `sessions`) so idle polls keep existing geometry & beacons.
  const { arcs, anchors } = useMemo(() => {
    if (!showAgentTrails) {
      return { arcs: [] as ArcData[], anchors: [] as ResolvedWaypointAnchor[] }
    }

    const {
      sessions: curSessions,
      profiles: curProfiles,
      selectedSessionId: curSelected,
      hiddenAgentIds: curHidden,
      includeReads: curReads,
      cursor: curCursor,
    } = latestInputsRef.current

    const result = buildAgentHops(curSessions, {
      selectedSessionId: curSelected,
      hiddenAgentIds: curHidden,
      includeReads: curReads,
      cursor: curCursor,
      maxHops: DEFAULT_MAX_AGENT_HOPS,
    })

    const builtArcs: ArcData[] = []
    const directedPairCounts = new Map<string, number>()

    for (let i = 0; i < result.hops.length; i++) {
      const hop = result.hops[i]
      const src = fileMap.get(hop.fromPath)
      const tgt = fileMap.get(hop.toPath)
      if (!src || !tgt) continue

      const srcRoofY = getRooftopY(src, terrainStyle)
      const tgtRoofY = getRooftopY(tgt, terrainStyle)
      const srcY = srcRoofY + 0.14
      const tgtY = tgtRoofY + 0.14

      // Bow repeated or reverse hops laterally so multi-pass trails stay visually distinct
      const pairKey = `${hop.fromPath}->${hop.toPath}`
      const reverseKey = `${hop.toPath}->${hop.fromPath}`
      const repeatCount = directedPairCounts.get(pairKey) ?? 0
      directedPairCounts.set(pairKey, repeatCount + 1)
      const hasReverse = (directedPairCounts.get(reverseKey) ?? 0) > 0
      const lateralSign =
        repeatCount === 0 && !hasReverse
          ? 0
          : (repeatCount % 2 === 0 ? 1 : -1) * (1 + Math.floor(repeatCount / 2) * 0.45)

      const built = buildSkyArc(src, tgt, srcY, tgtY, i, lateralSign)
      if (!built) continue

      const meta = resolveAgentMeta(hop.agentId, curProfiles)
      builtArcs.push({
        key: `${hop.sessionId}:${hop.stepIndex}:${hop.seq}:${hop.isSubagentSpawn ? "spawn" : "hop"}`,
        color: meta.color,
        curve: built.curve,
        distance: built.distance,
        targetX: tgt.position.x,
        targetY: tgtRoofY + 0.06,
        targetZ: tgt.position.z,
        alpha: hop.alpha,
        dashed: !hop.isEdit && !hop.isSubagentSpawn,
      })
    }

    const builtAnchors: ResolvedWaypointAnchor[] = []
    for (const wp of result.waypoints) {
      const file = fileMap.get(wp.path)
      if (!file) continue
      const meta = resolveAgentMeta(wp.agentId, curProfiles)
      builtAnchors.push({
        key: `${wp.sessionId}:${wp.path}`,
        path: wp.path,
        x: file.position.x,
        roofY: getRooftopY(file, terrainStyle),
        z: file.position.z,
        stepIndex: wp.stepIndex,
        touchCount: wp.touchCount,
        agentName: meta.name,
        color: meta.color,
        isEdit: wp.isEdit,
        alpha: wp.alpha,
      })
    }

    return { arcs: builtArcs, anchors: builtAnchors }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showAgentTrails, trailKey, profilesKey, fileMap, terrainStyle])

  // Single merged BufferGeometry draw call for all agent trail arcs
  const arcGeometry = useMemo(() => {
    if (arcs.length === 0) return null
    return buildArcGeometry(arcs)
  }, [arcs])

  useEffect(() => () => arcGeometry?.dispose(), [arcGeometry])

  const arcMaterial = useMemo(() => createSkyArcMaterial({ cometSpeed: 0.65 }), [])

  useEffect(() => () => arcMaterial.dispose(), [arcMaterial])

  useEffect(() => {
    updateSkyArcMaterialTheme(arcMaterial, isLight)
  }, [arcMaterial, isLight])

  // Populate instanced rooftop waypoint beacons
  useLayoutEffect(() => {
    const mesh = beaconRef.current
    if (!mesh || anchors.length === 0) return
    const dummy = new THREE.Object3D()
    const c = new THREE.Color()
    anchors.forEach((anchor, i) => {
      const pulseScale = 1 + Math.min(0.45, (anchor.touchCount - 1) * 0.12)
      dummy.position.set(anchor.x, anchor.roofY + 0.06, anchor.z)
      dummy.rotation.set(-Math.PI / 2, 0, 0)
      dummy.scale.set(pulseScale, pulseScale, 1)
      dummy.updateMatrix()
      mesh.setMatrixAt(i, dummy.matrix)
      mesh.setColorAt(i, c.set(anchor.color))
    })
    mesh.instanceMatrix.needsUpdate = true
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
  }, [anchors])

  // Clear projected badges when hidden or unmounted
  useEffect(() => {
    if (!numbered || anchors.length === 0) {
      channel.emit({ waypoints: [] })
      projState.current.anchorsRef = null
    }
  }, [numbered, anchors.length, channel])

  useEffect(() => {
    return () => channel.emit({ waypoints: [] })
  }, [channel])

  const projState = useRef({
    view: new THREE.Matrix4(),
    projection: new THREE.Matrix4(),
    width: 0,
    height: 0,
    anchorsRef: null as ResolvedWaypointAnchor[] | null,
    lastEmitAt: 0,
  })

  useFrame(({ clock }) => {
    if (arcs.length > 0) {
      arcMaterial.uniforms.uTime.value = clock.elapsedTime
    }

    if (!numbered || anchors.length === 0) return

    channel.pins.follow(camera, size.width, size.height)
    const prev = projState.current
    const dataChanged =
      prev.anchorsRef !== anchors ||
      prev.width !== size.width ||
      prev.height !== size.height
    const cameraMoved =
      !prev.view.equals(camera.matrixWorld) ||
      !prev.projection.equals(camera.projectionMatrix)

    if (!dataChanged && !cameraMoved) return

    const now = performance.now()
    if (!dataChanged && now - prev.lastEmitAt < CHOOSE_EVERY_MS) {
      invalidate()
      return
    }
    prev.lastEmitAt = now
    prev.anchorsRef = anchors
    prev.width = size.width
    prev.height = size.height
    prev.view.copy(camera.matrixWorld)
    prev.projection.copy(camera.projectionMatrix)

    const placed: { x0: number; x1: number; y0: number; y1: number }[] = []
    const out: ProjectedAgentWaypoint[] = []

    // Iterate newest steps first so recent badges win screen-space collisions
    for (let i = anchors.length - 1; i >= 0; i--) {
      if (out.length >= MAX_PROJECTED_BADGES) break
      const a = anchors[i]
      scratch.set(a.x, a.roofY, a.z).project(camera)
      if (
        scratch.z > 1 ||
        scratch.x < -1.02 ||
        scratch.x > 1.02 ||
        scratch.y < -1.02 ||
        scratch.y > 1.05
      ) {
        continue
      }
      const sx = (scratch.x * 0.5 + 0.5) * size.width
      const sy = (-scratch.y * 0.5 + 0.5) * size.height
      const box = {
        x0: sx - BADGE_HALF_W,
        x1: sx + BADGE_HALF_W,
        y0: sy,
        y1: sy + BADGE_HALF_H * 2,
      }
      const offscreen =
        box.x0 < 4 ||
        box.x1 > size.width - 4 ||
        box.y0 < TOOLBAR_CLEARANCE_PX ||
        box.y1 > size.height - 4
      if (offscreen) continue
      if (
        placed.some(
          (b) =>
            box.x0 < b.x1 &&
            box.x1 > b.x0 &&
            box.y0 < b.y1 &&
            box.y1 > b.y0,
        )
      ) {
        continue
      }
      placed.push(box)
      out.push({
        key: a.key,
        path: a.path,
        stepIndex: a.stepIndex,
        touchCount: a.touchCount,
        agentName: a.agentName,
        color: a.color,
        isEdit: a.isEdit,
        alpha: a.alpha,
        at: { x: a.x, y: a.roofY, z: a.z },
      })
    }

    // Restore chronological order for consistent DOM painting
    out.reverse()
    const shown = channel.getLatest().waypoints
    if (dataChanged || shown.length !== out.length || out.some((wp, i) => wp.key !== shown[i].key)) channel.emit({ waypoints: out })
  })

  if (!showAgentTrails || (arcs.length === 0 && anchors.length === 0)) {
    return null
  }

  return (
    <group>
      {arcGeometry && (
        <mesh
          geometry={arcGeometry}
          material={arcMaterial}
          renderOrder={3}
          frustumCulled={false}
        />
      )}

      {anchors.length > 0 && (
        <instancedMesh
          ref={beaconRef}
          key={anchors.length}
          args={[undefined, undefined, anchors.length]}
          renderOrder={3}
          frustumCulled={false}
        >
          <ringGeometry args={[0.2, 0.34, 24]} />
          <meshBasicMaterial
            color="#ffffff"
            transparent
            opacity={0.85}
            depthWrite={false}
            side={THREE.DoubleSide}
            toneMapped={false}
          />
        </instancedMesh>
      )}
    </group>
  )
}

export const AgentTrails = memo(AgentTrailsInner)
