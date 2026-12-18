"use client"

import { useRef, useMemo, useEffect, useCallback, useLayoutEffect, useState } from "react"
import { useFrame, useThree, type ThreeEvent } from "@react-three/fiber"
import * as THREE from "three"
import type { CitySnapshot } from "@/lib/types/city"
import { useCityStore, isPathHidden } from "./use-city-store"
import { getExtension } from "./extension-filter"
import { getBuildingColor, clamp, easeOutQuint } from "@/lib/visualization/color-utils"
import { getBuildingHeight, getBuildingWidth } from "@/lib/visualization/building-dimensions"
import { useSceneLook, UNKNOWN_COLOR } from "@/lib/theme"
import { buildIslandFolderColorMap, getInternalFolderKey } from "@/lib/district-colors"
import { useResolvedTheme, useSettings } from "@/lib/settings"
import { ISLAND_PLAZA_Y } from "./district-ground"
import { isTypingTarget } from "@/lib/keyboard"
import { createBuildingMaterial } from "./building-material"
import { ClassicInstancedBuildings } from "./classic-instanced-buildings"
import {
  ARCHETYPE_COUNT,
  createArchetypeGeometries,
  getArchetypeRoofWidth,
  pickBuildingArchetype,
  type BuildingArchetype,
} from "@/lib/visualization/building-archetypes"

export interface InstancedBuildingsProps {
  snapshot: CitySnapshot
  onLoadProgress?: (progress: BuildingLoadProgress | null) => void
  /** Thumbnail mode: everything at once, no grow-in, no pointer/keyboard handling, ignores the project's selection and filters. */
  staticPreview?: boolean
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
const LARGE_CITY_THRESHOLD = 15000
const LARGE_CITY_CHUNK_SIZE = 650
const SMALL_CITY_CHUNK_SIZE = 800
const CHUNK_LOAD_DELAY_MS = 45
const MOVEMENT_IDLE_MS = 220
const MOVING_CHUNK_DELAY_MS = 650
const snapshotLoadProgress = new Map<string, number>()
const NO_PATHS = new Set<string>()
const SPIRE_COUNT = 10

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

