"use client"

import { TriangleAlertIcon as AlertTriangle } from "@/components/ui/icons"
import { Component, type ErrorInfo, type ReactNode, useState, useEffect, useRef, useCallback } from "react"
import dynamic from "next/dynamic"
import type { CitySnapshot, LayoutMode } from "@/lib/types/city"
import { recomputeSnapshot } from "@/lib/tauri"
import { isTypingTarget } from "@/lib/keyboard"
import { isPathHidden, useCityStore } from "./use-city-store"
import { getExtension } from "./extension-filter"
import { ProjectShell } from "./project-shell"
import { useEditorStore } from "./use-editor-store"
import { Loader } from "@/components/ui/loader"
import type { BuildingLoadProgress } from "./instanced-buildings"
import { LoadStrip } from "./load-strip"

const CitySceneCanvas = dynamic(
  () => import("./city-scene").then((mod) => ({ default: mod.CitySceneCanvas })),
  {
    ssr: false,
    loading: () => (
      <div className="flex h-full w-full items-center justify-center bg-(--bg-deep)">
        <Loader size="md" text="Constructing city..." />
      </div>
    ),
  }
)

const City2DCanvas = dynamic(
  () => import("./city-2d-canvas").then((mod) => ({ default: mod.City2DCanvas })),
  {
    ssr: false,
    loading: () => (
      <div className="flex h-full w-full items-center justify-center bg-(--bg-deep)">
        <Loader size="md" text="Laying out blocks..." />
      </div>
    ),
  }
)

const CityNetworkCanvas = dynamic(
  () => import("./city-network-canvas").then((mod) => ({ default: mod.CityNetworkCanvas })),
  {
    ssr: false,
    loading: () => (
      <div className="flex h-full w-full items-center justify-center bg-(--bg-deep)">
        <Loader size="md" text="Building network..." />
      </div>
    ),
  }
)

class SceneErrorBoundary extends Component<
  { children: ReactNode },
  { hasError: boolean; error: Error | null }
> {
  constructor(props: { children: ReactNode }) {
    super(props)
    this.state = { hasError: false, error: null }
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error }
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error("3D Scene Error:", error, errorInfo)
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex h-full w-full items-center justify-center bg-(--bg-deep)">
          <div className="flex flex-col items-center gap-4 max-w-md text-center px-6">
            <div className="flex size-12 items-center justify-center bg-[color-mix(in_srgb,var(--sev-high)_14%,transparent)] rounded-full">
              <AlertTriangle className="size-5 text-(--sev-high)" aria-hidden="true" />
            </div>
            <h3 className="text-[12px] font-semibold text-(--cream)">Scene failed to render</h3>
            <p className="font-sans text-xs text-(--muted)">
              {this.state.error?.message ?? "An unexpected error occurred in the 3D visualization."}
            </p>
            <button
              onClick={() => this.setState({ hasError: false, error: null })}
              className="h-8 px-4 text-[12px] text-(--cream-dark) transition-colors hover:text-(--cream) active:translate-y-px bg-(--bg-card) hover:bg-(--bg-raised) rounded-full"
            >
              Retry
            </button>
          </div>
        </div>
      )
    }

    return this.props.children
  }
}

interface Props {
  snapshot: CitySnapshot
  projectName: string
  projectId?: string
  projectRoot?: string
  repoUrl?: string
  navbarActions?: ReactNode
  /** Called after files are created, renamed or deleted, to rebuild the city. */
  onFilesChanged?: () => void
}

function BuildingLoadStrip({ progress, leaving }: { progress: BuildingLoadProgress; leaving: boolean }) {
  const percent = (progress.loadedFiles / progress.totalFiles) * 100
  const detail = `${progress.loadedFiles.toLocaleString()} / ${progress.totalFiles.toLocaleString()}`
  return <LoadStrip label="Loading city geometry" percent={percent} detail={detail} leaving={leaving} />
}

