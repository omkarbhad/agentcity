"use client"

import { memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Canvas, useThree, type ThreeEvent } from "@react-three/fiber"
import { PerformanceMonitor } from "@react-three/drei"
import * as THREE from "three"
import type { CitySnapshot } from "@/lib/types/city"
import type { AgentProfile, AgentSession } from "@/lib/tauri"
import { Lighting } from "./lighting"
import { Ground } from "./ground"
import { DistrictGround } from "./district-ground"
import { InstancedBuildings, type BuildingLoadProgress } from "./instanced-buildings"
import { DependencyPipes } from "./dependency-pipes"
import { CameraController } from "./camera-controller"
import { SelectionMarker } from "./selection-marker"
import {
  BuildingLabelsProjector,
  CityLabelsOverlay,
  createLabelChannel,
} from "./building-labels"
import { NightSky, StreetLights } from "./city-atmosphere"
import { SceneEnvironment } from "./scene-environment"
import { useSceneLook } from "@/lib/theme"
import { useSettings } from "@/lib/settings"
import { applyReadableCityLayout } from "@/lib/visualization/city-layout"
import { regroupSnapshotByFolderDepth } from "@/lib/visualization/island-folder-depth"
import { useCityStore } from "./use-city-store"
import { AgentWorkers } from "./agent-workers"
import { AgentTrails } from "./agent-trails"
import {
  AgentWaypointsOverlay,
  createAgentWaypointChannel,
} from "./agent-waypoints-overlay"
import { useAgentActivity } from "./use-agent-activity"
import { getCityBounds } from "@/lib/visualization/city-bounds"

interface DemoAgentsData {
  sessions: AgentSession[]
  uncommitted: Set<string>
  profiles: AgentProfile[]
}

interface CitySceneProps {
  snapshot: CitySnapshot
  onBuildingLoadProgress?: (progress: BuildingLoadProgress | null) => void
  /** Stop rendering (frameloop "never") while the city is hidden, e.g. behind an editor tab. */
  paused?: boolean
  /** Optional simulated agent sessions for interactive demo pages (e.g. /island-demo). */
  demoAgents?: DemoAgentsData | null
}

/** Invisible ground plane to catch clicks on empty space and deselect.
 *  Uses pointer down/up tracking for reliable click detection with panning. */
function ClickCatcher() {
  const selectFile = useCityStore((s) => s.selectFile)
  const hoverFile = useCityStore((s) => s.hoverFile)
  const pointerStart = useRef<{ x: number; y: number } | null>(null)

  const handlePointerDown = useCallback(
    (e: ThreeEvent<PointerEvent>) => {
      pointerStart.current = { x: e.nativeEvent.clientX, y: e.nativeEvent.clientY }
    },
    []
  )

  const handlePointerUp = useCallback(
    (e: ThreeEvent<PointerEvent>) => {
      if (!pointerStart.current) return
      const dx = e.nativeEvent.clientX - pointerStart.current.x
      const dy = e.nativeEvent.clientY - pointerStart.current.y
      const dist = Math.sqrt(dx * dx + dy * dy)
      pointerStart.current = null

      // Only deselect if it was a true click (not a pan drag)
      if (dist < 6) {
        selectFile(null, null)
        hoverFile(null, null)
        document.body.style.cursor = "auto"
      }
    },
    [selectFile, hoverFile]
  )

  const handleDoubleClick = useCallback(
    (e: ThreeEvent<MouseEvent>) => {
      e.stopPropagation()
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "R" }))
    },
    []
  )

  const handlePointerOver = useCallback(() => {
    document.body.style.cursor = "auto"
  }, [])

  return (
    <mesh
      rotation={[-Math.PI / 2, 0, 0]}
      position={[0, -0.01, 0]}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
      onDoubleClick={handleDoubleClick}
      onPointerOver={handlePointerOver}
    >
      <planeGeometry args={[10000, 10000]} />
      <meshBasicMaterial visible={false} />
    </mesh>
  )
}

/** The Canvas builds its camera once; keep the far plane in step with the city size. */
function CameraFarPlane({ far }: { far: number }) {
  const camera = useThree((s) => s.camera)
  useEffect(() => {
    camera.far = far
    camera.updateProjectionMatrix()
  }, [camera, far])
  return null
}

/** Disable per-frame shadow-map re-renders; refresh shadows only when geometry/terrain changes. */
function ShadowMapManager({
  snapshot,
  terrainStyle,
  islandLayout,
  loadedChunks,
}: {
  snapshot: CitySnapshot
  terrainStyle: string
  islandLayout: string
  loadedChunks: number
}) {
  const { gl, invalidate } = useThree()
  useEffect(() => {
    gl.shadowMap.autoUpdate = false
    return () => {
      gl.shadowMap.autoUpdate = true
    }
  }, [gl])

  useEffect(() => {
    gl.shadowMap.needsUpdate = true
    invalidate()
  }, [gl, invalidate, snapshot, terrainStyle, islandLayout, loadedChunks])

  return null
}