  const maxChunkSize = files.length > LARGE_CITY_THRESHOLD ? LARGE_CITY_CHUNK_SIZE : SMALL_CITY_CHUNK_SIZE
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

function getSnapshotLoadKey(snapshot: CitySnapshot): string {
  const firstPath = snapshot.files[0]?.path ?? ""
  const lastPath = snapshot.files.at(-1)?.path ?? ""
  return `${snapshot.files.length}:${snapshot.stats.totalLines}:${firstPath}:${lastPath}`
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

function IslandInstancedBuildings({ snapshot, onLoadProgress, staticPreview = false }: InstancedBuildingsProps) {
  const { gl, invalidate } = useThree()
  const meshRefs = useRef<(THREE.InstancedMesh | null)[]>(Array(ARCHETYPE_COUNT).fill(null))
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
  const dirtyArchRef = useRef<boolean[]>(Array(ARCHETYPE_COUNT).fill(false))

  const count = snapshot.files.length
  const shouldLoadProgressively = !staticPreview && count > PROGRESSIVE_THRESHOLD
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

  // Precompute deterministic archetype buckets & monotonic slots across all ordered files once per layout
  const { fullBuckets, fullSlotMap, fullArchMap, fullArchCounts } = useMemo(() => {
    const buckets: number[][] = Array.from({ length: ARCHETYPE_COUNT }, () => [])
    const slotMap = new Map<number, { arch: BuildingArchetype; slot: number }>()
    const archMap = new Map<number, BuildingArchetype>()

    for (const fileIndex of orderedFileIndices) {
      const file = snapshot.files[fileIndex]
      const height = getBuildingHeight(file)
      const arch = pickBuildingArchetype(file, height)
      const slot = buckets[arch].length
      buckets[arch].push(fileIndex)
      slotMap.set(fileIndex, { arch, slot })
      archMap.set(fileIndex, arch)
    }

    return {
      fullBuckets: buckets,
      fullSlotMap: slotMap,
      fullArchMap: archMap,
      fullArchCounts: buckets.map((b) => b.length),
    }
  }, [orderedFileIndices, snapshot.files])

  const loadedArchCounts = useMemo(() => {
    if (!shouldLoadProgressively || loadedFileCount === orderedFileIndices.length) return fullArchCounts
    const counts = Array(ARCHETYPE_COUNT).fill(0)
    for (let k = 0; k < loadedFileCount; k++) {
      const arch = fullArchMap.get(orderedFileIndices[k])
      if (arch !== undefined) counts[arch]++
    }
    return counts
  }, [fullArchCounts, fullArchMap, loadedFileCount, orderedFileIndices, shouldLoadProgressively])

  // Shared architectural PBR facade material + 5 sculpted archetype geometries sized to each bucket
  const buildingMaterial = useMemo(() => createBuildingMaterial(), [])
  const look = useSceneLook()
  const isLightTheme = useResolvedTheme() === "light"
  useEffect(() => {
    const glow = buildingMaterial.userData.windowGlow as { value: number } | undefined
    if (glow) glow.value = look.windowGlow
    const dayMode = buildingMaterial.userData.dayMode as { value: number } | undefined
    if (dayMode) dayMode.value = isLightTheme ? 1.0 : 0.0
    invalidate()
  }, [buildingMaterial, look.windowGlow, isLightTheme, invalidate])

  const archetypeGeometries = useMemo(() => createArchetypeGeometries(fullArchCounts), [fullArchCounts])
  useEffect(() => () => buildingMaterial.dispose(), [buildingMaterial])
  useEffect(() => () => archetypeGeometries.forEach((g) => g.dispose()), [archetypeGeometries])

  const _dummy = useRef(new THREE.Object3D())
  const growStartTime = useRef<number | null>(null)
  const growComplete = useRef(false)
  const GROW_DURATION = Math.min(2.6, 1.0 + count * 0.0025)
  const GROW_STAGGER = Math.min(0.9, 0.25 + count * 0.0018)
  const enableGrowAnimation = !staticPreview && count <= PROGRESSIVE_THRESHOLD

  const selectedFile = useCityStore((s) => (staticPreview ? null : s.selectedFile))
  const selectedIndex = useCityStore((s) => (staticPreview ? null : s.selectedIndex))
  const visualizationMode = useCityStore((s) => s.visualizationMode)
  const searchQuery = useCityStore((s) => (staticPreview ? "" : s.searchQuery))
  const hiddenExtensions = useCityStore((s) => (staticPreview ? NO_PATHS : s.hiddenExtensions))
  const hiddenPaths = useCityStore((s) => (staticPreview ? NO_PATHS : s.hiddenPaths))
  const selectFile = useCityStore((s) => s.selectFile)
  const openCodeViewer = useCityStore((s) => s.openCodeViewer)
  const hoverFile = useCityStore((s) => s.hoverFile)

  // Trigger on-demand render when hoveredIndex changes without re-rendering this component
  useEffect(() => {
    if (staticPreview) return
    let prevHovered = useCityStore.getState().hoveredIndex
    return useCityStore.subscribe((state) => {
      if (state.hoveredIndex !== prevHovered) {
        prevHovered = state.hoveredIndex
        invalidate()
      }
    })
  }, [staticPreview, invalidate])

  const districtColorMap = useMemo(() => {
    const map = new Map<string, string>()
    for (const d of snapshot.districts) map.set(d.name, d.color)
    return map
  }, [snapshot.districts])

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
    growStartTime.current = null
    growComplete.current = !enableGrowAnimation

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
  }, [enableGrowAnimation, firstChunkCount, folderChunks.length, loadKey, shouldLoadProgressively, snapshot.files])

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

  const islandFolderColorMap = useMemo(() => buildIslandFolderColorMap(snapshot), [snapshot])

