"use client"

import { TriangleAlertIcon as AlertTriangle } from "@/components/ui/icons"
import { Component, memo, type ReactNode, useDeferredValue, useState, useEffect, useRef, useCallback } from "react"
import dynamic from "next/dynamic"
import type { CitySnapshot, LayoutMode } from "@/lib/types/city"
import { regroupProject } from "@/lib/tauri"
import { isTypingTarget } from "@/lib/keyboard"
import { isPathHidden, useCityStore } from "./use-city-store"
import { ProjectShell } from "./project-shell"
import { CITY_TAB, useEditorStore } from "./use-editor-store"
import { LoadingStatus } from "@/components/ui/loader"
import type { CitySceneProps } from "./city-scene"
import type { BuildingLoadProgress } from "./instanced-buildings"
import { LoadStrip } from "./load-strip"
import { cx } from "@/utils/cx"

function Opening({ text }: { text: string }) {
  return (
    <div className="absolute inset-0 flex items-center justify-center bg-(--bg-deep)">
      <LoadingStatus text={text} />
    </div>
  )
}

const CitySceneCanvas = dynamic(() => import("./city-scene").then((mod) => ({ default: mod.CitySceneCanvas })), { ssr: false })

const City2DCanvas = dynamic(() => import("./city-2d-canvas").then((mod) => ({ default: mod.City2DCanvas })), {
  ssr: false,
  loading: () => <Opening text="Opening the map" />,
})

const CityNetworkCanvas = dynamic(() => import("./city-network-canvas").then((mod) => ({ default: mod.CityNetworkCanvas })), {
  ssr: false,
  loading: () => <Opening text="Opening the network" />,
})

/**
 * The 3D city, behind its loader until the first frame is drawn. Building it is the slowest thing
 * the app does, so it stays, still and out of sight, while another view is open. Hidden, it takes
 * no updates; the latest ones arrive when it is shown again.
 */
const CityStage = memo(function CityStage({ hidden, ...props }: CitySceneProps & { hidden: boolean }) {
  const [drawn, setDrawn] = useState(false)
  const handleDrawn = useCallback(() => setDrawn(true), [])
  return (
    <div className={cx("absolute inset-0", hidden && "invisible")}>
      <CitySceneCanvas {...props} paused={hidden || props.paused} onDrawn={handleDrawn} />
      {!drawn && <Opening text="Opening the city" />}
    </div>
  )
}, (previous, next) => previous.hidden && next.hidden)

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

  componentDidCatch(error: Error) {
    reportError(error)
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
  sidebarActions?: ReactNode
  /** Called after files are created, renamed or deleted, to rebuild the city. */
  onFilesChanged?: () => void
  /** For a city of a folder on this computer: choose where that folder is now. */
  onChangeFolder?: () => void
  /** Whether the city leaves out what .gitignore names. */
  respectGitignore: boolean
  /** Builds the city again with or without those files. Missing while it is being built. */
  onRespectGitignoreChange?: (respect: boolean) => void
}

function BuildingLoadStrip({ progress, leaving }: { progress: BuildingLoadProgress; leaving: boolean }) {
  const percent = (progress.loadedFiles / progress.totalFiles) * 100
  const detail = `${progress.loadedFiles.toLocaleString()} / ${progress.totalFiles.toLocaleString()}`
  return <LoadStrip label="Loading buildings" percent={percent} detail={detail} leaving={leaving} />
}