/** Remount the Canvas when the browser drops the WebGL context (onCreated's return value is ignored by fiber, so this lives in an effect). */
function ContextLossHandler({ onLost }: { onLost: () => void }) {
  const gl = useThree((s) => s.gl)
  useEffect(() => {
    const canvas = gl.domElement
    const handleContextLost = (e: Event) => {
      e.preventDefault()
      onLost()
    }
    canvas.addEventListener("webglcontextlost", handleContextLost)
    return () => canvas.removeEventListener("webglcontextlost", handleContextLost)
  }, [gl, onLost])
  return null
}

function AmbientFrameDriver({ enabled, fps = 20 }: { enabled: boolean; fps?: number }) {
  const invalidate = useThree((s) => s.invalidate)
  useEffect(() => {
    if (!enabled) return
    const intervalMs = Math.max(16, Math.round(1000 / fps))
    const id = window.setInterval(() => invalidate(), intervalMs)
    return () => window.clearInterval(id)
  }, [enabled, fps, invalidate])
  return null
}

const MemoLighting = memo(Lighting)
const MemoGround = memo(Ground)
const MemoSceneEnvironment = memo(SceneEnvironment)
const MemoDistrictGround = memo(DistrictGround)
const MemoInstancedBuildings = memo(InstancedBuildings)
const MemoNightSky = memo(NightSky)
const MemoStreetLights = memo(StreetLights)

