"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { useFrame, useThree } from "@react-three/fiber"
import { Matrix4, Vector3 } from "three"
import type { CitySnapshot } from "@/lib/types/city"
import type { CityBounds } from "@/lib/visualization/city-bounds"
import { getBuildingWidth, getRooftopY } from "@/lib/visualization/building-dimensions"
import { isCode } from "@/lib/unused-files"
import { getFileColor, getFolderAreas, getFolderColor, getInternalFolderKey } from "@/lib/district-colors"
import { shortFolderNames } from "@/lib/folder-names"
import { shortNumber } from "@/lib/short-number"
import type { AgentSession } from "@/lib/tauri"
import { filesInWork } from "@/lib/visualization/agent-hops"
import { useResolvedTheme, useSettings } from "@/lib/settings"
import { isPathHidden, useCityStore } from "./use-city-store"
import { FileIcon } from "./file-icons"
import { CHOOSE_EVERY_MS, Pinned, createChannel, type LabelChannel, type Place } from "./screen-pins"

const UUID_FILE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const DATA_FILE_RE = /\.(json|lock|txt|csv|log|snap|map)$/i

const MAX_VISIBLE_LABELS = 11
const MAX_FOLDER_LABELS = 12
/** As on any map, names come in as their place gets large enough to need one. */
const MIN_DISTRICT_PX = 18
const MIN_FOLDER_PX = 56
const MIN_BUILDING_PX = 17
const MAX_CANDIDATE_LABELS = 300
const LABEL_HEIGHT_PX = 24
const LABEL_CHAR_PX = 7.2
const LABEL_CHROME_PX = 36
const LABEL_MAX_CHARS = 24
const LABEL_GAP_PX = 14
const TOOLBAR_CLEARANCE_PX = 60

function shorten(name: string): string {
  return name.length > LABEL_MAX_CHARS ? `${name.slice(0, LABEL_MAX_CHARS - 1)}…` : name
}

export interface ProjectedDistrictBadge {
  key: string
  display: string
  color: string
  /** Its lines of code, as text. */
  size: string
  at: Place
}

export interface ProjectedFolderLabel {
  key: string
  name: string
  color: string
  /** Its lines of code, as text. */
  size: string
  at: Place
}

export interface ProjectedFileLabel {
  index: number
  fileName: string
  label: string
  path: string
  selected: boolean
  hovered: boolean
  at: Place
}

export interface LabelProjectionFrame {
  districts: ProjectedDistrictBadge[]
  folders: ProjectedFolderLabel[]
  files: ProjectedFileLabel[]
}

const EMPTY_FRAME: LabelProjectionFrame = { districts: [], folders: [], files: [] }

export type LabelProjectionChannel = LabelChannel<LabelProjectionFrame>

export const createLabelChannel = (): LabelProjectionChannel => createChannel(EMPTY_FRAME)

/** The same labels in the same state: moving them needs no new drawing by React. */
function sameLabels(a: LabelProjectionFrame, b: LabelProjectionFrame): boolean {
  const same = <T,>(x: T[], y: T[], id: (item: T) => string) => x.length === y.length && x.every((item, i) => id(item) === id(y[i]))
  return (
    same(a.districts, b.districts, (d) => d.key) &&
    same(a.folders, b.folders, (f) => f.key) &&
    same(a.files, b.files, (f) => `${f.index}${f.selected}${f.hovered}`)
  )
}

interface DistrictAnchor {
  key: string
  display: string
  color: string
  lines: string
  x: number
  y: number
  z: number
  size: number
  estWidthPx: number
}

/**
 * Lives inside the R3F <Canvas> and projects both district waterfront badges and
 * code-first landmark file tags into 2D screen coordinates every camera move,
 * pushing them to a normal React overlay outside <Canvas>.
 * Zero nested React roots = zero React 19 unmount warnings.
 */
