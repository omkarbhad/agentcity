"use client"

import { useRef, useMemo, useEffect, useCallback, useLayoutEffect, useState } from "react"
import { useFrame, useThree, type ThreeEvent } from "@react-three/fiber"
import * as THREE from "three"
import type { CitySnapshot } from "@/lib/types/city"
import { useCityStore, isPathHidden } from "./use-city-store"
import { getExtension } from "./extension-filter"
import { getBuildingColor, clamp, easeOutQuint } from "@/lib/visualization/color-utils"
import { CLASSIC_MIN_BUILDING_HEIGHT, getBuildingHeight, getBuildingWidth } from "@/lib/visualization/building-dimensions"
import { useSceneLook } from "@/lib/theme"
import { isTypingTarget } from "@/lib/keyboard"
import { createClassicBuildingDepthMaterial, createClassicBuildingGeometry, createClassicBuildingMaterial } from "./classic-building-material"
import type { BuildingLoadProgress, InstancedBuildingsProps } from "./instanced-buildings"
import { UNKNOWN_COLOR } from "@/lib/theme"

const CLICK_THRESHOLD_PX = 6
const PODIUM_HEIGHT = 0.3
const DIMMED_LIGHT = 0.12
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

/** Width of the top roof: towers tall enough for a setback have a narrower crown (see building-material.ts). */
const SPIRE_COUNT = 5

function getRoofWidth(dim: { height: number; width: number; depth: number }): number {
  return Math.min(dim.width, dim.depth) * (dim.height >= 6 ? 0.78 : 1)
}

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