/** Canvas-only scene — zustand store is global, no provider needed. */
export function CitySceneCanvas({ snapshot: rawSnapshot, onBuildingLoadProgress, paused = false, demoAgents = null }: CitySceneProps) {
  const look = useSceneLook()
  const terrainStyle = useSettings((s) => s.terrainStyle)
  const islandLayout = useSettings((s) => s.islandLayout)
  const islandFolderDepth = useSettings((s) => s.islandFolderDepth)
  const isIsland = terrainStyle !== "plain"
  const groupedSnapshot = useMemo(
    () =>
      isIsland && islandLayout === "archipelago"
        ? regroupSnapshotByFolderDepth(rawSnapshot, islandFolderDepth)
        : rawSnapshot,
    [rawSnapshot, isIsland, islandLayout, islandFolderDepth]
  )
  const snapshot = useMemo(
    () => (isIsland ? applyReadableCityLayout(groupedSnapshot, islandLayout) : rawSnapshot),
    [groupedSnapshot, isIsland, islandLayout, rawSnapshot]
  )
  // Read here, outside the canvas: react-query's context does not reach inside it
  const storeAgentMode = useCityStore((s) => s.agentMode)
  const agentMode = demoAgents ? true : storeAgentMode
  const showBuildingLabels = useCityStore((s) => s.showBuildingLabels)
  const hasSelection = useCityStore((s) => s.selectedFile !== null)
  const liveAgents = useAgentActivity()
  const agents = demoAgents ?? liveAgents
  const hasLiveAgents = agentMode && agents.sessions.some((s) => s.active)
  // Full 60fps only when active agents are animating; idle island water/selection ticks at 20fps on demand.
  const needsContinuousLoop = hasLiveAgents
  const needsAmbientTick = !needsContinuousLoop && (isIsland || hasSelection || agentMode)
  const [buildingLoadProgress, setBuildingLoadProgress] = useState<BuildingLoadProgress | null>(null)
  const [showSecondaryDetails, setShowSecondaryDetails] = useState(false)
  const labelChannel = useMemo(() => createLabelChannel(), [])
  const waypointChannel = useMemo(() => createAgentWaypointChannel(), [])
  const [canvasKey, setCanvasKey] = useState(0)
  // Cap resolution at 1.5x for crisp Retina rendering without 4x fragment shader cost.
  const [dpr, setDpr] = useState<number | [number, number]>([1, 1.5])
  const [docHidden, setDocHidden] = useState(false)
  useEffect(() => {
    const onVis = () => setDocHidden(document.visibilityState === "hidden")
    onVis()
    document.addEventListener("visibilitychange", onVis)
    return () => document.removeEventListener("visibilitychange", onVis)
  }, [])
  const containerRef = useRef<HTMLDivElement>(null)
  const handleContextLost = useCallback(() => setCanvasKey((k) => k + 1), [])
  const cityBounds = useMemo(() => getCityBounds(snapshot.files), [snapshot.files])
  const isProgressivelyLoading = !!buildingLoadProgress && !buildingLoadProgress.complete
  // While districts stream in, only outline the ones whose buildings are all placed
  const groundDistricts = useMemo(() => {
    if (!buildingLoadProgress || buildingLoadProgress.complete) return snapshot.districts
    const loaded = new Set(buildingLoadProgress.loadedGroundDistricts)
    return snapshot.districts.filter((district) => loaded.has(district.name))
  }, [buildingLoadProgress, snapshot.districts])

  const handleBuildingLoadProgress = useCallback(
    (progress: BuildingLoadProgress | null) => {
      setBuildingLoadProgress(progress)
      onBuildingLoadProgress?.(progress)
    },
    [onBuildingLoadProgress]
  )

  useEffect(() => {
    if (isProgressivelyLoading) {
      setShowSecondaryDetails(false)
      return
    }

    const timeoutId = setTimeout(() => setShowSecondaryDetails(true), buildingLoadProgress?.complete ? 900 : 0)
    return () => clearTimeout(timeoutId)
  }, [buildingLoadProgress?.complete, isProgressivelyLoading])

  // Fog scales with city size so far districts fade into the horizon at any scale
  const cityMetrics = useMemo(() => {
    const spread = Math.max(cityBounds.spread, 20)
    return {
      fogDensity: Math.max(0.0002, Math.min(0.006, 0.12 / spread)),
      spread,
    }
  }, [cityBounds])

  // Adaptive camera far plane based on city size
  const farPlane = Math.max(5000, cityMetrics.spread * 5)

  return (
    <div ref={containerRef} className="relative" style={{ width: "100%", height: "100%" }}>
    <Canvas
      key={canvasKey}
      gl={{
        antialias: true,
        powerPreference: "high-performance",
        // Neutral keeps saturated district colours saturated; ACES washed lit walls out to pastel
        toneMapping: THREE.NeutralToneMapping,
        toneMappingExposure: 1.0,
      }}
      // Pause WebGL completely when covered by an editor tab or when window is hidden.
      frameloop={paused || docHidden ? "never" : needsContinuousLoop ? "always" : "demand"}
      shadows
      dpr={dpr}
      camera={{ position: [40, 40, 40], fov: 50, near: 1, far: farPlane }}
      style={{ width: "100%", height: "100%" }}
      eventSource={containerRef as React.RefObject<HTMLElement>}
    >
      <ContextLossHandler onLost={handleContextLost} />
      <AmbientFrameDriver enabled={needsAmbientTick && !paused && !docHidden} fps={20} />
      <ShadowMapManager
        snapshot={snapshot}
        terrainStyle={terrainStyle}
        islandLayout={islandLayout}
        loadedChunks={buildingLoadProgress?.loadedChunks ?? 0}
      />
      <color attach="background" args={[look.fog]} />
      <PerformanceMonitor onDecline={() => setDpr(1)} onIncline={() => setDpr([1, 1.5])} flipflops={3} onFallback={() => setDpr(1)} />
      <Suspense fallback={null}>
        <MemoLighting snapshot={snapshot} cityBounds={cityBounds} />
        <MemoGround snapshot={snapshot} cityBounds={cityBounds} farPlane={farPlane} />
        <MemoSceneEnvironment intensity={look.envIntensity} />
        <ClickCatcher />

        <MemoDistrictGround districts={groundDistricts} files={snapshot.files} />

        <MemoInstancedBuildings snapshot={snapshot} onLoadProgress={handleBuildingLoadProgress} />
        {showSecondaryDetails && (
          <>
            <BuildingLabelsProjector snapshot={snapshot} cityBounds={cityBounds} channel={labelChannel} />
            <SelectionMarker snapshot={snapshot} />
            <DependencyPipes snapshot={snapshot} />
            {agentMode && (
              <>
                <AgentWorkers
                  snapshot={snapshot}
                  sessions={agents.sessions}
                  uncommitted={agents.uncommitted}
                  profiles={agents.profiles}
                />
                <AgentTrails
                  snapshot={snapshot}
                  sessions={agents.sessions}
                  profiles={agents.profiles}
                  channel={waypointChannel}
                />
              </>
            )}
          </>
        )}
        <CameraController snapshot={snapshot} cityBounds={cityBounds} />
        <CameraFarPlane far={farPlane} />

        {/* Sky atmosphere; dotted street lamps stay on Infinite plain mode only */}
        <MemoNightSky centerX={cityBounds.centerX} centerZ={cityBounds.centerZ} radius={farPlane * 0.8} />
        {terrainStyle === "plain" && <MemoStreetLights districts={snapshot.districts} />}
      </Suspense>

      <fogExp2 attach="fog" args={[look.fog, cityMetrics.fogDensity * look.fogScale]} />
    </Canvas>
    {showSecondaryDetails && <CityLabelsOverlay channel={labelChannel} />}
    {showSecondaryDetails && agentMode && showBuildingLabels && (
      <AgentWaypointsOverlay channel={waypointChannel} />
    )}
    </div>
  )
}

function CitySceneStandalone({ snapshot }: CitySceneProps) {
  return <CitySceneCanvas snapshot={snapshot} />
}

export default CitySceneStandalone