export function BuildingLabelsProjector({
  snapshot,
  channel,
}: {
  snapshot: CitySnapshot
  cityBounds?: CityBounds
  channel: LabelProjectionChannel
}) {
  const terrainStyle = useSettings((s) => s.terrainStyle)
  const isPlain = terrainStyle === "plain"
  const selectedIndex = useCityStore((s) => s.selectedIndex)
  const showBuildingLabels = useCityStore((s) => s.showBuildingLabels)
  const hiddenPaths = useCityStore((s) => s.hiddenPaths)
  const agentMode = useCityStore((s) => s.agentMode)
  const highlightedFiles = useCityStore((s) => s.highlightedFiles)
  const { camera, size, invalidate } = useThree()
  const scratch = useMemo(() => new Vector3(), [])

  // Subscribe to hoveredIndex imperatively so hover changes don't re-render this component
  useEffect(() => {
    let prevHovered = useCityStore.getState().hoveredIndex
    return useCityStore.subscribe((state) => {
      if (state.hoveredIndex !== prevHovered) {
        prevHovered = state.hoveredIndex
        invalidate()
      }
    })
  }, [invalidate])

  const last = useRef({
    view: new Matrix4(),
    projection: new Matrix4(),
    width: 0,
    height: 0,
    visible: null as boolean[] | null,
    candidateIndices: null as number[] | null,
    selectedIndex: null as number | null,
    hoveredIndex: null as number | null,
    snapshotRef: null as CitySnapshot | null,
    isPlain: false,
    shown: true,
  })
  const baseFrameRef = useRef(EMPTY_FRAME)
  const lastEmitAt = useRef(0)

  const fileNames = useMemo(() => snapshot.files.map((f) => f.path.split("/").pop() ?? f.path), [snapshot.files])
  const labels = useMemo(() => fileNames.map(shorten), [fileNames])
  const heights = useMemo(
    () => snapshot.files.map((f) => getRooftopY(f, terrainStyle)),
    [snapshot.files, terrainStyle],
  )
  const roofOf = (i: number): Place => {
    const { x, z } = snapshot.files[i].position
    return { x, y: heights[i] + 0.4, z }
  }
  const fileWeights = useMemo(
    () =>
      snapshot.files.map((f, i) => {
        const name = fileNames[i]
        const hubFactor = 1 + Math.min(3.5, (f.inDegree ?? 0) * 0.04 + (f.functions?.length ?? 0) * 0.03)
        const kindWeight = UUID_FILE_RE.test(name)
          ? 0.08
          : DATA_FILE_RE.test(name)
            ? 0.28
            : isCode(name)
              ? 1.45
              : 0.9
        return hubFactor * kindWeight
      }),
    [snapshot.files, fileNames],
  )

  const districtAnchors = useMemo<DistrictAnchor[]>(() => {
    const valid = snapshot.districts.filter((d) => d.bounds.width >= 3 && d.bounds.depth >= 3)
    if (valid.length === 0) return []

    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
    for (const d of valid) {
      minX = Math.min(minX, d.bounds.x)
      maxX = Math.max(maxX, d.bounds.x + d.bounds.width)
      minZ = Math.min(minZ, d.bounds.z)
      maxZ = Math.max(maxZ, d.bounds.z + d.bounds.depth)
    }
    const gcx = (minX + maxX) * 0.5
    const gcz = (minZ + maxZ) * 0.5

    const lines = new Map<string, number>()
    for (const f of snapshot.files) lines.set(f.district, (lines.get(f.district) ?? 0) + f.lines)

    return valid.map((d) => {
      const display = d.name === "(root)" ? "root" : d.name

      const dcx = d.bounds.x + d.bounds.width * 0.5
      const dcz = d.bounds.z + d.bounds.depth * 0.5

      // Front-row islands: front shoreline center.
      // Back-row core islands: left core on outer-left shoreline; right core on front-right shoreline.
      let px = dcx
      let pz = d.bounds.z + d.bounds.depth + 2.3
      if (dcz < gcz - 4 && valid.length > 2) {
        if (dcx >= gcx) {
          px = d.bounds.x + d.bounds.width * 0.82
          pz = d.bounds.z + d.bounds.depth + 2.4
        } else {
          px = d.bounds.x - 1.8
          pz = d.bounds.z + d.bounds.depth * 0.85
        }
      }

      const inDistrict = shortNumber(lines.get(d.name) ?? 0)
      const estWidthPx = (display.length + inDistrict.length) * 7.2 + 44
      const size = Math.sqrt(d.bounds.width * d.bounds.depth)
      return { key: d.name, display, color: d.color, lines: inDistrict, x: px, y: 0.9, z: pz, size, estWidthPx }
    }).sort((a, b) => b.size - a.size)
  }, [snapshot])

  // Every folder and every large part of the project, named above the tallest of its buildings
  const folderAnchors = useMemo(() => {
    const areaOf = getFolderAreas(snapshot)
    const groups = new Map<string, { folder: string; indices: number[] }>()
    snapshot.files.forEach((f, i) => {
      const own = getInternalFolderKey(f)
      for (const folder of new Set([own, areaOf.get(own)!])) {
        // An island that is one folder has its name on the shore already
        if (folder === f.district) continue
        const key = `${f.district}::${folder}`
        const group = groups.get(key)
        if (group) group.indices.push(i)
        else groups.set(key, { folder, indices: [i] })
      }
    })
    const names = shortFolderNames(new Set([...groups.values()].map(({ folder }) => folder)))
    return [...groups].map(([key, { folder, indices }]) => {
      let [x0, x1, z0, z1, top, lines] = [Infinity, -Infinity, Infinity, -Infinity, 0, 0]
      for (const i of indices) {
        const { x, z } = snapshot.files[i].position
        x0 = Math.min(x0, x)
        x1 = Math.max(x1, x)
        z0 = Math.min(z0, z)
        z1 = Math.max(z1, z)
        top = Math.max(top, heights[i])
        lines += snapshot.files[i].lines
      }
      return {
        key,
        name: names.get(folder)!,
        color: getFolderColor(snapshot, folder, snapshot.files[indices[0]].district) ?? getFileColor(snapshot, snapshot.files[indices[0]]),
        indices,
        lines: shortNumber(lines),
        x: (x0 + x1) / 2,
        y: top + 0.6,
        z: (z0 + z1) / 2,
        size: Math.max(x1 - x0, z1 - z0) + 1.5,
      }
    })
  }, [snapshot, heights])

  const visible = useMemo(
    () => snapshot.files.map((f) => !isPathHidden(f.path, hiddenPaths)),
    [snapshot.files, hiddenPaths],
  )

  const { candidateIndices, candidateSet } = useMemo(() => {
    if (highlightedFiles.size > 0 || agentMode) {
      // The files of a commit are the ones to name. Agents and their trails need the room;
      // the selected and hovered files keep their names.
      const named = snapshot.files.flatMap((file, i) => (highlightedFiles.has(file.path) ? [i] : []))
      return { candidateIndices: named, candidateSet: new Set(named) }
    }
    const ranked: { index: number; district: string; baseScore: number }[] = []
    // Name code, not config files; a repository without code still gets its files named.
    const hasCode = fileNames.some((name, i) => visible[i] && isCode(name))
    for (let i = 0; i < snapshot.files.length; i++) {
      if (!visible[i] || (hasCode && !isCode(fileNames[i]))) continue
      ranked.push({
        index: i,
        district: snapshot.files[i].district,
        baseScore: (heights[i] + 1) * fileWeights[i],
      })
    }
    ranked.sort((a, b) => b.baseScore - a.baseScore)

    const picked = new Set<number>()
    const districtCounts = new Map<string, number>()

    // Guarantee at least the top 3 visible buildings per district
    for (const item of ranked) {
      const count = districtCounts.get(item.district) ?? 0
      if (count < 3) {
        picked.add(item.index)
        districtCounts.set(item.district, count + 1)
      }
    }

    // Fill remaining slots up to MAX_CANDIDATE_LABELS with globally top-ranked buildings
    for (const item of ranked) {
      if (picked.size >= MAX_CANDIDATE_LABELS) break
      picked.add(item.index)
    }

    return { candidateIndices: Array.from(picked), candidateSet: picked }
  }, [snapshot.files, fileNames, visible, heights, fileWeights, agentMode, highlightedFiles])

  useEffect(() => {
    // Infinite only draws when something changes, and names alone do not ask for a frame
    invalidate()
    return () => {
      // Mounted again (React does so in development), it has to name everything anew
      last.current.shown = false
      channel.emit(EMPTY_FRAME)
    }
  }, [channel, invalidate])

  useFrame(() => {
    channel.pins.follow(camera, size.width, size.height)
    const prev = last.current
    const hoveredIndex = useCityStore.getState().hoveredIndex
    if (!showBuildingLabels) {
      if (prev.shown) {
        prev.shown = false
        prev.hoveredIndex = hoveredIndex
        baseFrameRef.current = EMPTY_FRAME
        channel.emit(EMPTY_FRAME)
      }
      return
    }

    const layoutChanged =
      !prev.shown ||
      prev.snapshotRef !== snapshot ||
      prev.visible !== visible ||
      prev.candidateIndices !== candidateIndices ||
      prev.selectedIndex !== selectedIndex ||
      prev.isPlain !== isPlain ||
      prev.width !== size.width ||
      prev.height !== size.height

    const hoverChanged = prev.hoveredIndex !== hoveredIndex

    const cameraMoved =
      !prev.view.equals(camera.matrixWorld) || !prev.projection.equals(camera.projectionMatrix)

    if (!layoutChanged && !hoverChanged && !cameraMoved) {
      return
    }

    // Fast O(1) path: only hoveredIndex changed while camera & layout stayed identical
    if (!layoutChanged && !cameraMoved && hoverChanged) {
      prev.hoveredIndex = hoveredIndex
      const base = baseFrameRef.current
      let hasHovered = false
      const nextFiles: ProjectedFileLabel[] = base.files.map((fl) => {
        const isHov = fl.index === hoveredIndex
        if (isHov) hasHovered = true
        return fl.hovered === isHov ? fl : { ...fl, hovered: isHov }
      })

      if (hoveredIndex !== null && !hasHovered && visible[hoveredIndex] && snapshot.files[hoveredIndex]) {
        const f = snapshot.files[hoveredIndex]
        const top = heights[hoveredIndex] + 0.4
        scratch.set(f.position.x, top, f.position.z).project(camera)
        if (scratch.z <= 1 && scratch.x >= -1.05 && scratch.x <= 1.05 && scratch.y >= -1.05 && scratch.y <= 1.1) {
          nextFiles.push({
            index: hoveredIndex,
            fileName: fileNames[hoveredIndex],
            label: labels[hoveredIndex],
            path: f.path,
            selected: hoveredIndex === selectedIndex,
            hovered: true,
            at: roofOf(hoveredIndex),
          })
        }
      }

      channel.emit({ ...base, files: nextFiles })
      return
    }

    const now = performance.now()
    if (!layoutChanged && now - lastEmitAt.current < CHOOSE_EVERY_MS) {
      // The camera may stop before the next choice: ask for one more frame
      invalidate()
      return
    }
    lastEmitAt.current = now

    prev.shown = true
    prev.snapshotRef = snapshot
    prev.visible = visible
    prev.candidateIndices = candidateIndices
    prev.selectedIndex = selectedIndex
    prev.hoveredIndex = hoveredIndex
    prev.isPlain = isPlain
    prev.width = size.width
    prev.height = size.height
    prev.view.copy(camera.matrixWorld)
    prev.projection.copy(camera.projectionMatrix)

    const placed: { x0: number; x1: number; y0: number; y1: number }[] = []
    const outDistricts: ProjectedDistrictBadge[] = []
    const outFolders: ProjectedFolderLabel[] = []
    // Pixels a thing one unit wide takes up at distance 1
    const pixelsPerUnit = (camera.projectionMatrix.elements[5] * size.height) / 2

    // 1. Rank candidate on-screen buildings: favour real source code hubs over UUID logs & data blobs
    const scored: { index: number; district: string; score: number; x: number; y: number; px: number }[] = []
    const cam = camera.position
    const projectCandidate = (i: number) => {
      if (!visible[i]) return
      const f = snapshot.files[i]
      if (!f) return
      const top = heights[i] + 0.4
      scratch.set(f.position.x, top, f.position.z).project(camera)
      if (scratch.z > 1 || scratch.x < -1.05 || scratch.x > 1.05 || scratch.y < -1.05 || scratch.y > 1.1) return
      const dx = f.position.x - cam.x
      const dy = top - cam.y
      const dz = f.position.z - cam.z
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1
      scored.push({
        index: i,
        district: f.district,
        score: ((heights[i] + 1) * fileWeights[i]) / dist,
        x: (scratch.x * 0.5 + 0.5) * size.width,
        y: (-scratch.y * 0.5 + 0.5) * size.height,
        px: (getBuildingWidth(f) * pixelsPerUnit) / dist,
      })
    }

    for (let k = 0; k < candidateIndices.length; k++) {
      projectCandidate(candidateIndices[k])
    }
    if (selectedIndex !== null && !candidateSet.has(selectedIndex)) {
      projectCandidate(selectedIndex)
    }
    if (hoveredIndex !== null && hoveredIndex !== selectedIndex && !candidateSet.has(hoveredIndex)) {
      projectCandidate(hoveredIndex)
    }
    scored.sort((a, b) => b.score - a.score)

    const outFiles: ProjectedFileLabel[] = []
    const claimedIndices = new Set<number>()
    const claim = (s: { index: number; x: number; y: number }, force: boolean) => {
      const half = (labels[s.index].length * LABEL_CHAR_PX + LABEL_CHROME_PX) / 2 + LABEL_GAP_PX
      const box = { x0: s.x - half, x1: s.x + half, y0: s.y - LABEL_HEIGHT_PX - LABEL_GAP_PX, y1: s.y + LABEL_GAP_PX }
      const offscreen = box.x0 < 4 || box.x1 > size.width - 4 || box.y0 < TOOLBAR_CLEARANCE_PX || box.y1 > size.height - 4
      if (!force && (offscreen || placed.some((b) => box.x0 < b.x1 && box.x1 > b.x0 && box.y0 < b.y1 && box.y1 > b.y0))) return false
      placed.push(box)
      claimedIndices.add(s.index)
      outFiles.push({
        index: s.index,
        fileName: fileNames[s.index],
        label: labels[s.index],
        path: snapshot.files[s.index].path,
        selected: s.index === selectedIndex,
        hovered: s.index === hoveredIndex,
        at: roofOf(s.index),
      })
      return true
    }

    // The selected file and the files of a commit were asked for, so they come before everything else.
    const selected = scored.find((c) => c.index === selectedIndex)
    if (selected) claim(selected, true)
    if (highlightedFiles.size > 0) {
      for (const s of scored) {
        if (outFiles.length >= MAX_VISIBLE_LABELS) break
        if (!claimedIndices.has(s.index)) claim(s, false)
      }
    }

    // 2. District waterfront badges, the largest first. Landmark labels avoid them.
    for (const db of districtAnchors) {
      const distance = scratch.set(db.x, db.y, db.z).distanceTo(cam)
      if (db.size * pixelsPerUnit < MIN_DISTRICT_PX * distance) continue
      scratch.set(db.x, db.y, db.z).project(camera)
      if (scratch.z > 1 || scratch.x < -0.98 || scratch.x > 0.98 || scratch.y < -0.98 || scratch.y > 0.98) continue
      const sx = (scratch.x * 0.5 + 0.5) * size.width
      const sy = (-scratch.y * 0.5 + 0.5) * size.height
      const halfW = db.estWidthPx * 0.5 + 6
      const halfH = 13
      const box = { x0: sx - halfW, x1: sx + halfW, y0: sy - halfH, y1: sy + halfH }
      const offscreen = box.x0 < 4 || box.x1 > size.width - 4 || box.y0 < TOOLBAR_CLEARANCE_PX || box.y1 > size.height - 4
      if (offscreen) continue
      if (placed.some((b) => box.x0 < b.x1 && box.x1 > b.x0 && box.y0 < b.y1 && box.y1 > b.y0)) continue
      placed.push(box)
      outDistricts.push({
        key: db.key,
        display: db.display,
        color: db.color,
        size: db.lines,
        at: db,
      })
    }

    // 3. Folders, the largest on screen first. The files of a commit need that room; agents stand in front.
    const sized = highlightedFiles.size > 0 ? [] : folderAnchors.map((folder) => ({
      folder,
      px: (folder.size * pixelsPerUnit) / (scratch.set(folder.x, folder.y, folder.z).distanceTo(cam) || 1),
    }))
    sized.sort((a, b) => b.px - a.px)
    for (const { folder, px } of sized) {
      if (px < MIN_FOLDER_PX || outFolders.length >= MAX_FOLDER_LABELS) break
      if (!folder.indices.some((i) => visible[i])) continue
      scratch.set(folder.x, folder.y, folder.z).project(camera)
      if (scratch.z > 1) continue
      const sx = (scratch.x * 0.5 + 0.5) * size.width
      const sy = (-scratch.y * 0.5 + 0.5) * size.height
      const half = ((folder.name.length + folder.lines.length) * 6.8 + 36) / 2 + 6
      const box = { x0: sx - half, x1: sx + half, y0: sy - 30, y1: sy + 6 }
      if (box.x0 < 4 || box.x1 > size.width - 4 || box.y0 < TOOLBAR_CLEARANCE_PX || box.y1 > size.height - 4) continue
      if (placed.some((b) => box.x0 < b.x1 && box.x1 > b.x0 && box.y0 < b.y1 && box.y1 > b.y0)) continue
      placed.push(box)
      outFolders.push({ key: folder.key, name: folder.name, color: folder.color, size: folder.lines, at: folder })
    }

    // 4. The landmarks close enough to tell apart: one per district, then the best of the rest
    const seenDistricts = new Set<string>()
    for (const s of scored) {
      if (outFiles.length >= MAX_VISIBLE_LABELS) break
      if (s.px < MIN_BUILDING_PX || seenDistricts.has(s.district) || claimedIndices.has(s.index)) continue
      if (claim(s, false)) seenDistricts.add(s.district)
    }
    for (const s of scored) {
      if (outFiles.length >= MAX_VISIBLE_LABELS) break
      if (s.px >= MIN_BUILDING_PX && !claimedIndices.has(s.index)) claim(s, false)
    }

    const show = (frame: LabelProjectionFrame) => {
      if (layoutChanged || !sameLabels(frame, channel.getLatest())) channel.emit(frame)
    }
    baseFrameRef.current = { districts: outDistricts, folders: outFolders, files: outFiles }

    if (hoveredIndex !== null && !claimedIndices.has(hoveredIndex)) {
      const s = scored.find((c) => c.index === hoveredIndex)
      if (s) {
        const withHovered = [
          ...outFiles,
          {
            index: s.index,
            fileName: fileNames[s.index],
            label: labels[s.index],
            path: snapshot.files[s.index].path,
            selected: s.index === selectedIndex,
            hovered: true,
            at: roofOf(s.index),
          },
        ]
        show({ ...baseFrameRef.current, files: withHovered })
        return
      }
    }

    show(baseFrameRef.current)
  })

  return null
}

