"use client"

import { useRef, useMemo, useEffect, useCallback, useLayoutEffect, useState } from "react"
import { useFrame, useThree, type ThreeEvent } from "@react-three/fiber"
import * as THREE from "three"
import type { CitySnapshot } from "@/lib/types/city"
import { useCityStore, isPathHidden } from "./use-city-store"
import { DIMMED, getBuildingColor, clamp } from "@/lib/visualization/color-utils"
import {
  getBuildingHeight,
  getBuildingWidth,
  HOVERED_SCALE,
  ISLAND_PLAZA_Y,
  SELECTED_SCALE,
} from "@/lib/visualization/building-dimensions"
import { useSceneLook } from "@/lib/theme"
import { getFileColor } from "@/lib/district-colors"
import { useResolvedTheme, useSettings } from "@/lib/settings"
import { isTypingTarget } from "@/lib/keyboard"
import { createBuildingMaterial } from "./building-material"
import { ClassicInstancedBuildings } from "./classic-instanced-buildings"
import {
  ARCHETYPE_COUNT,
  createArchetypeGeometries,
  createFarGeometries,
  getArchetypeRoofWidth,
  pickBuildingArchetype,
  type BuildingArchetype,
} from "@/lib/visualization/building-archetypes"
import { BuildingMotion, createBuildingDepthMaterial, startDelays } from "@/lib/visualization/building-motion"
import { tileFiles } from "@/lib/visualization/building-tiles"

export interface InstancedBuildingsProps {
  snapshot: CitySnapshot
  onLoadProgress?: (progress: BuildingLoadProgress | null) => void
  /** False when buildings start to move, true once all of them stand. */
  onSettled: (settled: boolean) => void
}

export interface BuildingLoadProgress {
  loadedChunks: number
  totalChunks: number
  loadedFiles: number
  totalFiles: number
  loadedDistricts: string[]
  loadedGroundDistricts: string[]
  complete: boolean
}

const CLICK_THRESHOLD_PX = 6
const PODIUM_HEIGHT = 0.24
const DIMMED_LIGHT = 0.02
const SELECTED_LIGHT = 1.25
const PROGRESSIVE_THRESHOLD = 1200
const CHUNK_SIZE = 800
/** Every step redraws the city and its shadows, so a huge one takes larger steps instead of more of them. */
const MAX_CHUNKS = 30
const CHUNK_LOAD_DELAY_MS = 45
const MOVEMENT_IDLE_MS = 220
const MOVING_CHUNK_DELAY_MS = 650
const snapshotLoadProgress = new Map<string, number>()
const SPIRE_COUNT = 10
/** In a larger city the shadows are drawn once the buildings stand, not while they move. */
export const SHADOWS_FOLLOW_BELOW = 4000
/** Past this, a building is a dozen pixels wide and its simple shape does. */
const DETAIL_DISTANCE = 110

function getTopFolder(path: string): string {
  const slashIndex = path.indexOf("/")
  if (slashIndex === -1) return "_root"
  return path.slice(0, slashIndex)
}

function buildFolderChunks(files: CitySnapshot["files"]): number[][] {
  const folderMap = new Map<string, number[]>()

  files.forEach((file, index) => {
    const folder = getTopFolder(file.path)
    const indices = folderMap.get(folder)
    if (indices) {
      indices.push(index)
    } else {
      folderMap.set(folder, [index])
    }
  })

  const maxChunkSize = Math.max(CHUNK_SIZE, Math.ceil(files.length / MAX_CHUNKS))
  const chunks: number[][] = []

  Array.from(folderMap.entries())
    .sort(([a], [b]) => {
      if (a === "_root") return -1
      if (b === "_root") return 1
      return a.localeCompare(b)
    })
    .forEach(([, indices]) => {
      for (let start = 0; start < indices.length; start += maxChunkSize) {
        chunks.push(indices.slice(start, start + maxChunkSize))
      }
    })

  return chunks
}

/** The same for a city laid out another way, so its buildings are not loaded in steps again. */
function getSnapshotLoadKey({ files, stats }: CitySnapshot): string {
  return `${files.length}:${stats.totalLines}`
}

/** Deterministic 90-degree orientation so slanted & L-shaped buildings face varied streets. */
function getBuildingRotationY(file: CitySnapshot["files"][number], arch: BuildingArchetype): number {
  if (arch !== 2 && arch !== 3) return 0
  let hash = 0
  for (let i = 0; i < file.path.length; i++) {
    hash = (hash * 31 + file.path.charCodeAt(i)) | 0
  }
  return (Math.abs(hash) % 4) * (Math.PI / 2)
}

