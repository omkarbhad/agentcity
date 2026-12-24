"use client"

import { memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Canvas, useFrame, useThree, type ThreeEvent } from "@react-three/fiber"
import { PerformanceMonitor } from "@react-three/drei"
import * as THREE from "three"
import type { CitySnapshot } from "@/lib/types/city"
import { Lighting } from "./lighting"
import { Ground } from "./ground"
import { DistrictGround } from "./district-ground"
import { InstancedBuildings, type BuildingLoadProgress } from "./instanced-buildings"
import { DependencyPipes } from "./dependency-pipes"
import { CameraController } from "./camera-controller"
import { CityPhotographer } from "./city-photographer"
import { ReleaseOnClose } from "./release-on-close"
import { RisingGroup } from "./rising-group"
import { SelectionMarker } from "./selection-marker"
import {
  BuildingLabelsProjector,
  CityLabelsOverlay,
  createLabelChannel,
} from "./building-labels"
import { compileScene } from "@/lib/visualization/compile-scene"
import { IS_PREVIEW } from "@/lib/base-path"
import { NightSky } from "./city-atmosphere"
import { useSceneLook } from "@/lib/theme"
import { useSettings } from "@/lib/settings"
import { applyReadableCityLayout } from "@/lib/visualization/city-layout"
import { regroupSnapshotByFolderDepth } from "@/lib/visualization/island-folder-depth"
import { sceneFps, slowBelow } from "@/lib/visualization/scene-fps"
import { useCityStore } from "./use-city-store"
import { AgentWorkers } from "./agent-workers"
import { AgentTrails } from "./agent-trails"
import {
  AgentWaypointsOverlay,
  createAgentWaypointChannel,
} from "./agent-waypoints-overlay"
import { useAgentActivity } from "./use-agent-activity"
import { getCityBounds } from "@/lib/visualization/city-bounds"

export interface CitySceneProps {
  snapshot: CitySnapshot
  /** The project whose picture on the home page is taken from this view. */
  projectId?: string
  onBuildingLoadProgress?: (progress: BuildingLoadProgress | null) => void
  /** Called once, when the first frame is drawn. */
  onDrawn?: () => void
  /** Stop rendering (frameloop "never") while the city is hidden, e.g. behind an editor tab. */
  paused?: boolean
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

/** Draws the demand-driven canvas at a fixed rate; 0 leaves it still. */
function FrameDriver({ fps }: { fps: number }) {
  const invalidate = useThree((s) => s.invalidate)
  useEffect(() => {
    if (fps <= 0) return
    const id = window.setInterval(() => invalidate(), Math.round(1000 / fps))
    return () => window.clearInterval(id)
  }, [fps, invalidate])
  return null
}

/** Long enough to enjoy the water, short enough not to keep the graphics card busy for nobody. */
const IDLE_AFTER_MS = 10_000

/** Whether the window has focus, and whether the person has left it alone for a while. */
function useWindowAttention() {
  const [focused, setFocused] = useState(true)
  const [idle, setIdle] = useState(false)
  useEffect(() => {
    let timer = 0
    const active = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => setIdle(true), IDLE_AFTER_MS)
      setIdle(false)
    }
    const onFocus = () => {
      setFocused(true)
      active()
    }
    const onBlur = () => setFocused(false)
    const inputs = ["pointermove", "pointerdown", "wheel", "keydown"] as const
    setFocused(document.hasFocus())
    active()
    window.addEventListener("focus", onFocus)
    window.addEventListener("blur", onBlur)
    for (const name of inputs) window.addEventListener(name, active, { passive: true })
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener("focus", onFocus)
      window.removeEventListener("blur", onBlur)
      for (const name of inputs) window.removeEventListener(name, active)
    }
  }, [])
  return { focused, idle }
}

const MemoLighting = memo(Lighting)
const MemoGround = memo(Ground)
const MemoDistrictGround = memo(DistrictGround)
const MemoInstancedBuildings = memo(InstancedBuildings)
const MemoNightSky = memo(NightSky)

/** A graphics driver that never answers must not keep the city out of sight. */
const PREPARE_LIMIT_MS = 6000

/**
 * Lets the graphics driver prepare the city's materials while the loader moves. Drawn without
 * this, the first frame stops the whole window until they are ready, for seconds.
 */