  const subDistrictColorMap = useMemo(() => {
    const map = new Map<string, string>()
    function walk(subs: import("@/lib/types/city").SubDistrictData[], districtName: string) {
      for (const sub of subs) {
        map.set(`${districtName}::${sub.name}`, sub.color)
        if (sub.subDistricts) walk(sub.subDistricts, districtName)
      }
    }
    for (const d of snapshot.districts) {
      if (d.subDistricts) walk(d.subDistricts, d.name)
    }
    return map
  }, [snapshot.districts])

  const getBuildingBaseColor = useCallback(
    (file: CitySnapshot["files"][number]) => {
      const folderKey = getInternalFolderKey(file)
      const sf = file.subFolder ?? "_root"
      return (
        islandFolderColorMap.get(`${file.district}::${folderKey}`) ??
        subDistrictColorMap.get(`${file.district}::${sf}`) ??
        districtColorMap.get(file.district) ??
        UNKNOWN_COLOR
      )
    },
    [islandFolderColorMap, districtColorMap, subDistrictColorMap]
  )

  const growDelays = useMemo(() => {
    if (!enableGrowAnimation) return []
    const districtIndexMap = new Map<string, number>()
    snapshot.districts.forEach((d, idx) => districtIndexMap.set(d.name, idx))
    const denom = Math.max(1, snapshot.districts.length - 1)
    return snapshot.files.map((file) => {
      const distIdx = districtIndexMap.get(file.district) ?? -1
      return (distIdx / denom) * GROW_STAGGER
    })
  }, [enableGrowAnimation, snapshot.files, snapshot.districts])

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
    const hasSearch = !!searchQuery
    const hasExtFilter = hiddenExtensions.size > 0
    const hasPathFilter = hiddenPaths.size > 0
    if (!hasSearch && !hasExtFilter && !hasPathFilter) return null