function IslandInstancedBuildings({ snapshot, onLoadProgress, onSettled }: InstancedBuildingsProps) {
  const { gl, invalidate } = useThree()
  /** One mesh per shape and neighbourhood of the city. */
  const meshRefs = useRef<(THREE.InstancedMesh | null)[]>([])
  const platformRef = useRef<THREE.InstancedMesh>(null)
  const antennaCylRef = useRef<THREE.InstancedMesh>(null)
  const antennaTipRef = useRef<THREE.InstancedMesh>(null)
  const beaconMatRef = useRef<THREE.MeshBasicMaterial>(null)
  const spireRef = useRef<THREE.InstancedMesh>(null)
  const needleRef = useRef<THREE.InstancedMesh>(null)
  const roofDecorRef = useRef<THREE.Group>(null)

  const pointerDownPos = useRef<{ x: number; y: number; fileIndex: number | undefined } | null>(null)
  const lastMovementAtRef = useRef(0)
  const lastChunkLoadedAtRef = useRef(0)
  const lastHoveredIdxRef = useRef<number | null>(null)
  const dirtyMeshRef = useRef<boolean[]>([])

  const count = snapshot.files.length
  const shouldLoadProgressively = count > PROGRESSIVE_THRESHOLD
  const loadKey = useMemo(() => getSnapshotLoadKey(snapshot), [snapshot])
  const folderChunks = useMemo(() => buildFolderChunks(snapshot.files), [snapshot.files])
  const { orderedFileIndices, chunkEndOffsets } = useMemo(() => {
    if (!shouldLoadProgressively) {
      const all = snapshot.files.map((_, index) => index)
      return { orderedFileIndices: all, chunkEndOffsets: [all.length] }
    }
    const ordered: number[] = []
    const offsets: number[] = []
    for (const chunk of folderChunks) {
      ordered.push(...chunk)
      offsets.push(ordered.length)
    }
    return { orderedFileIndices: ordered, chunkEndOffsets: offsets }
  }, [folderChunks, shouldLoadProgressively, snapshot.files])

  const firstChunkCount = shouldLoadProgressively ? Math.min(2, folderChunks.length) : folderChunks.length
  const initialChunkCount = shouldLoadProgressively
    ? Math.max(firstChunkCount, snapshotLoadProgress.get(loadKey) ?? firstChunkCount)
    : folderChunks.length
  const [loadedChunkCount, setLoadedChunkCount] = useState(initialChunkCount)

  const loadedFileCount = useMemo(() => {
    if (!shouldLoadProgressively) return orderedFileIndices.length
    const clampedChunk = Math.min(loadedChunkCount, chunkEndOffsets.length)
    return clampedChunk > 0 ? chunkEndOffsets[clampedChunk - 1] : 0
  }, [chunkEndOffsets, loadedChunkCount, orderedFileIndices.length, shouldLoadProgressively])

  const loadedFileIndices = useMemo(
    () => orderedFileIndices.slice(0, loadedFileCount),
    [orderedFileIndices, loadedFileCount]
  )

  const loadedIndices = useMemo(() => new Set(loadedFileIndices), [loadedFileIndices])

  const fileIndexByPath = useMemo(() => {
    const map = new Map<string, number>()
    snapshot.files.forEach((file, index) => map.set(file.path, index))
    return map
  }, [snapshot.files])

  const loadedDistricts = useMemo(() => {
    const districts = new Set<string>()
    for (let k = 0; k < loadedFileCount; k++) {
      const file = snapshot.files[orderedFileIndices[k]]
      if (file) districts.add(file.district)
    }
    return Array.from(districts)
  }, [loadedFileCount, orderedFileIndices, snapshot.files])

  const loadedGroundDistricts = useMemo(() => {
    const loaded: string[] = []
    for (const district of snapshot.districts) {
      if (district.files.length === 0) continue
      const isFullyLoaded = district.files.every((path) => {
        const index = fileIndexByPath.get(path) ?? -1
        return index >= 0 && loadedIndices.has(index)
      })
      if (isFullyLoaded) loaded.push(district.name)
    }
    return loaded
  }, [fileIndexByPath, loadedIndices, snapshot.districts])

  const getDimensions = useCallback((f: CitySnapshot["files"][number]) => {
    const height = getBuildingHeight(f)
    const base = getBuildingWidth(f) * 0.9
    const h = Math.sin(f.path.length * 17.3 + f.lines * 0.37) * 0.5 + 0.5
    const aspect = height >= 2.6 ? 0.9 + h * 0.2 : 0.95 + h * 0.1
    const width = base * Math.min(1.06, aspect)
    const depth = base * Math.min(1.06, 1 / aspect)
    return { height, width, depth }
  }, [])

  // Precompute deterministic buckets (a shape in a neighbourhood) & monotonic slots across all ordered files once per layout
  const { fullBuckets, fullSlotMap, fullArchMap, fullCounts, tiles } = useMemo(() => {
    const { tileOf, tiles } = tileFiles(snapshot.files)
    const buckets: number[][] = Array.from({ length: ARCHETYPE_COUNT * tiles }, () => [])
    const slotMap = new Map<number, { arch: BuildingArchetype; mesh: number; slot: number }>()
    const archMap = new Map<number, BuildingArchetype>()

    for (const fileIndex of orderedFileIndices) {
      const file = snapshot.files[fileIndex]
      const height = getBuildingHeight(file)
      const arch = pickBuildingArchetype(file, height)
      const mesh = tileOf[fileIndex] * ARCHETYPE_COUNT + arch
      const slot = buckets[mesh].length
      buckets[mesh].push(fileIndex)
      slotMap.set(fileIndex, { arch, mesh, slot })
      archMap.set(fileIndex, arch)
    }

    return {
      fullBuckets: buckets,
      fullSlotMap: slotMap,
      fullArchMap: archMap,
      fullCounts: buckets.map((b) => b.length),
      tiles,
    }
  }, [orderedFileIndices, snapshot.files])

  const loadedCounts = useMemo(() => {
    if (!shouldLoadProgressively || loadedFileCount === orderedFileIndices.length) return fullCounts
    const counts = Array(fullCounts.length).fill(0)
    for (let k = 0; k < loadedFileCount; k++) {
      const loc = fullSlotMap.get(orderedFileIndices[k])
      if (loc) counts[loc.mesh]++
    }
    return counts
  }, [fullCounts, fullSlotMap, loadedFileCount, orderedFileIndices, shouldLoadProgressively])

  // What each mesh can cover once every building stands, so culling and picking are right from the start
  const meshBounds = useMemo(
    () =>
      fullBuckets.map((bucket) => {
        const box = new THREE.Box3()
        for (const i of bucket) {
          const { x, z } = snapshot.files[i].position
          const { height, width, depth } = getDimensions(snapshot.files[i])
          const half = Math.max(width, depth) * SELECTED_SCALE * 0.5
          box.min.min(new THREE.Vector3(x - half, 0, z - half))
          box.max.max(new THREE.Vector3(x + half, height * SELECTED_SCALE, z + half))
        }
        return box.getBoundingSphere(new THREE.Sphere())
      }),
    [fullBuckets, getDimensions, snapshot.files]
  )

  // Shared architectural PBR facade material + 5 sculpted archetype geometries per neighbourhood, sized to each bucket
  const motion = useMemo(() => new BuildingMotion(), [])
  const settledRef = useRef<boolean | null>(null)
  /** Where every file stood before the city was laid out anew. */
  const cameFrom = useRef(new Map<string, CitySnapshot["files"][number]>())
  const buildingMaterial = useMemo(() => createBuildingMaterial(motion.clock), [motion])
  const depthMaterial = useMemo(() => createBuildingDepthMaterial(motion.clock), [motion])
  useEffect(() => () => depthMaterial.dispose(), [depthMaterial])
  const look = useSceneLook()
  const isLightTheme = useResolvedTheme() === "light"
  useEffect(() => {
    buildingMaterial.userData.setLook(look, isLightTheme)
    invalidate()
  }, [buildingMaterial, look, isLightTheme, invalidate])

  const geometries = useMemo(
    () =>
      Array.from({ length: tiles }, (_, tile) =>
        createArchetypeGeometries(fullCounts.slice(tile * ARCHETYPE_COUNT, (tile + 1) * ARCHETYPE_COUNT))
      ).flat(),
    [fullCounts, tiles]
  )
  // Only a city of several neighbourhoods has parts far enough away to need these
  const farGeometries = useMemo(
    () =>
      tiles === 1
        ? null
        : Array.from({ length: tiles }, createFarGeometries)
            .flat()
            .map((geometry, m) =>
              geometry
                .setAttribute("aLit", geometries[m].getAttribute("aLit"))
                .setAttribute("aMove", geometries[m].getAttribute("aMove"))
            ),
    [geometries, tiles]
  )
  useEffect(() => () => buildingMaterial.dispose(), [buildingMaterial])
  useEffect(() => () => geometries.forEach((g) => g.dispose()), [geometries])
  useEffect(() => () => farGeometries?.forEach((g) => g.dispose()), [farGeometries])

  const _dummy = useRef(new THREE.Object3D())

  const selectedFile = useCityStore((s) => s.selectedFile)
  const selectedIndex = useCityStore((s) => s.selectedIndex)
  const visualizationMode = useCityStore((s) => s.visualizationMode)
  const hiddenPaths = useCityStore((s) => s.hiddenPaths)
  const highlightedFiles = useCityStore((s) => s.highlightedFiles)
  const selectFile = useCityStore((s) => s.selectFile)
  const openCodeViewer = useCityStore((s) => s.openCodeViewer)
  const hoverFile = useCityStore((s) => s.hoverFile)

  // Trigger on-demand render when hoveredIndex changes without re-rendering this component
  useEffect(() => {
    let prevHovered = useCityStore.getState().hoveredIndex
    return useCityStore.subscribe((state) => {
      if (state.hoveredIndex !== prevHovered) {
        prevHovered = state.hoveredIndex
        invalidate()
      }
    })
  }, [invalidate])

  useEffect(() => {
    if (!shouldLoadProgressively) return
    const markMovement = () => {
      lastMovementAtRef.current = performance.now()
    }
    function handleKeyDown(e: KeyboardEvent) {
      const key = e.key.toLowerCase()
      if (["w", "a", "s", "d", "arrowup", "arrowdown", "arrowleft", "arrowright"].includes(key)) {
        markMovement()
      }
    }
    window.addEventListener("wheel", markMovement, { passive: true })
    window.addEventListener("pointerdown", markMovement, { passive: true })
    window.addEventListener("pointermove", markMovement, { passive: true })
    window.addEventListener("keydown", handleKeyDown)
    return () => {
      window.removeEventListener("wheel", markMovement)
      window.removeEventListener("pointerdown", markMovement)
      window.removeEventListener("pointermove", markMovement)
      window.removeEventListener("keydown", handleKeyDown)
    }
  }, [shouldLoadProgressively])

  useEffect(() => {
    const cachedChunkCount = snapshotLoadProgress.get(loadKey) ?? firstChunkCount
    const startChunkCount = shouldLoadProgressively
      ? Math.max(firstChunkCount, Math.min(cachedChunkCount, folderChunks.length))
      : folderChunks.length

    setLoadedChunkCount(startChunkCount)

    let cancelled = false
    let timeoutId: ReturnType<typeof setTimeout> | null = null
    let nextChunkCount = startChunkCount
    lastChunkLoadedAtRef.current = performance.now()

    function scheduleNextChunk(delay = CHUNK_LOAD_DELAY_MS) {
      timeoutId = setTimeout(loadNextChunk, delay)
    }

    function loadNextChunk() {
      if (cancelled) return
      const now = performance.now()
      const idleFor = now - lastMovementAtRef.current
      const isMoving = idleFor < MOVEMENT_IDLE_MS
      if (isMoving && now - lastChunkLoadedAtRef.current < MOVING_CHUNK_DELAY_MS) {
        scheduleNextChunk(MOVING_CHUNK_DELAY_MS - (now - lastChunkLoadedAtRef.current))
        return
      }
      nextChunkCount = Math.min(nextChunkCount + 1, folderChunks.length)
      lastChunkLoadedAtRef.current = now
      snapshotLoadProgress.set(loadKey, nextChunkCount)
      setLoadedChunkCount(nextChunkCount)
      if (nextChunkCount < folderChunks.length) scheduleNextChunk()
    }

    snapshotLoadProgress.set(loadKey, startChunkCount)
    if (shouldLoadProgressively && startChunkCount < folderChunks.length) scheduleNextChunk()

    return () => {
      cancelled = true
      if (timeoutId) clearTimeout(timeoutId)
    }
  }, [firstChunkCount, folderChunks.length, loadKey, shouldLoadProgressively, snapshot.files])

  useEffect(() => {
    if (!onLoadProgress) return
    if (!shouldLoadProgressively) {
      onLoadProgress(null)
      return
    }
    onLoadProgress({
      loadedChunks: loadedChunkCount,
      totalChunks: folderChunks.length,
      loadedFiles: loadedFileCount,
      totalFiles: count,
      loadedDistricts,
      loadedGroundDistricts,
      complete: loadedChunkCount >= folderChunks.length,
    })
  }, [count, folderChunks.length, loadedChunkCount, loadedDistricts, loadedFileCount, loadedGroundDistricts, onLoadProgress, shouldLoadProgressively])

  const getBuildingBaseColor = useCallback(
    (file: CitySnapshot["files"][number]) => getFileColor(snapshot, file),
    [snapshot]
  )

  // Spires crown the top core code hubs (beveled & cylindrical skyscrapers only)
  const spires = useMemo(() => {
    const isDataBlob = (path: string) => /\.(json|lock|txt|csv|log|snap)$/i.test(path)
    return snapshot.files
      .map((f, i) => {
        const h = getBuildingHeight(f)
        const arch = pickBuildingArchetype(f, h)
        const hubBoost = (f.inDegree ?? 0) * 0.12 + (f.functions?.length ?? 0) * 0.08
        const penalty = isDataBlob(f.path) ? 0.35 : 1
        return { i, h, arch, score: (h + hubBoost) * penalty }
      })
      .filter((b) => b.h >= 6.8 && (b.arch === 0 || b.arch === 1))
      .sort((a, b) => b.score - a.score)
      .slice(0, SPIRE_COUNT)
      .map((b) => b.i)
  }, [snapshot.files])

  const enableDecorations = count < 1500
  const decorationData = useMemo(() => {
    if (!enableDecorations) return { platforms: [], antennas: [] }
    const platforms: number[] = []
    const antennas: number[] = []
    const spireSet = new Set(spires)
    for (let i = 0; i < count; i++) {
      const file = snapshot.files[i]
      const h = getBuildingHeight(file)
      const arch = pickBuildingArchetype(file, h)
      if (file.lines > 160 || (file.inDegree ?? 0) >= 10) platforms.push(i)
      if ((file.complexity > 22 || (file.inDegree ?? 0) >= 25) && !spireSet.has(i) && (arch === 0 || arch === 1)) {
        antennas.push(i)
      }
    }
    return { platforms, antennas }
  }, [snapshot.files, count, enableDecorations, spires])

  const visibleMask = useMemo(() => {
    if (hiddenPaths.size === 0) return null
    return snapshot.files.map((f) => !isPathHidden(f.path, hiddenPaths))
  }, [hiddenPaths, snapshot.files])

  /** The files that stay bright: around the selected file, or picked in the Git sidebar. */
  const relatedFiles = useMemo(() => {
    if (!selectedFile) return highlightedFiles.size > 0 ? highlightedFiles : null
    const idx = fileIndexByPath.get(selectedFile)
    const file = idx !== undefined ? snapshot.files[idx] : undefined
    if (!file) return null
    const related = new Set<string>([selectedFile])
    file.imports.forEach((imp) => related.add(imp))
    file.importedBy.forEach((dep) => related.add(dep))
    return related
  }, [selectedFile, highlightedFiles, fileIndexByPath, snapshot.files])

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.defaultPrevented || isTypingTarget(e) || useCityStore.getState().viewDimension !== "3d") return
      const target = e.target as HTMLElement | null
      if (e.key === "Escape" && selectedFile) {
        if (target?.closest('[role="dialog"], [role="menu"], [role="listbox"]')) return
        selectFile(null, null)
        return
      }
      const onCity = !target || target === document.body || target.tagName === "CANVAS"
      if (e.key === "Tab" && selectedFile && onCity) {
        e.preventDefault()
        const currentFile = snapshot.files.find((f) => f.path === selectedFile)
        if (!currentFile) return
        const districtFiles = snapshot.files
          .map((f, i) => ({ file: f, index: i }))
          .filter(({ file, index }) => {
            if (file.district !== currentFile.district) return false
            if (visibleMask && !visibleMask[index]) return false
            return true
          })
        if (districtFiles.length <= 1) return
        const currentIdx = districtFiles.findIndex((d) => d.file.path === selectedFile)
        const direction = e.shiftKey ? -1 : 1
        const next = districtFiles[(currentIdx + direction + districtFiles.length) % districtFiles.length]
        selectFile(next.file.path, next.index)
      }
    }
    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [selectedFile, selectFile, snapshot.files, visibleMask])

  const matrixVersion = useRef(0)
  const writtenMatrixCountRef = useRef(0)
  const lastMatrixLayoutKeyRef = useRef<{
    files: CitySnapshot["files"]
    visibleMask: boolean[] | null
    fullBuckets: number[][]
  } | null>(null)

  // Place instances across all 5 sculpted archetype meshes (incremental on chunk growth)
  useLayoutEffect(() => {
    const dummy = new THREE.Object3D()
    const prevKey = lastMatrixLayoutKeyRef.current
    const layoutChanged =
      !prevKey ||
      prevKey.files !== snapshot.files ||
      prevKey.visibleMask !== visibleMask ||
      prevKey.fullBuckets !== fullBuckets ||
      loadedFileCount < writtenMatrixCountRef.current

    const written = writtenMatrixCountRef.current
    const startOffset = layoutChanged ? 0 : written
    if (layoutChanged) {
      lastMatrixLayoutKeyRef.current = { files: snapshot.files, visibleMask, fullBuckets }
    }
    const filesChanged = prevKey?.files !== snapshot.files
    if (filesChanged) cameFrom.current = new Map(prevKey?.files.map((file) => [file.path, file]))
    const delays = startDelays(snapshot.files, filesChanged && loadedFileCount === count, Boolean(prevKey))

    const updated = dirtyMeshRef.current
    updated.fill(false)

    meshBounds.forEach((bounds, m) => {
      const mesh = meshRefs.current[m]
      if (!mesh) return
      mesh.count = loadedCounts[m]
      mesh.boundingSphere = bounds
    })

    for (let k = startOffset; k < loadedFileCount; k++) {
      const i = orderedFileIndices[k]
      const loc = fullSlotMap.get(i)
      if (!loc) continue
      const mesh = meshRefs.current[loc.mesh]
      if (!mesh) continue
      const file = snapshot.files[i]
      const dim = getDimensions(file)

      if (visibleMask && !visibleMask[i]) {
        dummy.position.set(0, -1000, 0)
        dummy.rotation.set(0, 0, 0)
        dummy.scale.set(0, 0, 0)
      } else {
        dummy.position.set(file.position.x, dim.height / 2, file.position.z)
        dummy.rotation.set(0, getBuildingRotationY(file, loc.arch), 0)
        dummy.scale.set(dim.width, dim.height, dim.depth)
      }
      dummy.updateMatrix()
      mesh.setMatrixAt(loc.slot, dummy.matrix)
      if (filesChanged || k >= written) {
        const moves = geometries[loc.mesh].getAttribute("aMove") as THREE.InstancedBufferAttribute
        motion.place(moves, loc.slot, file, cameFrom.current.get(file.path), delays(i, k - startOffset))
      }
      updated[loc.mesh] = true
    }

    meshRefs.current.forEach((mesh, m) => {
      if (mesh && (updated[m] || layoutChanged)) mesh.instanceMatrix.needsUpdate = true
    })
    if (motion.moving && settledRef.current !== false) {
      settledRef.current = false
      onSettled(false)
    }

    writtenMatrixCountRef.current = loadedFileCount
    matrixVersion.current++

    const isHidden = (i: number) => (loadedIndices && !loadedIndices.has(i)) || (visibleMask && !visibleMask[i])
    const hide = () => {
      dummy.position.set(0, -1000, 0)
      dummy.rotation.set(0, 0, 0)
      dummy.scale.set(0, 0, 0)
      dummy.updateMatrix()
    }

    // Subtle stone plinths anchoring tall/hub buildings
    if (platformRef.current && (layoutChanged || decorationData.platforms.length > 0)) {
      for (let pi = 0; pi < decorationData.platforms.length; pi++) {
        const i = decorationData.platforms[pi]
        const file = snapshot.files[i]
        const dim = getDimensions(file)
        if (isHidden(i)) {
          hide()
        } else {
          dummy.position.set(file.position.x, PODIUM_HEIGHT / 2, file.position.z)
          dummy.rotation.set(0, 0, 0)
          dummy.scale.set(dim.width + 0.36, PODIUM_HEIGHT, dim.depth + 0.36)
          dummy.updateMatrix()
        }
        platformRef.current.setMatrixAt(pi, dummy.matrix)
      }
      platformRef.current.instanceMatrix.needsUpdate = true
    }

    // Spires on top architectural hubs
    if (spireRef.current && needleRef.current && (layoutChanged || spires.length > 0)) {
      for (let si = 0; si < spires.length; si++) {
        const i = spires[si]
        const file = snapshot.files[i]
        if (isHidden(i)) {
          hide()
          spireRef.current.setMatrixAt(si, dummy.matrix)
          needleRef.current.setMatrixAt(si, dummy.matrix)
          continue
        }
        const dim = getDimensions(file)
        const arch = fullArchMap.get(i) ?? 0
        const roof = getArchetypeRoofWidth(dim, arch)
        const spireH = clamp(dim.height * 0.18, 1.8, 5.5)
        const needleH = spireH * 0.5
        dummy.position.set(file.position.x, dim.height + spireH / 2 - 0.04, file.position.z)
        dummy.rotation.set(0, Math.PI / 4, 0)
        dummy.scale.set(roof * 0.48, spireH, roof * 0.48)
        dummy.updateMatrix()
        spireRef.current.setMatrixAt(si, dummy.matrix)

        dummy.position.set(file.position.x, dim.height + spireH + needleH / 2 - 0.12, file.position.z)
        dummy.rotation.set(0, 0, 0)
        dummy.scale.set(1, needleH, 1)
        dummy.updateMatrix()
        needleRef.current.setMatrixAt(si, dummy.matrix)
      }
      spireRef.current.instanceMatrix.needsUpdate = true
      needleRef.current.instanceMatrix.needsUpdate = true
    }

    // Antennas on high-complexity hubs
    if (antennaCylRef.current && antennaTipRef.current && (layoutChanged || decorationData.antennas.length > 0)) {
      for (let ai = 0; ai < decorationData.antennas.length; ai++) {
        const i = decorationData.antennas[ai]
        const file = snapshot.files[i]
        if (isHidden(i)) {
          hide()
          antennaCylRef.current.setMatrixAt(ai, dummy.matrix)
          antennaTipRef.current.setMatrixAt(ai, dummy.matrix)
          continue
        }
        const dim = getDimensions(file)
        const arch = fullArchMap.get(i) ?? 0
        const roof = getArchetypeRoofWidth(dim, arch)
        const mastH = clamp(dim.height * 0.13, 0.9, 2.4)
        const x = file.position.x + roof * 0.2
        const z = file.position.z - roof * 0.2
        dummy.position.set(x, dim.height + mastH / 2, z)
        dummy.rotation.set(0, 0, 0)
        dummy.scale.set(1, mastH, 1)
        dummy.updateMatrix()
        antennaCylRef.current.setMatrixAt(ai, dummy.matrix)

        dummy.position.set(x, dim.height + mastH, z)
        dummy.scale.set(1, 1, 1)
        dummy.updateMatrix()
        antennaTipRef.current.setMatrixAt(ai, dummy.matrix)
      }
      antennaCylRef.current.instanceMatrix.needsUpdate = true
      antennaTipRef.current.instanceMatrix.needsUpdate = true
    }

    gl.shadowMap.needsUpdate = true
    invalidate()
  }, [spires, snapshot.files, getDimensions, visibleMask, decorationData, loadedIndices, orderedFileIndices, loadedFileCount, loadedCounts, meshBounds, fullBuckets, fullSlotMap, fullArchMap, geometries, count, motion, onSettled, gl, invalidate])

  const writtenColorCountRef = useRef(0)
  const lastColorKeyRef = useRef<{
    files: CitySnapshot["files"]
    visualizationMode: string
    relatedFiles: Set<string> | null
    selectedFile: string | null
    isLightTheme: boolean
    getBuildingBaseColor: (f: CitySnapshot["files"][number]) => string
    geometries: THREE.BufferGeometry[]
  } | null>(null)

  // Colours and window lights across all 5 archetype meshes (incremental on chunk growth)
  useLayoutEffect(() => {
    const _color = new THREE.Color()
    const isDimmed = (path: string) => !!(relatedFiles && !relatedFiles.has(path))
    const dimTo = isLightTheme ? DIMMED.light : DIMMED.dark
    const prevKey = lastColorKeyRef.current
    const colorParamsChanged =
      !prevKey ||
      prevKey.files !== snapshot.files ||
      prevKey.visualizationMode !== visualizationMode ||
      prevKey.relatedFiles !== relatedFiles ||
      prevKey.selectedFile !== selectedFile ||
      prevKey.isLightTheme !== isLightTheme ||
      prevKey.getBuildingBaseColor !== getBuildingBaseColor ||
      prevKey.geometries !== geometries ||
      loadedFileCount < writtenColorCountRef.current

    const startOffset = colorParamsChanged ? 0 : writtenColorCountRef.current
    if (colorParamsChanged) {
      lastColorKeyRef.current = {
        files: snapshot.files,
        visualizationMode,
        relatedFiles,
        selectedFile,
        isLightTheme,
        getBuildingBaseColor,
        geometries,
      }
    }

    const updated = dirtyMeshRef.current
    updated.fill(false)

    for (let k = startOffset; k < loadedFileCount; k++) {
      const i = orderedFileIndices[k]
      const loc = fullSlotMap.get(i)
      if (!loc) continue
      const mesh = meshRefs.current[loc.mesh]
      const geom = geometries[loc.mesh]
      if (!mesh || !geom) continue
      const litAttr = geom.getAttribute("aLit") as THREE.InstancedBufferAttribute
      const file = snapshot.files[i]
      const dimmed = isDimmed(file.path)
      getBuildingColor(file, visualizationMode, getBuildingBaseColor(file), dimmed ? dimTo : undefined, _color)
      mesh.setColorAt(loc.slot, _color)
      litAttr.setX(loc.slot, dimmed ? DIMMED_LIGHT : file.path === selectedFile ? SELECTED_LIGHT : 1)
      updated[loc.mesh] = true
    }

    for (let m = 0; m < geometries.length; m++) {
      if (!updated[m]) continue
      const mesh = meshRefs.current[m]
      const geom = geometries[m]
      if (geom) {
        const litAttr = geom.getAttribute("aLit") as THREE.InstancedBufferAttribute
        litAttr.needsUpdate = true
      }
      if (mesh?.instanceColor) mesh.instanceColor.needsUpdate = true
    }

    writtenColorCountRef.current = loadedFileCount

    if (platformRef.current && (colorParamsChanged || decorationData.platforms.length > 0)) {
      const stone = new THREE.Color(isLightTheme ? "#cfd6e2" : "#1f2533")
      for (let pi = 0; pi < decorationData.platforms.length; pi++) {
        const file = snapshot.files[decorationData.platforms[pi]]
        getBuildingColor(file, visualizationMode, getBuildingBaseColor(file), isDimmed(file.path) ? dimTo : undefined, _color)
        _color.lerp(stone, isLightTheme ? 0.78 : 0.74)
        platformRef.current.setColorAt(pi, _color)
      }
      if (platformRef.current.instanceColor) platformRef.current.instanceColor.needsUpdate = true
    }

    if (spireRef.current && (colorParamsChanged || spires.length > 0)) {
      const metal = new THREE.Color(isLightTheme ? "#dce3ee" : "#94a3b8")
      for (let si = 0; si < spires.length; si++) {
        const file = snapshot.files[spires[si]]
        getBuildingColor(file, visualizationMode, getBuildingBaseColor(file), isDimmed(file.path) ? dimTo : undefined, _color)
        _color.lerp(metal, 0.45)
        spireRef.current.setColorAt(si, _color)
      }
      if (spireRef.current.instanceColor) spireRef.current.instanceColor.needsUpdate = true
    }

    invalidate()
  }, [spires, snapshot.files, getBuildingBaseColor, visualizationMode, decorationData, relatedFiles, orderedFileIndices, loadedFileCount, fullSlotMap, geometries, selectedFile, isLightTheme, invalidate])

  const prevSelectedIndex = useRef<number | null>(null)
  const prevHoveredIndex = useRef<number | null>(null)
  const appliedMatrixVersion = useRef(0)

  const setBuildingScale = useCallback(
    (fileIdx: number, scale: number, dummy: THREE.Object3D, dirty: boolean[]) => {
      const file = snapshot.files[fileIdx]
      const loc = fullSlotMap.get(fileIdx)
      if (!file || !loc || (visibleMask && !visibleMask[fileIdx])) return
      const mesh = meshRefs.current[loc.mesh]
      if (!mesh) return
      const dim = getDimensions(file)
      dummy.position.set(file.position.x, (dim.height * scale) / 2, file.position.z)
      dummy.rotation.set(0, getBuildingRotationY(file, loc.arch), 0)
      dummy.scale.set(dim.width * scale, dim.height * scale, dim.depth * scale)
      dummy.updateMatrix()
      mesh.setMatrixAt(loc.slot, dummy.matrix)
      dirty[loc.mesh] = true
    },
    [snapshot.files, fullSlotMap, visibleMask, getDimensions]
  )

  useFrame(({ camera, clock }, delta) => {
    const t = clock.elapsedTime
    const dummy = _dummy.current

    if (beaconMatRef.current && decorationData.antennas.length > 0) {
      const flash = Math.pow(Math.max(0, Math.sin(t * 3.9)), 6)
      beaconMatRef.current.color.setRGB(0.45 + 0.55 * flash, 0.08 + 0.2 * flash, 0.06 + 0.14 * flash)
    }

    if (farGeometries) {
      meshBounds.forEach(({ center, radius }, m) => {
        const mesh = meshRefs.current[m]
        if (mesh) mesh.geometry = camera.position.distanceTo(center) - radius > DETAIL_DISTANCE ? farGeometries[m] : geometries[m]
      })
    }

    const moving = motion.moving
    if (moving) motion.advance(delta)
    if (moving || !settledRef.current) {
      // On their way, buildings are outside the bounds of their neighbourhood
      for (const mesh of meshRefs.current) if (mesh) mesh.frustumCulled = !motion.moving
      if (roofDecorRef.current) roofDecorRef.current.visible = !motion.moving
      if (count < SHADOWS_FOLLOW_BELOW || !motion.moving) gl.shadowMap.needsUpdate = true
      settledRef.current = !motion.moving
      if (settledRef.current) onSettled(true)
      invalidate()
    }

    const hoveredIndex = useCityStore.getState().hoveredIndex
    const dirty = dirtyMeshRef.current
    dirty.fill(false)

    const prevSel = prevSelectedIndex.current
    const prevHov = prevHoveredIndex.current
    if (prevSel !== null && prevSel !== selectedIndex && prevSel !== hoveredIndex) {
      setBuildingScale(prevSel, 1, dummy, dirty)
    }
    if (prevHov !== null && prevHov !== hoveredIndex && prevHov !== selectedIndex && prevHov !== prevSel) {
      setBuildingScale(prevHov, 1, dummy, dirty)
    }

    const selectionOrLayoutChanged =
      prevSel !== selectedIndex || appliedMatrixVersion.current !== matrixVersion.current
    const changed = selectionOrLayoutChanged || prevHov !== hoveredIndex
    prevSelectedIndex.current = selectedIndex
    prevHoveredIndex.current = hoveredIndex
    appliedMatrixVersion.current = matrixVersion.current

    if (changed && (selectedIndex !== null || hoveredIndex !== null)) {
      if (selectedIndex !== null && loadedIndices.has(selectedIndex)) {
        setBuildingScale(selectedIndex, SELECTED_SCALE, dummy, dirty)
      }
      if (hoveredIndex !== null && hoveredIndex !== selectedIndex && loadedIndices.has(hoveredIndex)) {
        setBuildingScale(hoveredIndex, HOVERED_SCALE, dummy, dirty)
      }
    }

    let anyDirty = false
    for (let m = 0; m < dirty.length; m++) {
      if (!dirty[m]) continue
      const mesh = meshRefs.current[m]
      if (mesh) {
        mesh.instanceMatrix.needsUpdate = true
        anyDirty = true
      }
    }
    if (anyDirty) {
      if (selectionOrLayoutChanged) {
        gl.shadowMap.needsUpdate = true
      }
      invalidate()
    }
  })

  const resolveFileIndex = useCallback(
    (mesh: number, instanceId: number | undefined): number | undefined => {
      if (instanceId === undefined) return undefined
      const bucket = fullBuckets[mesh]
      if (!bucket || instanceId < 0 || instanceId >= loadedCounts[mesh]) return undefined
      return bucket[instanceId]
    },
    [fullBuckets, loadedCounts]
  )

  const meshHandlers = useMemo(() => {
    return fullBuckets.map((_, mesh) => {
      return {
        onPointerDown: (e: ThreeEvent<PointerEvent>) => {
          e.stopPropagation()
          pointerDownPos.current = {
            x: e.nativeEvent.clientX,
            y: e.nativeEvent.clientY,
            fileIndex: resolveFileIndex(mesh, e.instanceId),
          }
        },
        onPointerUp: (e: ThreeEvent<PointerEvent>) => {
          e.stopPropagation()
          if (!pointerDownPos.current) return
          const dx = e.nativeEvent.clientX - pointerDownPos.current.x
          const dy = e.nativeEvent.clientY - pointerDownPos.current.y
          const dist = Math.sqrt(dx * dx + dy * dy)
          const fileIndex = pointerDownPos.current.fileIndex
          pointerDownPos.current = null
          if (dist < CLICK_THRESHOLD_PX && fileIndex !== undefined) {
            if (visibleMask && !visibleMask[fileIndex]) return
            const file = snapshot.files[fileIndex]
            if (fileIndex === selectedIndex && e.nativeEvent.detail < 2) {
              selectFile(null, null)
            } else {
              selectFile(file.path, fileIndex)
            }
          }
        },
        onDoubleClick: (e: ThreeEvent<MouseEvent>) => {
          e.stopPropagation()
          const fileIndex = resolveFileIndex(mesh, e.instanceId)
          if (fileIndex !== undefined) {
            if (visibleMask && !visibleMask[fileIndex]) return
            const file = snapshot.files[fileIndex]
            selectFile(file.path, fileIndex)
            openCodeViewer(file.path)
          }
        },
        onPointerMove: (e: ThreeEvent<PointerEvent>) => {
          e.stopPropagation()
          const fileIndex = resolveFileIndex(mesh, e.instanceId)
          if (fileIndex !== undefined) {
            if (visibleMask && !visibleMask[fileIndex]) return
            if (lastHoveredIdxRef.current !== fileIndex) {
              lastHoveredIdxRef.current = fileIndex
              const file = snapshot.files[fileIndex]
              hoverFile(file.path, fileIndex)
              document.body.style.cursor = "pointer"
            }
          }
        },
        onPointerOut: (e: ThreeEvent<PointerEvent>) => {
          e.stopPropagation()
          if (lastHoveredIdxRef.current !== null) {
            lastHoveredIdxRef.current = null
            hoverFile(null, null)
            document.body.style.cursor = "auto"
          }
        },
      }
    })
  }, [fullBuckets, resolveFileIndex, visibleMask, snapshot.files, selectedIndex, selectFile, openCodeViewer, hoverFile])

  return (
    <group position={[0, ISLAND_PLAZA_Y, 0]}>
      {geometries.map((geometry, m) =>
        fullCounts[m] === 0 ? null : (
          <instancedMesh
            key={m}
            ref={(el) => {
              meshRefs.current[m] = el
            }}
            args={[geometry, buildingMaterial, fullCounts[m]]}
            customDepthMaterial={depthMaterial}
            castShadow
            receiveShadow
            {...meshHandlers[m]}
          />
        )
      )}

      {decorationData.platforms.length > 0 && (
        <instancedMesh
          ref={platformRef}
          args={[undefined, undefined, decorationData.platforms.length]}
          receiveShadow
          frustumCulled={false}
        >
          <boxGeometry args={[1, 1, 1]} />
          <meshLambertMaterial />
        </instancedMesh>
      )}

      <group ref={roofDecorRef}>
        {spires.length > 0 && (
          <>
            <instancedMesh ref={spireRef} args={[undefined, undefined, spires.length]} castShadow receiveShadow frustumCulled={false}>
              <coneGeometry args={[1, 1, 8, 1]} />
              <meshLambertMaterial flatShading />
            </instancedMesh>
            <instancedMesh ref={needleRef} args={[undefined, undefined, spires.length]} castShadow frustumCulled={false}>
              <cylinderGeometry args={[0.012, 0.045, 1, 6]} />
              <meshLambertMaterial color="#d2d9e4" />
            </instancedMesh>
          </>
        )}

        {decorationData.antennas.length > 0 && (
          <>
            <instancedMesh
              ref={antennaCylRef}
              args={[undefined, undefined, decorationData.antennas.length]}
              castShadow
              frustumCulled={false}
            >
              <cylinderGeometry args={[0.015, 0.04, 1, 6]} />
              <meshLambertMaterial color="#9ba3ad" />
            </instancedMesh>
            <instancedMesh
              ref={antennaTipRef}
              args={[undefined, undefined, decorationData.antennas.length]}
              frustumCulled={false}
            >
              <sphereGeometry args={[0.055, 10, 8]} />
              <meshBasicMaterial ref={beaconMatRef} color="#ff3b30" toneMapped={false} />
            </instancedMesh>
          </>
        )}
      </group>
    </group>
  )
}

export function InstancedBuildings(props: InstancedBuildingsProps) {
  const terrainStyle = useSettings((s) => s.terrainStyle)
  if (terrainStyle === "plain") {
    return <ClassicInstancedBuildings {...props} />
  }
  return <IslandInstancedBuildings {...props} />
}