export function ClassicInstancedBuildings({ snapshot, onLoadProgress, staticPreview = false }: InstancedBuildingsProps) {
  const { gl, invalidate } = useThree()
  const meshRef = useRef<THREE.InstancedMesh>(null)
  const platformRef = useRef<THREE.InstancedMesh>(null)
  const antennaCylRef = useRef<THREE.InstancedMesh>(null)
  const antennaTipRef = useRef<THREE.InstancedMesh>(null)
  const beaconMatRef = useRef<THREE.MeshBasicMaterial>(null)
  const domeRef = useRef<THREE.InstancedMesh>(null)
  const roofUnitRef = useRef<THREE.InstancedMesh>(null)
  const spireRef = useRef<THREE.InstancedMesh>(null)
  const needleRef = useRef<THREE.InstancedMesh>(null)
  const roofDecorRef = useRef<THREE.Group>(null)

  // Track pointer for click vs drag detection
  const pointerDownPos = useRef<{ x: number; y: number; instanceId: number | undefined } | null>(null)
  const lastMovementAtRef = useRef(0)
  const lastChunkLoadedAtRef = useRef(0)
  const lastHoveredIdxRef = useRef<number | null>(null)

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
  const fileIndexToInstanceIndex = useMemo(() => {
    const map = new Map<number, number>()
    for (let instanceIndex = 0; instanceIndex < orderedFileIndices.length; instanceIndex++) {
      map.set(orderedFileIndices[instanceIndex], instanceIndex)
    }
    return map
  }, [orderedFileIndices])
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
    const loaded = new Set<string>()
    for (const district of snapshot.districts) {
      if (district.files.length === 0) continue
      const isFullyLoaded = district.files.every((path) => {
        const index = fileIndexByPath.get(path) ?? -1
        return index >= 0 && loadedIndices.has(index)
      })
      if (isFullyLoaded) loaded.add(district.name)
    }
    return Array.from(loaded)
  }, [fileIndexByPath, loadedIndices, snapshot.districts])

  // Facade material + geometry (per-instance aLit = window light level)
  const buildingMaterial = useMemo(() => createClassicBuildingMaterial(), [])
  const look = useSceneLook()
  useEffect(() => {
    const glow = buildingMaterial.userData.windowGlow as { value: number } | undefined
    if (glow) glow.value = look.windowGlow
    invalidate()
  }, [buildingMaterial, look.windowGlow, invalidate])
  const buildingDepthMaterial = useMemo(() => createClassicBuildingDepthMaterial(), [])
  useEffect(() => () => buildingDepthMaterial.dispose(), [buildingDepthMaterial])
  const buildingGeometry = useMemo(() => createClassicBuildingGeometry(count), [count])
  useEffect(() => () => buildingMaterial.dispose(), [buildingMaterial])
  useEffect(() => () => buildingGeometry.dispose(), [buildingGeometry])

  // PERF: Reusable Object3D for matrix computation — avoids per-frame heap allocation
  const _dummy = useRef(new THREE.Object3D())

  const growStartTime = useRef<number | null>(null)
  const growComplete = useRef(false)
  const GROW_DURATION = Math.min(3.0, 1.2 + count * 0.003)
  const GROW_STAGGER = Math.min(1.0, 0.3 + count * 0.002)
  const enableGrowAnimation = !staticPreview && count <= PROGRESSIVE_THRESHOLD

  // A thumbnail shows the plain city: the open project's selection and filters are not its own
  const selectedFile = useCityStore((s) => (staticPreview ? null : s.selectedFile))
  const selectedIndex = useCityStore((s) => (staticPreview ? null : s.selectedIndex))
  const visualizationMode = useCityStore((s) => s.visualizationMode)
  const searchQuery = useCityStore((s) => (staticPreview ? "" : s.searchQuery))
  const hiddenExtensions = useCityStore((s) => (staticPreview ? NO_PATHS : s.hiddenExtensions))
  const hiddenPaths = useCityStore((s) => (staticPreview ? NO_PATHS : s.hiddenPaths))
  const selectFile = useCityStore((s) => s.selectFile)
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
      if (nextChunkCount < folderChunks.length) {
        scheduleNextChunk()
      }
    }

    snapshotLoadProgress.set(loadKey, startChunkCount)

    if (shouldLoadProgressively && startChunkCount < folderChunks.length) {
      scheduleNextChunk()
    }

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

  // Build a map from (districtName::subFolderName) → sub-district color
  // so buildings match their sub-district ground color exactly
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
      const sf = file.subFolder ?? "_root"
      return subDistrictColorMap.get(`${file.district}::${sf}`) ?? districtColorMap.get(file.district) ?? UNKNOWN_COLOR
    },
    [districtColorMap, subDistrictColorMap]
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

  const getDimensions = useCallback(
    (f: CitySnapshot["files"][number]) => {
      const height = getBuildingHeight(f)
      const width = getBuildingWidth(f)
      return { height, width, depth: width }
    },
    []
  )

  // The five tallest towers get a pointed spire; they skip the antenna mast.
  const spires = useMemo(() => {
    return snapshot.files
      .map((f, i) => ({ i, h: getBuildingHeight(f) }))
      .filter((b) => b.h >= 6)
      .sort((a, b) => b.h - a.h)
      .slice(0, SPIRE_COUNT)
      .map((b) => b.i)
  }, [snapshot.files])

  // LOD gating: skip expensive decorations for very large codebases
  const enableDecorations = count < 1500

  const decorationData = useMemo(() => {
    if (!enableDecorations) return { platforms: [], antennas: [], domes: [], roofUnits: [] }

    const platforms: number[] = []
    const antennas: number[] = []
    const domes: number[] = []
    const roofUnits: number[] = []
    const spireSet = new Set(spires)

    for (let i = 0; i < count; i++) {
      const file = snapshot.files[i]
      if (file.lines > 200) platforms.push(i)
      if (file.complexity > 20 && !spireSet.has(i)) antennas.push(i)
      if (file.isReactComponent) domes.push(i)
      if (file.types.length > 3) roofUnits.push(i)
    }

    return { platforms, antennas, domes, roofUnits }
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

  // Escape / Tab keyboard
  useEffect(() => {
    if (staticPreview) return
    function handleKeyDown(e: KeyboardEvent) {
      if (e.defaultPrevented || isTypingTarget(e)) return
      const target = e.target as HTMLElement | null
      // Escape belongs to an open dialog or menu first; otherwise it clears the selection.
      if (e.key === "Escape" && selectedFile) {
        if (target?.closest('[role="dialog"], [role="menu"], [role="listbox"]')) return
        selectFile(null, null)
        return
      }

      // Tab steps through buildings only when focus is on the page or the canvas,
      // so it keeps moving through panels, toolbars and dialogs as usual.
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
        const nextIdx = (currentIdx + direction + districtFiles.length) % districtFiles.length
        const next = districtFiles[nextIdx]
        selectFile(next.file.path, next.index)
      }
    }
    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [selectedFile, selectFile, snapshot.files, visibleMask, staticPreview])

  const writtenMatrixCountRef = useRef(0)
  const lastMatrixLayoutKeyRef = useRef<{
    files: CitySnapshot["files"]
    visibleMask: boolean[] | null
    orderedFileIndices: number[]
  } | null>(null)

  // Place instances incrementally on chunk growth. Selection does not move anything, so it stays out of here (colours are below).
  useLayoutEffect(() => {
    if (!meshRef.current) return

    const dummy = _dummy.current
    dummy.rotation.set(0, 0, 0)
    const prevKey = lastMatrixLayoutKeyRef.current
    const layoutChanged =
      !prevKey ||
      prevKey.files !== snapshot.files ||
      prevKey.visibleMask !== visibleMask ||
      prevKey.orderedFileIndices !== orderedFileIndices ||
      loadedFileCount < writtenMatrixCountRef.current

    const startOffset = layoutChanged ? 0 : writtenMatrixCountRef.current
    if (layoutChanged) {
      lastMatrixLayoutKeyRef.current = { files: snapshot.files, visibleMask, orderedFileIndices }
    }

    meshRef.current.count = loadedFileCount

    for (let instanceIndex = startOffset; instanceIndex < loadedFileCount; instanceIndex++) {
      const i = orderedFileIndices[instanceIndex]
      const file = snapshot.files[i]
      const dim = getDimensions(file)

      if (visibleMask && !visibleMask[i]) {
        dummy.position.set(0, -1000, 0)
        dummy.scale.set(0, 0, 0)
      } else {
        dummy.position.set(file.position.x, dim.height / 2, file.position.z)
        dummy.scale.set(dim.width, dim.height, dim.depth)
      }

      dummy.updateMatrix()
      meshRef.current.setMatrixAt(instanceIndex, dummy.matrix)
    }

    if (loadedFileCount > startOffset || layoutChanged) {
      meshRef.current.instanceMatrix.needsUpdate = true
      if (!shouldLoadProgressively || loadedFileCount >= orderedFileIndices.length) {
        // InstancedMesh raycasting caches a bounding sphere; refresh it once complete (or on full updates)
        meshRef.current.computeBoundingSphere()
      }
    }
    writtenMatrixCountRef.current = loadedFileCount
    matrixVersion.current++

    // Update platforms
    if (platformRef.current && (layoutChanged || decorationData.platforms.length > 0)) {
      for (let pi = 0; pi < decorationData.platforms.length; pi++) {
        const i = decorationData.platforms[pi]
        const file = snapshot.files[i]
        const dim = getDimensions(file)

        if ((loadedIndices && !loadedIndices.has(i)) || (visibleMask && !visibleMask[i])) {
          dummy.position.set(0, -1000, 0)
          dummy.scale.set(0, 0, 0)
        } else {
          dummy.position.set(file.position.x, PODIUM_HEIGHT / 2, file.position.z)
          dummy.scale.set(dim.width + 0.5, PODIUM_HEIGHT, dim.depth + 0.5)
        }

        dummy.updateMatrix()
        platformRef.current.setMatrixAt(pi, dummy.matrix)
      }
      platformRef.current.instanceMatrix.needsUpdate = true
    }

    const isHidden = (i: number) => (loadedIndices && !loadedIndices.has(i)) || (visibleMask && !visibleMask[i])
    const hide = () => {
      dummy.position.set(0, -1000, 0)
      dummy.rotation.set(0, 0, 0)
      dummy.scale.set(0, 0, 0)
      dummy.updateMatrix()
    }

    // Spires: a four-sided pyramid in the tower's colour, topped with a steel needle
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
        const roof = getRoofWidth(dim)
        const spireH = clamp(dim.height * 0.22, 2.2, 7)
        const needleH = spireH * 0.45
        dummy.position.set(file.position.x, dim.height + spireH / 2, file.position.z)
        // Unit cone has radius 1 at the base; a quarter turn puts its corners on the roof's corners
        dummy.rotation.set(0, Math.PI / 4, 0)
        dummy.scale.set(roof * 0.5 * Math.SQRT2 * 0.92, spireH, roof * 0.5 * Math.SQRT2 * 0.92)
        dummy.updateMatrix()
        spireRef.current.setMatrixAt(si, dummy.matrix)

        dummy.position.set(file.position.x, dim.height + spireH + needleH / 2 - 0.1, file.position.z)
        dummy.rotation.set(0, 0, 0)
        dummy.scale.set(1, needleH, 1)
        dummy.updateMatrix()
        needleRef.current.setMatrixAt(si, dummy.matrix)
      }
      spireRef.current.instanceMatrix.needsUpdate = true
      needleRef.current.instanceMatrix.needsUpdate = true
    }

    // Antennas: a steel mast sized to the tower, set to the back corner of the roof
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
        const roof = getRoofWidth(dim)
        const mastH = clamp(dim.height * 0.14, 0.9, 2.6)
        const x = file.position.x + roof * 0.27
        const z = file.position.z - roof * 0.27
        dummy.position.set(x, dim.height + mastH / 2, z)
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

    // Domes: a glass skylight in the middle of the roof
    if (domeRef.current && (layoutChanged || decorationData.domes.length > 0)) {
      for (let di = 0; di < decorationData.domes.length; di++) {
        const i = decorationData.domes[di]
        const file = snapshot.files[i]
        if (isHidden(i)) {
          hide()
        } else {
          const dim = getDimensions(file)
          const r = getRoofWidth(dim) * 0.17
          dummy.position.set(file.position.x, dim.height, file.position.z)
          dummy.rotation.set(0, 0, 0)
          dummy.scale.set(r, r * 0.6, r)
          dummy.updateMatrix()
        }
        domeRef.current.setMatrixAt(di, dummy.matrix)
      }
      domeRef.current.instanceMatrix.needsUpdate = true
    }

    // Roof plant: two mechanical units on the front corner of the roof
    if (roofUnitRef.current && (layoutChanged || decorationData.roofUnits.length > 0)) {
      for (let ri = 0; ri < decorationData.roofUnits.length; ri++) {
        const i = decorationData.roofUnits[ri]
        const file = snapshot.files[i]
        if (isHidden(i)) {
          hide()
          roofUnitRef.current.setMatrixAt(ri * 2, dummy.matrix)
          roofUnitRef.current.setMatrixAt(ri * 2 + 1, dummy.matrix)
          continue
        }
        const dim = getDimensions(file)
        const roof = getRoofWidth(dim)
        const units: [number, number, number, number, number][] = [
          // x offset, z offset, width, height, depth (in roof widths, height in world units)
          [-0.2, 0.22, 0.34, 0.2, 0.22],
          [0.2, 0.25, 0.16, 0.13, 0.16],
        ]
        units.forEach(([ox, oz, w, h, d], k) => {
          dummy.position.set(file.position.x + ox * roof, dim.height + h / 2, file.position.z + oz * roof)
          dummy.rotation.set(0, 0, 0)
          dummy.scale.set(w * roof, h, d * roof)
          dummy.updateMatrix()
          roofUnitRef.current!.setMatrixAt(ri * 2 + k, dummy.matrix)
        })
      }
      roofUnitRef.current.instanceMatrix.needsUpdate = true
    }
    gl.shadowMap.needsUpdate = true
    invalidate()
  }, [spires, snapshot.files, getDimensions, visibleMask, decorationData, loadedIndices, orderedFileIndices, loadedFileCount, shouldLoadProgressively, buildingGeometry, gl, invalidate])

  const writtenColorCountRef = useRef(0)
  const lastColorKeyRef = useRef<{
    files: CitySnapshot["files"]
    visualizationMode: string
    relatedFiles: Set<string> | null
    selectedFile: string | null
    getBuildingBaseColor: (f: CitySnapshot["files"][number]) => string
    buildingGeometry: THREE.BufferGeometry
  } | null>(null)

  // Colours and window lights: the colour mode, and dimming around the selection (incremental on chunk growth)
  useLayoutEffect(() => {
    if (!meshRef.current) return

    const _color = new THREE.Color()
    const litAttr = buildingGeometry.getAttribute("aLit") as THREE.InstancedBufferAttribute
    const isDimmed = (path: string) => !!(relatedFiles && !relatedFiles.has(path))
    const prevKey = lastColorKeyRef.current
    const colorParamsChanged =
      !prevKey ||
      prevKey.files !== snapshot.files ||
      prevKey.visualizationMode !== visualizationMode ||
      prevKey.relatedFiles !== relatedFiles ||
      prevKey.selectedFile !== selectedFile ||
      prevKey.getBuildingBaseColor !== getBuildingBaseColor ||
      prevKey.buildingGeometry !== buildingGeometry ||
      loadedFileCount < writtenColorCountRef.current

    const startOffset = colorParamsChanged ? 0 : writtenColorCountRef.current
    if (colorParamsChanged) {
      lastColorKeyRef.current = {
        files: snapshot.files,
        visualizationMode,
        relatedFiles,
        selectedFile,
        getBuildingBaseColor,
        buildingGeometry,
      }
    }

    for (let instanceIndex = startOffset; instanceIndex < loadedFileCount; instanceIndex++) {
      const file = snapshot.files[orderedFileIndices[instanceIndex]]
      const dimmed = isDimmed(file.path)
      getBuildingColor(file, visualizationMode, getBuildingBaseColor(file), dimmed, _color)
      meshRef.current.setColorAt(instanceIndex, _color)
      // Window lights: off for unrelated buildings, brighter for the selection
      litAttr.setX(instanceIndex, dimmed ? DIMMED_LIGHT : file.path === selectedFile ? SELECTED_LIGHT : 1)
    }
    if (loadedFileCount > startOffset || colorParamsChanged) {
      litAttr.needsUpdate = true
      if (meshRef.current.instanceColor) meshRef.current.instanceColor.needsUpdate = true
    }
    writtenColorCountRef.current = loadedFileCount

    // Podium follows the active color mode, a shade darker than the tower
    if (platformRef.current && (colorParamsChanged || decorationData.platforms.length > 0)) {
      for (let pi = 0; pi < decorationData.platforms.length; pi++) {
        const file = snapshot.files[decorationData.platforms[pi]]
        getBuildingColor(file, visualizationMode, getBuildingBaseColor(file), isDimmed(file.path), _color)
        _color.multiplyScalar(0.5)
        platformRef.current.setColorAt(pi, _color)
      }
      if (platformRef.current.instanceColor) platformRef.current.instanceColor.needsUpdate = true
    }

    if (spireRef.current && (colorParamsChanged || spires.length > 0)) {
      for (let si = 0; si < spires.length; si++) {
        const file = snapshot.files[spires[si]]
        getBuildingColor(file, visualizationMode, getBuildingBaseColor(file), isDimmed(file.path), _color)
        spireRef.current.setColorAt(si, _color)
      }
      if (spireRef.current.instanceColor) spireRef.current.instanceColor.needsUpdate = true
    }
    invalidate()
  }, [spires, snapshot.files, getBuildingBaseColor, visualizationMode, decorationData, relatedFiles, orderedFileIndices, loadedFileCount, buildingGeometry, selectedFile, invalidate])

  // Track previous selected/hovered indices for smooth scale reset
  const prevSelectedIndex = useRef<number | null>(null)
  const prevHoveredIndex = useRef<number | null>(null)
  const matrixVersion = useRef(0)
  const appliedMatrixVersion = useRef(0)

  // Animate: grow-in + selection/hover
  useFrame(({ clock }) => {
    if (!meshRef.current) return
    const t = clock.elapsedTime
    const dummy = _dummy.current

    // Aircraft-warning beacons: a short flash every 1.6 s
    if (beaconMatRef.current && decorationData.antennas.length > 0) {
      const flash = Math.pow(Math.max(0, Math.sin(t * 3.9)), 6)
      beaconMatRef.current.color.setRGB(0.45 + 0.55 * flash, 0.08 + 0.2 * flash, 0.06 + 0.14 * flash)
    }

    if (!enableGrowAnimation && !growComplete.current) {
      growComplete.current = true
    }
    // Roof pieces sit at full height, so they wait for the towers to finish rising
    if (roofDecorRef.current) roofDecorRef.current.visible = growComplete.current

    if (enableGrowAnimation && !growComplete.current) {
      if (growStartTime.current === null) growStartTime.current = t

      const elapsed = t - growStartTime.current
      let allDone = true

      for (let k = 0; k < loadedFileCount; k++) {
        const i = orderedFileIndices[k]
        if (visibleMask && !visibleMask[i]) continue

        const file = snapshot.files[i]
        const dim = getDimensions(file)
        const delay = growDelays[i]
        const localT = Math.max(0, elapsed - delay) / GROW_DURATION
        const progress = Math.min(1, easeOutQuint(localT))

        if (progress < 1) allDone = false

        const scaledHeight = dim.height * progress
        dummy.position.set(file.position.x, scaledHeight / 2, file.position.z)
        dummy.scale.set(dim.width, Math.max(0.01, scaledHeight), dim.depth)
        dummy.updateMatrix()
        meshRef.current!.setMatrixAt(k, dummy.matrix)
      }

      meshRef.current.instanceMatrix.needsUpdate = true
      if (allDone) {
        growComplete.current = true
        meshRef.current.computeBoundingSphere()
      }
      gl.shadowMap.needsUpdate = true
      invalidate()
      return
    }

    // Reset scale for previously selected/hovered buildings that are no longer active
    const hoveredIndex = staticPreview ? null : useCityStore.getState().hoveredIndex
    let needsUpdate = false
    const prevSel = prevSelectedIndex.current
    const prevHov = prevHoveredIndex.current

    if (prevSel !== null && prevSel !== selectedIndex && prevSel !== hoveredIndex) {
      const file = snapshot.files[prevSel]
      const dim = file ? getDimensions(file) : undefined
      const instanceIndex = fileIndexToInstanceIndex.get(prevSel)
      if (file && dim && instanceIndex !== undefined && instanceIndex < loadedFileCount && !(visibleMask && !visibleMask[prevSel])) {
        dummy.position.set(file.position.x, dim.height / 2, file.position.z)
        dummy.scale.set(dim.width, dim.height, dim.depth)
        dummy.updateMatrix()
        meshRef.current.setMatrixAt(instanceIndex, dummy.matrix)
        needsUpdate = true
      }
    }

    if (prevHov !== null && prevHov !== hoveredIndex && prevHov !== selectedIndex && prevHov !== prevSel) {
      const file = snapshot.files[prevHov]
      const dim = file ? getDimensions(file) : undefined
      const instanceIndex = fileIndexToInstanceIndex.get(prevHov)
      if (file && dim && instanceIndex !== undefined && instanceIndex < loadedFileCount && !(visibleMask && !visibleMask[prevHov])) {
        dummy.position.set(file.position.x, dim.height / 2, file.position.z)
        dummy.scale.set(dim.width, dim.height, dim.depth)
        dummy.updateMatrix()
        meshRef.current.setMatrixAt(instanceIndex, dummy.matrix)
        needsUpdate = true
      }
    }

    // Scales are static, so only rewrite them when the selection/hover changed or the
    // layout effect rewrote every matrix (which resets them to 1)
    const selectionOrLayoutChanged =
      prevSel !== selectedIndex || appliedMatrixVersion.current !== matrixVersion.current
    const changed = selectionOrLayoutChanged || prevHov !== hoveredIndex
    prevSelectedIndex.current = selectedIndex
    prevHoveredIndex.current = hoveredIndex
    appliedMatrixVersion.current = matrixVersion.current

    if (changed && (selectedIndex !== null || hoveredIndex !== null)) {
      for (const i of [selectedIndex, hoveredIndex]) {
        if (i === null || !loadedIndices.has(i)) continue
        if (visibleMask && !visibleMask[i]) continue

        const isSelected = i === selectedIndex
        const isHovered = i === hoveredIndex

        const file = snapshot.files[i]
        const dim = getDimensions(file)

        let scale = 1
        if (isSelected) {
          // Static, not pulsing: a changing height would reshuffle the facade's window grid every frame
          scale = 1.12
        } else if (isHovered) {
          scale = 1.06
        }

        // Grow from the ground: centre at half the scaled height, so the base stays at y=0
        dummy.position.set(file.position.x, (dim.height * scale) / 2, file.position.z)
        dummy.scale.set(dim.width * scale, dim.height * scale, dim.depth * scale)
        dummy.updateMatrix()
        const instanceIndex = fileIndexToInstanceIndex.get(i)
        if (instanceIndex !== undefined && instanceIndex < loadedFileCount) {
          meshRef.current!.setMatrixAt(instanceIndex, dummy.matrix)
          needsUpdate = true
        }
      }
    }

    if (needsUpdate) {
      meshRef.current.instanceMatrix.needsUpdate = true
      if (selectionOrLayoutChanged) {
        gl.shadowMap.needsUpdate = true
      }
      invalidate()
    }
  })

  // Pointer events with click vs drag detection
  const handlePointerDown = useCallback(
    (e: ThreeEvent<PointerEvent>) => {
      e.stopPropagation()
      pointerDownPos.current = {
        x: e.nativeEvent.clientX,
        y: e.nativeEvent.clientY,
        instanceId: e.instanceId,
      }
    },
    []
  )

  const handlePointerUp = useCallback(
    (e: ThreeEvent<PointerEvent>) => {
      e.stopPropagation()
      if (!pointerDownPos.current) return

      const dx = e.nativeEvent.clientX - pointerDownPos.current.x
      const dy = e.nativeEvent.clientY - pointerDownPos.current.y
      const dist = Math.sqrt(dx * dx + dy * dy)
      const instanceId = pointerDownPos.current.instanceId
      pointerDownPos.current = null

      // Only treat as click if pointer didn't move much (not a drag/pan)
      if (dist < CLICK_THRESHOLD_PX && instanceId !== undefined && instanceId < loadedFileCount) {
        const fileIndex = orderedFileIndices[instanceId]
        if (visibleMask && !visibleMask[fileIndex]) return
        const file = snapshot.files[fileIndex]
        if (fileIndex === selectedIndex) {
          selectFile(null, null)
        } else {
          selectFile(file.path, fileIndex)
        }
      }
    },
    [snapshot.files, orderedFileIndices, loadedFileCount, selectFile, selectedIndex, visibleMask]
  )

  const handlePointerMove = useCallback(
    (e: ThreeEvent<PointerEvent>) => {
      e.stopPropagation()
      if (e.instanceId !== undefined && e.instanceId < loadedFileCount) {
        const fileIndex = orderedFileIndices[e.instanceId]
        if (visibleMask && !visibleMask[fileIndex]) return
        if (lastHoveredIdxRef.current !== fileIndex) {
          lastHoveredIdxRef.current = fileIndex
          const file = snapshot.files[fileIndex]
          hoverFile(file.path, fileIndex)
          document.body.style.cursor = "pointer"
        }
      }
    },
    [snapshot.files, orderedFileIndices, loadedFileCount, hoverFile, visibleMask]
  )

  const handlePointerOut = useCallback(
    (e: ThreeEvent<PointerEvent>) => {
      e.stopPropagation()
      if (lastHoveredIdxRef.current !== null) {
        lastHoveredIdxRef.current = null
        hoverFile(null, null)
        document.body.style.cursor = "auto"
      }
    },
    [hoverFile]
  )

  return (
    <group>
      <instancedMesh
        ref={meshRef}
        args={[buildingGeometry, buildingMaterial, count]}
        customDepthMaterial={buildingDepthMaterial}
        castShadow
        receiveShadow
        onPointerDown={staticPreview ? undefined : handlePointerDown}
        onPointerUp={staticPreview ? undefined : handlePointerUp}
        onPointerMove={staticPreview ? undefined : handlePointerMove}
        onPointerOut={staticPreview ? undefined : handlePointerOut}
        frustumCulled={false}
      />

      {decorationData.platforms.length > 0 && (
        <instancedMesh
          ref={platformRef}
          args={[undefined, undefined, decorationData.platforms.length]}
          frustumCulled={false}
        >
          <boxGeometry args={[1, 1, 1]} />
          <meshStandardMaterial roughness={0.85} metalness={0.1} />
        </instancedMesh>
      )}

      <group ref={roofDecorRef}>
        {spires.length > 0 && (
          <>
            <instancedMesh ref={spireRef} args={[undefined, undefined, spires.length]} castShadow receiveShadow frustumCulled={false}>
              <coneGeometry args={[1, 1, 4, 1]} />
              <meshStandardMaterial roughness={0.35} metalness={0.45} flatShading />
            </instancedMesh>
            <instancedMesh ref={needleRef} args={[undefined, undefined, spires.length]} castShadow frustumCulled={false}>
              <cylinderGeometry args={[0.012, 0.05, 1, 6]} />
              <meshStandardMaterial color="#c9d0d8" roughness={0.3} metalness={0.8} />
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
              <cylinderGeometry args={[0.016, 0.045, 1, 6]} />
              <meshStandardMaterial color="#9ba3ad" roughness={0.45} metalness={0.7} />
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

        {decorationData.domes.length > 0 && (
          <instancedMesh
            ref={domeRef}
            args={[undefined, undefined, decorationData.domes.length]}
            castShadow
            frustumCulled={false}
          >
            <sphereGeometry args={[1, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2]} />
            <meshStandardMaterial
              color="#b9d4ff"
              transparent
              opacity={0.7}
              metalness={0.5}
              roughness={0.12}
              emissive="#6a9cff"
              emissiveIntensity={0.18}
            />
          </instancedMesh>
        )}

        {decorationData.roofUnits.length > 0 && (
          <instancedMesh
            ref={roofUnitRef}
            args={[undefined, undefined, decorationData.roofUnits.length * 2]}
            castShadow
            receiveShadow
            frustumCulled={false}
          >
            <boxGeometry args={[1, 1, 1]} />
            <meshStandardMaterial color="#d3d8de" roughness={0.6} metalness={0.35} />
          </instancedMesh>
        )}
      </group>
    </group>
  )
}