/**
 * Pure React 2D overlay sitting above the WebGL canvas. Renders projected district
 * waterfront badges and code landmark file tags with zero nested React roots.
 */
export function CityLabelsOverlay({ channel, sessions }: { channel: LabelProjectionChannel; sessions: AgentSession[] }) {
  const [frame, setFrame] = useState<LabelProjectionFrame>(() => channel.getLatest())
  useEffect(() => {
    setFrame(channel.getLatest())
    return channel.subscribe(setFrame)
  }, [channel])
  const isLight = useResolvedTheme() === "light"
  const agentMode = useCityStore((s) => s.agentMode)
  const hiddenAgentIds = useCityStore((s) => s.hiddenAgentIds)
  const selectedSessionId = useCityStore((s) => s.selectedAgentSessionId)
  const cursor = useCityStore((s) => s.agentTrailCursor)
  const inWork = useMemo(
    () => new Set(agentMode ? filesInWork(sessions, { hiddenAgentIds, selectedSessionId, cursor }) : []),
    [agentMode, sessions, hiddenAgentIds, selectedSessionId, cursor],
  )
  // The card at the pointer names this file already
  const pointedAt = useCityStore((s) => s.hoveredFile)
  const highlightedFiles = useCityStore((s) => s.highlightedFiles)
  const byFolder = useCityStore((s) => s.layoutMode === "folder")
  const byGroup = useCityStore((s) => s.visualizationMode === "dependencies")

  return (
    <div className="pointer-events-none absolute inset-0 z-10 overflow-hidden select-none">
      {frame.districts.map((db) => (
        <Pinned
          key={`dist:${db.key}`}
          pins={channel.pins}
          at={db.at}
          offset="translate(-50%, -50%)"
          className="absolute left-0 top-0 flex items-center gap-1.5 whitespace-nowrap rounded-md border px-2 py-0.5 text-[11px] font-semibold leading-none tracking-[-0.01em]"
          style={{
            backgroundColor: isLight ? "rgba(255, 255, 255, 0.94)" : "rgba(10, 14, 22, 0.84)",
            borderColor: isLight ? "rgba(15, 23, 42, 0.24)" : "rgba(255, 255, 255, 0.15)",
            color: isLight ? "#0f172a" : "#f1f5f9",
          }}
        >
          {byFolder && <svg
            viewBox="0 0 16 16"
            className="size-3 shrink-0"
            fill={isLight ? "#eab308" : "#f5b82e"}
            aria-hidden="true"
          >
            <path d="M1.75 2.5A1.25 1.25 0 0 0 .5 3.75v8.5c0 .69.56 1.25 1.25 1.25h12.5c.69 0 1.25-.56 1.25-1.25v-6.5c0-.69-.56-1.25-1.25-1.25H7.64l-1.2-1.5A1.25 1.25 0 0 0 5.46 2.5H1.75Z" />
          </svg>}
          {db.display}
          <span className="font-normal tabular-nums opacity-65">{db.size}</span>
        </Pinned>
      ))}

      {frame.folders.map((folder) => (
        <Pinned
          key={`folder:${folder.key}`}
          pins={channel.pins}
          at={folder.at}
          offset="translate(-50%, -100%)"
          className="absolute left-0 top-0 flex items-center gap-1.5 whitespace-nowrap rounded-md bg-[color-mix(in_srgb,var(--bg-deep)_84%,transparent)] px-1.5 py-1 text-[11.5px] font-medium leading-none text-(--cream) ring-1 ring-[color-mix(in_srgb,var(--cream)_12%,transparent)]"
        >
          <span className="size-2 shrink-0 rounded-[3px]" style={{ backgroundColor: byGroup ? folder.color : "var(--dim)" }} aria-hidden="true" />
          {folder.name}
          <span className="font-normal tabular-nums opacity-65">{folder.size}</span>
        </Pinned>
      ))}

      {frame.files.filter((fl) => fl.selected || fl.path !== pointedAt).map((fl) => (
        <Pinned
          key={`file:${fl.index}`}
          pins={channel.pins}
          at={fl.at}
          // An agent stands on the roof, and its step number is right below that
          offset={`translate(-50%, ${inWork.has(fl.path) ? "38px" : fl.selected ? "calc(-100% - 6px)" : "calc(-100% - 4px)"})`}
          className={`absolute left-0 top-0 flex w-max items-center gap-1.5 whitespace-nowrap rounded-full py-1 pl-1.5 pr-2.5 text-[12px] font-medium leading-none cc-overlay-in transition-colors ${
            fl.selected
              ? `cc-label-selected z-20 shadow-[0_2px_10px_rgba(0,0,0,0.5)] ${inWork.has(fl.path) ? "" : "cc-label-pointer"}`
              : fl.hovered || highlightedFiles.has(fl.path)
                ? "z-20 bg-(--cream) text-(--bg-deep) shadow-[0_2px_10px_rgba(0,0,0,0.5)]"
                : "bg-[color-mix(in_srgb,var(--bg-deep)_74%,transparent)] text-(--cream-dark) ring-1 ring-[color-mix(in_srgb,var(--cream)_12%,transparent)]"
          }`}
          title={fl.path}
        >
          <FileIcon name={fl.fileName} className="!size-3.5" />
          {fl.label}
        </Pinned>
      ))}
    </div>
  )
}