function ProjectVisualizationInner({ snapshot: originalSnapshot, projectName, projectId, projectRoot, repoUrl, sidebarActions, onFilesChanged, onChangeFolder, respectGitignore, onRespectGitignoreChange }: Props) {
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
  const layoutMode = useCityStore((s) => s.layoutMode)
  const setRepoUrl = useCityStore((s) => s.setRepoUrl)
  const resetProjectState = useCityStore((s) => s.resetProjectState)
  /** The folder that is shown as its own city; it is a view of the same project. */
  const cityFolder = useEditorStore((s) => s.cityFolder)
  const shownRef = useRef({ layoutMode, cityFolder })
  const transitionStartRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Bumped by every recompute and project change; a result for an older id is dropped.
  const recomputeIdRef = useRef(0)
  // Groupings and folders of the current snapshot that were asked for before
  const regroupedRef = useRef(new Map<string, CitySnapshot>())
  const [isTransitioning, setIsTransitioning] = useState(false)
  const loadHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const recompute = useCallback(async (mode: LayoutMode, folder: string | null) => {
    const id = ++recomputeIdRef.current
    try {
      if (originalRef.current.files.length === 0) return
      if ((mode === "folder" && folder === null) || !projectId) {
        setCurrentSnapshot(originalRef.current)
        return
      }
      const key = `${mode}:${folder ?? ""}`
      const known = regroupedRef.current.get(key)
      const newSnapshot = known ?? (await regroupProject(projectId, originalRef.current, mode, folder ?? undefined))
      if (id !== recomputeIdRef.current) return
      if (folder !== null && newSnapshot.files.length === 0) {
        const { close, setFileError } = useEditorStore.getState()
        close(CITY_TAB + folder)
        setFileError(`${folder} has no files that stand in the city.`)
        return
      }
      regroupedRef.current.set(key, newSnapshot)
      setCurrentSnapshot(newSnapshot)
    } catch (err) {
      // Keep the current layout; the strip still goes away below
      console.error("Layout recompute failed:", err)
    } finally {
      if (id === recomputeIdRef.current) setIsTransitioning(false)
    }
  }, [projectId])

  // Update original ref if prop changes
  useEffect(() => {
    resetProjectState()
    recomputeIdRef.current++
    setIsTransitioning(false)
    originalRef.current = originalSnapshot
    regroupedRef.current.clear()
    // A folder that is open stays in view until its new city is ready
    if (shownRef.current.cityFolder === null) setCurrentSnapshot(originalSnapshot)
    else void recompute(shownRef.current.layoutMode, shownRef.current.cityFolder)
    setBuildingLoadProgress(null)
    setIsBuildingLoadLeaving(false)
    setNetworkProgress(null)
    if (loadHideTimerRef.current) clearTimeout(loadHideTimerRef.current)
  }, [originalSnapshot, resetProjectState, recompute])

  useEffect(() => {
    if (repoUrl) setRepoUrl(repoUrl)
  }, [repoUrl, setRepoUrl])

  // The city of another grouping or folder, after a moment that shows it is coming
  useEffect(() => {
    if (shownRef.current.layoutMode === layoutMode && shownRef.current.cityFolder === cityFolder) return
    shownRef.current = { layoutMode, cityFolder }
    if (transitionStartRef.current) clearTimeout(transitionStartRef.current)
    setIsTransitioning(true)

    // After a frame that shows the strip; recompute takes it away when it finishes
    transitionStartRef.current = setTimeout(() => void recompute(layoutMode, cityFolder), 50)

    return () => {
      if (transitionStartRef.current) clearTimeout(transitionStartRef.current)
    }
  }, [layoutMode, cityFolder, recompute])

  const setMode = useCityStore((s) => s.setMode)
  const toggleBuildingLabels = useCityStore((s) => s.toggleBuildingLabels)
  const selectedFile = useCityStore((s) => s.selectedFile)
  const selectFile = useCityStore((s) => s.selectFile)
  const viewDimension = useCityStore((s) => s.viewDimension)

  // The toolbar shows the choice at once; the view itself follows when it is ready
  const shownView = useDeferredValue(viewDimension)
  const [cityOpened, setCityOpened] = useState(shownView === "3d")
  if (shownView === "3d" && !cityOpened) setCityOpened(true)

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
    if (file && !isPathHidden(file.path, hiddenPaths)) return
    selectFile(null, null)
  }, [currentSnapshot.files, hiddenPaths, selectedFile, selectFile])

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
    <div role="application" aria-label={`Agentcity 3D visualization of ${projectName}`}>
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
        sidebarActions={sidebarActions}
        onFilesChanged={onFilesChanged}
        onChangeFolder={onChangeFolder}
        respectGitignore={respectGitignore}
        onRespectGitignoreChange={onRespectGitignoreChange}
      >
        {/* While text is selected, macOS would drag a picture of the city instead of turning it */}
        <div className="absolute inset-0" aria-hidden="true" onDragStart={(e) => e.preventDefault()}>
          {cityOpened && (
            <SceneErrorBoundary>
              <CityStage
                hidden={shownView !== "3d"}
                snapshot={currentSnapshot}
                // The project's picture on the dashboard shows all of it
                projectId={currentSnapshot.folder ? undefined : projectId}
                paused={editorInFront}
                onBuildingLoadProgress={handleBuildingLoadProgress}
              />
            </SceneErrorBoundary>
          )}
          <SceneErrorBoundary key={shownView}>
            {shownView === "2d" && <City2DCanvas snapshot={currentSnapshot} />}
            {shownView === "network" && (
              <CityNetworkCanvas
                snapshot={currentSnapshot}
                projectId={projectId}
                onStabilizationProgress={setNetworkProgress}
              />
            )}
          </SceneErrorBoundary>
        </div>

        {viewDimension === "3d" && buildingLoadProgress && <BuildingLoadStrip progress={buildingLoadProgress} leaving={isBuildingLoadLeaving} />}
        {networkProgress && (
          <LoadStrip
            label="Stabilizing network"
            percent={networkProgress.percent}
            leaving={!networkProgress.active}
          />
        )}

        {isTransitioning && <LoadStrip label="Laying out the city" percent={0} />}
      </ProjectShell>
    </div>
  )
}

export function ProjectVisualization(props: Props) {
  return <ProjectVisualizationInner {...props} />
}

export type { Props as ProjectVisualizationProps }