function PrepareMaterials({ onReady }: { onReady: () => void }) {
  const { gl, scene, camera } = useThree()
  useEffect(() => {
    let gone = false
    const ready = () => {
      if (!gone) onReady()
    }
    const limit = setTimeout(ready, PREPARE_LIMIT_MS)
    const stop = compileScene(gl, scene, camera, ready)
    return () => {
      stop()
      gone = true
      clearTimeout(limit)
    }
  }, [gl, scene, camera, onReady])
  return null
}

/**
 * Shows its children once the graphics driver has prepared everything in the scene, hidden parts too.
 * Otherwise the city stops at the first landing, the first trail and every other first.
 */
function ShowPrepared({ children }: { children: React.ReactNode }) {
  const { gl, scene, camera, invalidate } = useThree()
  const group = useRef<THREE.Group>(null)
  useEffect(() => {
    const show = () => {
      if (group.current) group.current.visible = true
      invalidate()
    }
    const limit = setTimeout(show, PREPARE_LIMIT_MS)
    // The agents take their places after the first render
    let stop = () => {}
    const start = setTimeout(() => {
      stop = compileScene(gl, scene, camera, show)
    }, 100)
    return () => {
      clearTimeout(start)
      stop()
      clearTimeout(limit)
    }
  }, [gl, scene, camera, invalidate])
  return <group ref={group} visible={false}>{children}</group>
}

/** Says when there is something to see, so the loader can go. */
function FirstFrame({ onDrawn }: { onDrawn?: () => void }) {
  const told = useRef(false)
  useFrame(() => {
    if (told.current) return
    told.current = true
    onDrawn?.()
  })
  return null
}