function ProjectVisualizationInner({ snapshot: originalSnapshot, projectName, projectId, projectRoot, repoUrl, navbarActions, onFilesChanged }: Props) {
  // An open editor tab covers the city, so stop rendering it until the tab closes.
  const editorInFront = useEditorStore((s) => s.active !== null)
  const [currentSnapshot, setCurrentSnapshot] = useState(originalSnapshot)
  const [buildingLoadProgress, setBuildingLoadProgress] = useState<BuildingLoadProgress | null>(null)
  const [isBuildingLoadLeaving, setIsBuildingLoadLeaving] = useState(false)
  // Mirrored from CityNetworkCanvas via callback so the network view shares
  // the same bottom-center strip the city does. `null` = not stabilizing.
  const [networkProgress, setNetworkProgress] = useState<{ percent: number; active: boolean } | null>(null)
  const originalRef = useRef(originalSnapshot)
  const hiddenPaths = useCityStore((s) => s.hiddenPaths)
  const hiddenExtensions = useCityStore((s) => s.hiddenExtensions)
  const layoutMode = useCityStore((s) => s.layoutMode)
  const setRepoUrl = useCityStore((s) => s.setRepoUrl)
  const resetProjectState = useCityStore((s) => s.resetProjectState)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const prevLayoutRef = useRef<LayoutMode>(layoutMode)
  const transitionStartRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Bumped by every recompute and project change; a result for an older id is dropped.
  const recomputeIdRef = useRef(0)
  const [isTransitioning, setIsTransitioning] = useState(false)
  const loadHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Update original ref if prop changes
  useEffect(() => {
    resetProjectState()
    recomputeIdRef.current++
    setIsTransitioning(false)
    originalRef.current = originalSnapshot
    setCurrentSnapshot(originalSnapshot)
    setBuildingLoadProgress(null)
    setIsBuildingLoadLeaving(false)
    setNetworkProgress(null)
    if (loadHideTimerRef.current) clearTimeout(loadHideTimerRef.current)
  }, [originalSnapshot, resetProjectState])

  useEffect(() => {
    if (repoUrl) setRepoUrl(repoUrl)
  }, [repoUrl, setRepoUrl])

  const recompute = useCallback(async (mode: LayoutMode) => {
    const id = ++recomputeIdRef.current
    try {
      if (originalRef.current.files.length === 0) return
      if (mode === "folder") {
        setCurrentSnapshot(originalRef.current)
        return
      }
      const newSnapshot = await recomputeSnapshot(originalRef.current, [], [], mode)
      if (id === recomputeIdRef.current) setCurrentSnapshot(newSnapshot)
    } catch (err) {
      // Keep the current layout; the overlay still clears below
      console.error("Layout recompute failed:", err)
    } finally {
      if (id === recomputeIdRef.current) setIsTransitioning(false)
    }
  }, [])

  // Immediate re-layout on layout mode change with transition
  useEffect(() => {
    if (prevLayoutRef.current !== layoutMode) {
      prevLayoutRef.current = layoutMode
      if (debounceRef.current) {
        clearTimeout(debounceRef.current)
        debounceRef.current = null
      }
      if (transitionStartRef.current) clearTimeout(transitionStartRef.current)
      setIsTransitioning(true)

      // Small delay for visual feedback; recompute clears the overlay when it finishes
      transitionStartRef.current = setTimeout(() => void recompute(layoutMode), 50)
    }

    return () => {
      if (transitionStartRef.current) clearTimeout(transitionStartRef.current)
    }
  }, [layoutMode, recompute])

  const setMode = useCityStore((s) => s.setMode)
  const toggleBuildingLabels = useCityStore((s) => s.toggleBuildingLabels)
  const selectedFile = useCityStore((s) => s.selectedFile)
  const selectFile = useCityStore((s) => s.selectFile)
  const viewDimension = useCityStore((s) => s.viewDimension)

  // A view switch drops the old view's load strip. Done during render, not in an
  // effect, so it runs before the new view's mount effects report their progress.
  const [stripView, setStripView] = useState(viewDimension)
  if (stripView !== viewDimension) {
    setStripView(viewDimension)
    setBuildingLoadProgress(null)
    setIsBuildingLoadLeaving(false)
    setNetworkProgress(null)
  }

  useEffect(() => {
    if (!selectedFile) return
    const file = currentSnapshot.files.find((item) => item.path === selectedFile)
    if (
      file &&
      !isPathHidden(file.path, hiddenPaths) &&
      !hiddenExtensions.has(getExtension(file.path))
    ) {
      return
    }
    selectFile(null, null)
  }, [currentSnapshot.files, hiddenExtensions, hiddenPaths, selectedFile, selectFile])

  const handleBuildingLoadProgress = useCallback((progress: BuildingLoadProgress | null) => {
    if (loadHideTimerRef.current) {
      clearTimeout(loadHideTimerRef.current)
      loadHideTimerRef.current = null
    }

    if (!progress) {
      setIsBuildingLoadLeaving(true)
      loadHideTimerRef.current = setTimeout(() => {
        setBuildingLoadProgress(null)
        setIsBuildingLoadLeaving(false)
        loadHideTimerRef.current = null
      }, 260)
      return
    }

    setBuildingLoadProgress(progress)

    if (progress.complete) {
      loadHideTimerRef.current = setTimeout(() => {
        setIsBuildingLoadLeaving(true)
        loadHideTimerRef.current = setTimeout(() => {
          setBuildingLoadProgress(null)
          setIsBuildingLoadLeaving(false)
          loadHideTimerRef.current = null
        }, 260)
      }, 220)
      return
    }

    setIsBuildingLoadLeaving(false)
  }, [])

  useEffect(() => {
    return () => {
      if (loadHideTimerRef.current) clearTimeout(loadHideTimerRef.current)
    }
  }, [])

  // Global keyboard shortcuts: ?, 1-5 (viz modes), B (building labels)
  useEffect(() => {
    const MODE_KEYS: Record<string, import("./use-city-store").VisualizationMode> = {
      "1": "dependencies",
      "2": "complexity",
      "3": "unused",
      "4": "filesize",
      "5": "types",
    }

    function handleKeyDown(e: KeyboardEvent) {
      if (e.defaultPrevented || isTypingTarget(e)) return
      if (MODE_KEYS[e.key]) {
        e.preventDefault()
        setMode(MODE_KEYS[e.key])
        return
      }
      // B key: toggle building labels
      if (e.key === "b" || e.key === "B") {
        e.preventDefault()
        toggleBuildingLabels()
        return
      }
    }
    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [setMode, toggleBuildingLabels])

  return (
    <div role="application" aria-label={`CodeCity 3D visualization of ${projectName}`}>
      <div className="sr-only" role="status" aria-live="polite">
        Interactive 3D city visualization. Use the file tree on the left to browse files.
        Press Escape to deselect the current file. Press R to reset camera. WASD to pan.
      </div>

      <ProjectShell
        snapshot={currentSnapshot}
        explorerSnapshot={originalRef.current}
        projectName={projectName}
        projectId={projectId}
        projectRoot={projectRoot}
        repoUrl={repoUrl}
        navbarActions={navbarActions}
        onFilesChanged={onFilesChanged}
      >
        <div className={`absolute inset-0 transition-opacity duration-300 ${isTransitioning ? "opacity-60" : "opacity-100"}`} aria-hidden="true">
          <SceneErrorBoundary key={viewDimension}>
            {viewDimension === "3d" && (
              <CitySceneCanvas snapshot={currentSnapshot} paused={editorInFront} onBuildingLoadProgress={handleBuildingLoadProgress} />
            )}
            {viewDimension === "2d" && <City2DCanvas snapshot={currentSnapshot} />}
            {viewDimension === "network" && (
              <CityNetworkCanvas snapshot={currentSnapshot} onStabilizationProgress={setNetworkProgress} />
            )}
          </SceneErrorBoundary>
        </div>

        {buildingLoadProgress && <BuildingLoadStrip progress={buildingLoadProgress} leaving={isBuildingLoadLeaving} />}
        {networkProgress && (
          <LoadStrip
            label="Stabilizing network"
            percent={networkProgress.percent}
            leaving={!networkProgress.active}
          />
        )}

        {/* Layout transition overlay */}
        {isTransitioning && (
          <div className="absolute inset-0 z-50 flex items-center justify-center pointer-events-none">
            <div className="bg-[color-mix(in_srgb,var(--bg-card)_85%,transparent)] backdrop-blur-2xl border border-(--border-pixel) rounded-[10px] shadow-(--shadow-lg) px-5 py-3">
              <Loader size="sm" text="Rebuilding layout..." />
            </div>
          </div>
        )}
      </ProjectShell>
    </div>
  )
}

export function ProjectVisualization(props: Props) {
  return <ProjectVisualizationInner {...props} />
}

export type { Props as ProjectVisualizationProps }