    const q = searchQuery.toLowerCase()
    return snapshot.files.map((f) => {
      if (hasPathFilter && isPathHidden(f.path, hiddenPaths)) return false
      if (hasExtFilter && hiddenExtensions.has(getExtension(f.path))) return false
      if (hasSearch) {
        if (f.path.toLowerCase().includes(q)) return true
        if (f.functions.some((fn) => fn.name.toLowerCase().includes(q))) return true
        if (f.types.some((t) => t.name.toLowerCase().includes(q))) return true
        return false
      }
      return true
    })
  }, [searchQuery, hiddenExtensions, hiddenPaths, snapshot.files])

  const relatedFiles = useMemo(() => {
    if (!selectedFile) return null
    const idx = fileIndexByPath.get(selectedFile)
    const file = idx !== undefined ? snapshot.files[idx] : undefined
    if (!file) return null
    const related = new Set<string>([selectedFile])
    file.imports.forEach((imp) => related.add(imp))
    file.importedBy.forEach((dep) => related.add(dep))
    return related
  }, [selectedFile, fileIndexByPath, snapshot.files])

  useEffect(() => {
    if (staticPreview) return
    function handleKeyDown(e: KeyboardEvent) {
      if (e.defaultPrevented || isTypingTarget(e)) return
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
  }, [selectedFile, selectFile, snapshot.files, visibleMask, staticPreview])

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

    const startOffset = layoutChanged ? 0 : writtenMatrixCountRef.current
    if (layoutChanged) {
      lastMatrixLayoutKeyRef.current = { files: snapshot.files, visibleMask, fullBuckets }
    }

    const updatedArchs = dirtyArchRef.current
    updatedArchs.fill(false)

    for (let arch = 0; arch < ARCHETYPE_COUNT; arch++) {
      const mesh = meshRefs.current[arch]
      if (mesh) mesh.count = loadedArchCounts[arch]
    }

    for (let k = startOffset; k < loadedFileCount; k++) {
      const i = orderedFileIndices[k]
      const loc = fullSlotMap.get(i)
      if (!loc) continue
      const mesh = meshRefs.current[loc.arch]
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
      updatedArchs[loc.arch] = true
    }

    const fullyLoaded = loadedFileCount >= orderedFileIndices.length
    for (let arch = 0; arch < ARCHETYPE_COUNT; arch++) {
      const mesh = meshRefs.current[arch]
      if (!mesh) continue
      if (updatedArchs[arch] || layoutChanged) {
        mesh.instanceMatrix.needsUpdate = true
        if ((fullyLoaded || !shouldLoadProgressively) && loadedArchCounts[arch] > 0) {
          mesh.computeBoundingSphere()
        }
      }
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
  }, [spires, snapshot.files, getDimensions, visibleMask, decorationData, loadedIndices, orderedFileIndices, loadedFileCount, loadedArchCounts, fullBuckets, fullSlotMap, fullArchMap, shouldLoadProgressively, gl, invalidate])

  const writtenColorCountRef = useRef(0)
  const lastColorKeyRef = useRef<{
    files: CitySnapshot["files"]
    visualizationMode: string
    relatedFiles: Set<string> | null
    selectedFile: string | null
    isLightTheme: boolean
    getBuildingBaseColor: (f: CitySnapshot["files"][number]) => string
    archetypeGeometries: THREE.BufferGeometry[]
  } | null>(null)

  // Colours and window lights across all 5 archetype meshes (incremental on chunk growth)
  useLayoutEffect(() => {
    const _color = new THREE.Color()
    const isDimmed = (path: string) => !!(relatedFiles && !relatedFiles.has(path))
    const prevKey = lastColorKeyRef.current
    const colorParamsChanged =
      !prevKey ||
      prevKey.files !== snapshot.files ||
      prevKey.visualizationMode !== visualizationMode ||
      prevKey.relatedFiles !== relatedFiles ||
      prevKey.selectedFile !== selectedFile ||
      prevKey.isLightTheme !== isLightTheme ||
      prevKey.getBuildingBaseColor !== getBuildingBaseColor ||
      prevKey.archetypeGeometries !== archetypeGeometries ||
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
        archetypeGeometries,
      }
    }

    const updatedArchs = dirtyArchRef.current
    updatedArchs.fill(false)

    for (let k = startOffset; k < loadedFileCount; k++) {
      const i = orderedFileIndices[k]
      const loc = fullSlotMap.get(i)
      if (!loc) continue
      const mesh = meshRefs.current[loc.arch]
      const geom = archetypeGeometries[loc.arch]
      if (!mesh || !geom) continue
      const litAttr = geom.getAttribute("aLit") as THREE.InstancedBufferAttribute
      const file = snapshot.files[i]
      const dimmed = isDimmed(file.path)
      getBuildingColor(file, visualizationMode, getBuildingBaseColor(file), dimmed, _color)
      mesh.setColorAt(loc.slot, _color)
      litAttr.setX(loc.slot, dimmed ? DIMMED_LIGHT : file.path === selectedFile ? SELECTED_LIGHT : 1)
      updatedArchs[loc.arch] = true
    }

    for (let arch = 0; arch < ARCHETYPE_COUNT; arch++) {
      if (!updatedArchs[arch]) continue
      const mesh = meshRefs.current[arch]
      const geom = archetypeGeometries[arch]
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
        getBuildingColor(file, visualizationMode, getBuildingBaseColor(file), isDimmed(file.path), _color)
        _color.lerp(stone, isLightTheme ? 0.78 : 0.74)
        platformRef.current.setColorAt(pi, _color)
      }
      if (platformRef.current.instanceColor) platformRef.current.instanceColor.needsUpdate = true
    }

    if (spireRef.current && (colorParamsChanged || spires.length > 0)) {
      const metal = new THREE.Color(isLightTheme ? "#dce3ee" : "#94a3b8")
      for (let si = 0; si < spires.length; si++) {
        const file = snapshot.files[spires[si]]
        getBuildingColor(file, visualizationMode, getBuildingBaseColor(file), isDimmed(file.path), _color)
        _color.lerp(metal, 0.45)
        spireRef.current.setColorAt(si, _color)
      }
      if (spireRef.current.instanceColor) spireRef.current.instanceColor.needsUpdate = true
    }

    invalidate()
  }, [spires, snapshot.files, getBuildingBaseColor, visualizationMode, decorationData, relatedFiles, orderedFileIndices, loadedFileCount, fullSlotMap, archetypeGeometries, selectedFile, isLightTheme, invalidate])

  const prevSelectedIndex = useRef<number | null>(null)
  const prevHoveredIndex = useRef<number | null>(null)
  const appliedMatrixVersion = useRef(0)

  const setBuildingScale = useCallback(
    (fileIdx: number, scale: number, dummy: THREE.Object3D, dirtyArch: boolean[]) => {
      const file = snapshot.files[fileIdx]
      const loc = fullSlotMap.get(fileIdx)
      if (!file || !loc || (visibleMask && !visibleMask[fileIdx])) return
      const mesh = meshRefs.current[loc.arch]
      if (!mesh) return
      const dim = getDimensions(file)
      dummy.position.set(file.position.x, (dim.height * scale) / 2, file.position.z)
      dummy.rotation.set(0, getBuildingRotationY(file, loc.arch), 0)
      dummy.scale.set(dim.width * scale, dim.height * scale, dim.depth * scale)
      dummy.updateMatrix()
      mesh.setMatrixAt(loc.slot, dummy.matrix)
      dirtyArch[loc.arch] = true
    },
    [snapshot.files, fullSlotMap, visibleMask, getDimensions]
  )

  useFrame(({ clock }) => {
    const t = clock.elapsedTime
    const dummy = _dummy.current

    if (beaconMatRef.current && decorationData.antennas.length > 0) {
      const flash = Math.pow(Math.max(0, Math.sin(t * 3.9)), 6)
      beaconMatRef.current.color.setRGB(0.45 + 0.55 * flash, 0.08 + 0.2 * flash, 0.06 + 0.14 * flash)
    }

    if (!enableGrowAnimation && !growComplete.current) growComplete.current = true
    if (roofDecorRef.current) roofDecorRef.current.visible = growComplete.current

    if (enableGrowAnimation && !growComplete.current) {
      if (growStartTime.current === null) growStartTime.current = t
      const elapsed = t - growStartTime.current
      let allDone = true

      for (let k = 0; k < loadedFileCount; k++) {
        const i = orderedFileIndices[k]
        if (visibleMask && !visibleMask[i]) continue
        const loc = fullSlotMap.get(i)
        if (!loc) continue
        const mesh = meshRefs.current[loc.arch]
        if (!mesh) continue
        const file = snapshot.files[i]
        const dim = getDimensions(file)
        const delay = growDelays[i]
        const progress = Math.min(1, easeOutQuint(Math.max(0, elapsed - delay) / GROW_DURATION))
        if (progress < 1) allDone = false

        const scaledHeight = dim.height * progress
        dummy.position.set(file.position.x, scaledHeight / 2, file.position.z)
        dummy.rotation.set(0, getBuildingRotationY(file, loc.arch), 0)
        dummy.scale.set(dim.width, Math.max(0.01, scaledHeight), dim.depth)
        dummy.updateMatrix()
        mesh.setMatrixAt(loc.slot, dummy.matrix)
      }

      for (let arch = 0; arch < ARCHETYPE_COUNT; arch++) {
        const mesh = meshRefs.current[arch]
        if (mesh && loadedArchCounts[arch] > 0) {
          mesh.instanceMatrix.needsUpdate = true
          if (allDone) mesh.computeBoundingSphere()
        }
      }
      if (allDone) growComplete.current = true
      gl.shadowMap.needsUpdate = true
      invalidate()
      return
    }

    const hoveredIndex = staticPreview ? null : useCityStore.getState().hoveredIndex
    const dirtyArch = dirtyArchRef.current
    dirtyArch.fill(false)

    const prevSel = prevSelectedIndex.current
    const prevHov = prevHoveredIndex.current
    if (prevSel !== null && prevSel !== selectedIndex && prevSel !== hoveredIndex) {
      setBuildingScale(prevSel, 1, dummy, dirtyArch)
    }
    if (prevHov !== null && prevHov !== hoveredIndex && prevHov !== selectedIndex && prevHov !== prevSel) {
      setBuildingScale(prevHov, 1, dummy, dirtyArch)
    }

    const selectionOrLayoutChanged =
      prevSel !== selectedIndex || appliedMatrixVersion.current !== matrixVersion.current
    const changed = selectionOrLayoutChanged || prevHov !== hoveredIndex
    prevSelectedIndex.current = selectedIndex
    prevHoveredIndex.current = hoveredIndex
    appliedMatrixVersion.current = matrixVersion.current

    if (changed && (selectedIndex !== null || hoveredIndex !== null)) {
      if (selectedIndex !== null && loadedIndices.has(selectedIndex)) {
        setBuildingScale(selectedIndex, 1.1, dummy, dirtyArch)
      }
      if (hoveredIndex !== null && hoveredIndex !== selectedIndex && loadedIndices.has(hoveredIndex)) {
        setBuildingScale(hoveredIndex, 1.05, dummy, dirtyArch)
      }
    }

    let anyDirty = false
    for (let arch = 0; arch < ARCHETYPE_COUNT; arch++) {
      if (!dirtyArch[arch]) continue
      const mesh = meshRefs.current[arch]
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
    (arch: number, instanceId: number | undefined): number | undefined => {
      if (instanceId === undefined) return undefined
      const bucket = fullBuckets[arch]
      if (!bucket || instanceId < 0 || instanceId >= loadedArchCounts[arch]) return undefined
      return bucket[instanceId]
    },
    [fullBuckets, loadedArchCounts]
  )

  const handlersByArch = useMemo(() => {
    return Array.from({ length: ARCHETYPE_COUNT }, (_, arch) => {
      if (staticPreview) return {}
      return {
        onPointerDown: (e: ThreeEvent<PointerEvent>) => {
          e.stopPropagation()
          pointerDownPos.current = {
            x: e.nativeEvent.clientX,
            y: e.nativeEvent.clientY,
            fileIndex: resolveFileIndex(arch, e.instanceId),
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
          const fileIndex = resolveFileIndex(arch, e.instanceId)
          if (fileIndex !== undefined) {
            if (visibleMask && !visibleMask[fileIndex]) return
            const file = snapshot.files[fileIndex]
            selectFile(file.path, fileIndex)
            openCodeViewer(file.path)
          }
        },
        onPointerMove: (e: ThreeEvent<PointerEvent>) => {
          e.stopPropagation()
          const fileIndex = resolveFileIndex(arch, e.instanceId)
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
  }, [staticPreview, resolveFileIndex, visibleMask, snapshot.files, selectedIndex, selectFile, openCodeViewer, hoverFile])

  return (
    <group position={[0, ISLAND_PLAZA_Y, 0]}>
      {archetypeGeometries.map((geometry, arch) => (
        <instancedMesh
          key={arch}
          ref={(el) => {
            meshRefs.current[arch] = el
          }}
          args={[geometry, buildingMaterial, Math.max(1, fullArchCounts[arch])]}
          castShadow
          receiveShadow
          frustumCulled={false}
          {...handlersByArch[arch]}
        />
      ))}

      {decorationData.platforms.length > 0 && (
        <instancedMesh
          ref={platformRef}
          args={[undefined, undefined, decorationData.platforms.length]}
          receiveShadow
          frustumCulled={false}
        >
          <boxGeometry args={[1, 1, 1]} />
          <meshStandardMaterial roughness={0.84} metalness={0.08} />
        </instancedMesh>
      )}

      <group ref={roofDecorRef}>
        {spires.length > 0 && (
          <>
            <instancedMesh ref={spireRef} args={[undefined, undefined, spires.length]} castShadow receiveShadow frustumCulled={false}>
              <coneGeometry args={[1, 1, 8, 1]} />
              <meshStandardMaterial roughness={0.28} metalness={0.55} flatShading />
            </instancedMesh>
            <instancedMesh ref={needleRef} args={[undefined, undefined, spires.length]} castShadow frustumCulled={false}>
              <cylinderGeometry args={[0.012, 0.045, 1, 6]} />
              <meshStandardMaterial color="#d2d9e4" roughness={0.25} metalness={0.85} />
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
              <meshStandardMaterial color="#9ba3ad" roughness={0.4} metalness={0.75} />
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