/** Canvas-only scene: zustand store is global, no provider needed. */
export function CitySceneCanvas({ snapshot: rawSnapshot, projectId, onBuildingLoadProgress, onDrawn, paused = false }: CitySceneProps) {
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
    () => applyReadableCityLayout(groupedSnapshot, isIsland ? islandLayout : "single"),
    [groupedSnapshot, isIsland, islandLayout]
  )
  // Read here, outside the canvas: react-query's context does not reach inside it
  const agentMode = useCityStore((s) => s.agentMode)
  const showBuildingLabels = useCityStore((s) => s.showBuildingLabels)
  const hasSelection = useCityStore((s) => s.selectedFile !== null)
  const agents = useAgentActivity()
  const hasLiveAgents = agentMode && agents.sessions.some((s) => s.active)
  const attention = useWindowAttention()
  const fps = sceneFps({ liveAgents: hasLiveAgents, ambient: isIsland || hasSelection || agentMode, ...attention })
  const [buildingLoadProgress, setBuildingLoadProgress] = useState<BuildingLoadProgress | null>(null)
  // Labels, agents and the photographer wait until every building stands in its place
  const [settled, setSettled] = useState(false)
  const labelChannel = useMemo(() => createLabelChannel(), [])
  const waypointChannel = useMemo(() => createAgentWaypointChannel(), [])
  const [canvasKey, setCanvasKey] = useState(0)
  // As sharp as the screen, up to 2x. A computer that cannot keep up gets half a step less at a time.
  const [sharpness, setSharpness] = useState(2)
  // It may only have been busy with something else, so coming back to the window tries again
  useEffect(() => setSharpness(2), [attention.focused])
  const [docHidden, setDocHidden] = useState(false)
  const [prepared, setPrepared] = useState(false)
  const handlePrepared = useCallback(() => setPrepared(true), [])
  const still = paused || docHidden || !prepared
  useEffect(() => {
    const onVis = () => setDocHidden(document.visibilityState === "hidden")
    onVis()
    document.addEventListener("visibilitychange", onVis)
    return () => document.removeEventListener("visibilitychange", onVis)
  }, [])
  const containerRef = useRef<HTMLDivElement>(null)
  const handleContextLost = useCallback(() => setCanvasKey((k) => k + 1), [])
  const cityBounds = useMemo(() => getCityBounds(snapshot.files), [snapshot.files])
  const showSecondaryDetails = settled && (!buildingLoadProgress || buildingLoadProgress.complete)
  const layout = useMemo(
    () => snapshot.districts.map(({ bounds: b }) => `${Math.round(b.x)},${Math.round(b.z)},${Math.round(b.width)}`).join(),
    [snapshot.districts]
  )
  const handleBuildingLoadProgress = useCallback(
    (progress: BuildingLoadProgress | null) => {
      setBuildingLoadProgress(progress)
      onBuildingLoadProgress?.(progress)
    },
    [onBuildingLoadProgress]
  )

  // Fog scales with city size so far districts fade into the horizon at any scale
  const cityMetrics = useMemo(() => {
    const spread = Math.max(cityBounds.spread, 20)
    return {
      fogDensity: Math.min(0.006, 0.12 / spread),
      spread,
    }
  }, [cityBounds])

  // Adaptive camera far plane based on city size
  const farPlane = Math.max(5000, cityMetrics.spread * 5)

  return (
    <div ref={containerRef} className="relative" style={{ width: "100%", height: "100%" }}>
    <Canvas
      key={canvasKey}
      // The default waits 50 ms after the last change, so the city would trail a panel being dragged.
      resize={{ scroll: false, debounce: 0 }}
      gl={{
        antialias: true,
        powerPreference: "high-performance",
        // Neutral keeps saturated district colours saturated; ACES washed lit walls out to pastel
        toneMapping: THREE.NeutralToneMapping,
        toneMappingExposure: 1.0,
      }}
      // Pause WebGL completely when covered by an editor tab or when window is hidden.
      frameloop={still ? "never" : "demand"}
      // The type three really draws. Plain `shadows` asks for one it replaces in the first frame,
      // and then every material is prepared twice
      shadows="percentage"
      dpr={[1, IS_PREVIEW ? Math.min(sharpness, 1.5) : sharpness]}
      camera={{ position: [40, 40, 40], fov: 50, near: 1, far: farPlane }}
      style={{ width: "100%", height: "100%" }}
      eventSource={containerRef as React.RefObject<HTMLElement>}
      // Asking each shader for its errors makes the window wait for the graphics driver
      onCreated={({ gl }) => { gl.debug.checkShaderErrors = process.env.NODE_ENV !== "production" }}
    >
      <ContextLossHandler onLost={handleContextLost} />
      <ReleaseOnClose />
      <FrameDriver fps={still ? 0 : fps} />
      <ShadowMapManager
        snapshot={snapshot}
        terrainStyle={terrainStyle}
        islandLayout={islandLayout}
        loadedChunks={buildingLoadProgress?.loadedChunks ?? 0}
      />
      <color attach="background" args={[look.fog]} />
      {settled && (
        <PerformanceMonitor
          bounds={() => [slowBelow(fps), Infinity]}
          onDecline={() => setSharpness((now) => Math.max(1, now - 0.5))}
        />
      )}
      <Suspense fallback={null}>
        <FirstFrame onDrawn={onDrawn} />
        <MemoLighting snapshot={snapshot} cityBounds={cityBounds} />
        <MemoGround snapshot={snapshot} cityBounds={cityBounds} farPlane={farPlane} layout={layout} />
        <ClickCatcher />

        <RisingGroup version={layout}>
          <MemoDistrictGround snapshot={snapshot} cityBounds={cityBounds} />
        </RisingGroup>
        <MemoInstancedBuildings snapshot={snapshot} onLoadProgress={handleBuildingLoadProgress} onSettled={setSettled} />
        {showSecondaryDetails && (
          <>
            <BuildingLabelsProjector snapshot={snapshot} cityBounds={cityBounds} channel={labelChannel} />
            <SelectionMarker snapshot={snapshot} />
            <DependencyPipes snapshot={snapshot} />
            {projectId && !IS_PREVIEW && <CityPhotographer snapshot={snapshot} cityBounds={cityBounds} projectId={projectId} />}
            {agentMode && agents.sessions.length > 0 && (
              <ShowPrepared>
                <AgentWorkers
                  snapshot={snapshot}
                  sessions={agents.sessions}
                  profiles={agents.profiles}
                />
                <AgentTrails
                  snapshot={snapshot}
                  sessions={agents.sessions}
                  profiles={agents.profiles}
                  channel={waypointChannel}
                />
              </ShowPrepared>
            )}
          </>
        )}
        <CameraController snapshot={snapshot} cityBounds={cityBounds} />
        <CameraFarPlane far={farPlane} />

        {/* Sky atmosphere */}
        <MemoNightSky centerX={cityBounds.centerX} centerZ={cityBounds.centerZ} radius={farPlane * 0.8} />
        {/* Last, so everything else is in the scene */}
        <PrepareMaterials onReady={handlePrepared} />
      </Suspense>

      <fogExp2 attach="fog" args={[look.fog, cityMetrics.fogDensity * look.fogScale]} />
    </Canvas>
    {showSecondaryDetails && <CityLabelsOverlay channel={labelChannel} sessions={agents.sessions} />}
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
