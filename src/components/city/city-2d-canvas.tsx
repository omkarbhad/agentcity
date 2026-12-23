"use client"

import { memo, useCallback, useMemo, useRef } from "react"
import {
  ReactFlow,
  Background,
  BaseEdge,
  Controls,
  MarkerType,
  Handle,
  Position,
  useInternalNode,
  type Node,
  type Edge,
  type EdgeProps,
  type InternalNode,
  type NodeProps,
  type ReactFlowInstance,
} from "@xyflow/react"
import * as THREE from "three"
import "@xyflow/react/dist/style.css"

import { cn } from "@codecity/ui/lib/utils"
import type { CitySnapshot, FileData } from "@/lib/types/city"
import { isPathHidden, useCityStore } from "./use-city-store"
import { getBuildingColor } from "@/lib/visualization/color-utils"
import { squarify, type Rect } from "@/lib/visualization/treemap"
import { buildFolderColorMap, getFolderAreas, getInternalFolderKey } from "@/lib/district-colors"
import { shortFolderNames } from "@/lib/folder-names"
import { INCOMING_COLOR, LIGHT_THEME, OUTGOING_COLOR, UNKNOWN_COLOR, usePalette } from "@/lib/theme"
import { resolveAgentMeta, useAgentActivity } from "./use-agent-activity"
import { AgentMarkers } from "./agent-markers"
import { TileLayer, tileAt, type MapTile } from "./city-2d-tiles"
import { showsStepNumbers } from "@/lib/visualization/agent-hops"
import {
  build2DTrailEdges,
  buildAgentHops,
  buildAgentTrailKey,
  buildNodeAgentBadges,
  buildNodeBadgesKey,
  DEFAULT_MAX_AGENT_HOPS,
  type NodeAgentBadge,
} from "@/lib/visualization/agent-2d-trails"

/** Leaves room for the floating toolbar at the top of the canvas. */
const FIT_VIEW = { padding: { top: "68px", right: "56px", bottom: "24px", left: "56px" }, maxZoom: 2 } as const
/** Width / height of the map; matches a landscape canvas. */
const MAP_ASPECT = 1.5
/** Map area per file, so tiles stay a usable size in small and large repositories. */
const AREA_PER_FILE = 3600
const MIN_MAP_WIDTH = 1100
/** At the overview zoom the whole map is about this many screen pixels wide. */
const OVERVIEW_WIDTH = 1100
/** Label sizes in overview pixels. */
const DISTRICT_HEADER = 24
const PART_HEADER = 21
const FOLDER_HEADER = 18
/** Lines drawn each way for the selected file; a header can be included by thousands. */
const MAX_LINES = 40

/**
 * Folder colours are picked to stand out as 3D towers; over a full flat map they
 * glare. Keep the hue, so a folder still matches its 3D colour, and calm the rest.
 */
function calmTile(color: THREE.Color, isLight: boolean) {
  const { h, s, l } = color.getHSL({ h: 0, s: 0, l: 0 }, THREE.SRGBColorSpace)
  // Dark and pale palette tiers stay a step apart inside a narrow lightness band.
  const tone = Math.max(0, Math.min(1, (l - 0.25) / 0.55))
  color.setHSL(h, Math.min(s, isLight ? 0.62 : 0.42), isLight ? 0.7 + tone * 0.14 : 0.32 + tone * 0.18, THREE.SRGBColorSpace)
}

const EMPTY_NODE_BADGES = new Map<string, NodeAgentBadge[]>()

/** An element over a tile, for what paint cannot do: hold the end of a line, or an agent's badge. */
interface FileNodeData extends Record<string, unknown> {
  agentBadges?: NodeAgentBadge[]
}

interface DistrictNodeData extends Record<string, unknown> {
  label: string
  color: string
  fileCount: number
  /** Header height in map units. */
  header: number
  /** A folder inside a district. */
  nested: boolean
  showCount: boolean
}

const FileNode = memo(function FileNode({ data }: NodeProps<Node<FileNodeData>>) {
  const badges = data.agentBadges
  const primaryBadge = badges && badges.length > 0 ? badges[0] : null
  const hasActive = badges ? badges.some((b) => b.active) : false
  const hasEdited = badges ? badges.some((b) => b.edited) : false
  const visibleBadges = badges ? badges.slice(0, 3) : null
  const overflowCount = badges && badges.length > 3 ? badges.length - 3 : 0

  const agentClass = hasActive ? "city2d-node-agent-active" : hasEdited ? "city2d-node-agent-edited" : ""

  return (
    <div
      className={cn("city2d-node", agentClass)}
      style={primaryBadge ? { ["--agent-color" as string]: primaryBadge.color } : undefined}
    >
      {/* Invisible edge anchors: IDs allow explicit source/target picking */}
      <Handle id="t" type="target" position={Position.Top} className="city2d-handle" isConnectable={false} />
      <Handle id="s" type="source" position={Position.Bottom} className="city2d-handle" isConnectable={false} />
      {visibleBadges && visibleBadges.length > 0 && (
        <div className="city2d-agent-badges">
          {visibleBadges.map((b) => {
            const flags: string[] = []
            if (b.active) flags.push("active")
            if (b.edited) flags.push("edited")
            else flags.push("read")
            if (b.uncommitted) flags.push("uncommitted")
            return (
              <span
                key={`${b.name}:${b.color}`}
                className={
                  b.active
                    ? "city2d-agent-dot city2d-agent-dot-active"
                    : b.edited
                      ? "city2d-agent-dot city2d-agent-dot-edited"
                      : "city2d-agent-dot"
                }
                style={{
                  background: b.color,
                  ["--agent-dot-color" as string]: b.color,
                }}
                title={`${b.name} (${flags.join(", ")})`}
              />
            )
          })}
          {overflowCount > 0 && (
            <span className="city2d-agent-more">+{overflowCount}</span>
          )}
        </div>
      )}
    </div>
  )
})

const DistrictNode = memo(function DistrictNode({ data }: NodeProps<Node<DistrictNodeData>>) {
  return (
    <div className={data.nested ? "city2d-folder" : undefined}>
      <div className="city2d-district-header" style={{ height: data.header, fontSize: data.header * 0.54 }}>
        {!data.nested && data.showCount && <span className="city2d-district-dot" style={{ background: data.color }} />}
        <span className="city2d-district-name" title={data.label}>{data.label}</span>
        {data.showCount && <span className="city2d-district-count">{data.fileCount}</span>}
      </div>
    </div>
  )
})

const middle = (node: InternalNode) => ({
  x: node.internals.positionAbsolute.x + (node.measured.width ?? 0) / 2,
  y: node.internals.positionAbsolute.y + (node.measured.height ?? 0) / 2,
})

/** A step of an agent's trail: the arc its mascot jumps from tile to tile. The way back runs higher. */
function HopEdge({ source, target, style, markerEnd, label, labelStyle, labelBgStyle, labelBgPadding, labelBgBorderRadius }: EdgeProps) {
  const from = useInternalNode(source)
  const to = useInternalNode(target)
  if (!from || !to) return null
  const a = middle(from)
  const b = middle(to)
  const lift = Math.hypot(b.x - a.x, b.y - a.y) * (source < target ? 0.14 : 0.22)
  const x = (a.x + b.x) / 2
  const y = (a.y + b.y) / 2 - lift
  return (
    <BaseEdge
      path={`M${a.x} ${a.y}Q${x} ${y - lift} ${b.x} ${b.y}`}
      labelX={x}
      labelY={y}
      {...{ style, markerEnd, label, labelStyle, labelBgStyle, labelBgPadding, labelBgBorderRadius }}
    />
  )
}

const nodeTypes = { file: FileNode, district: DistrictNode }
const edgeTypes = { hop: HopEdge }

interface Props {
  snapshot: CitySnapshot
}

export function City2DCanvas({ snapshot }: Props) {
  const palette = usePalette()
  const isLight = palette === LIGHT_THEME
  const visualizationMode = useCityStore((s) => s.visualizationMode)
  const hiddenPaths = useCityStore((s) => s.hiddenPaths)
  const selectedFile = useCityStore((s) => s.selectedFile)
  const highlightedFiles = useCityStore((s) => s.highlightedFiles)
  const selectFile = useCityStore((s) => s.selectFile)
  const openCodeViewer = useCityStore((s) => s.openCodeViewer)
  const hoverFile = useCityStore((s) => s.hoverFile)
  const agentMode = useCityStore((s) => s.agentMode)
  const showAgentTrails = useCityStore((s) => s.showAgentTrails)
  const agentTrailIncludeReads = useCityStore((s) => s.agentTrailIncludeReads)
  const selectedAgentSessionId = useCityStore((s) => s.selectedAgentSessionId)
  const hiddenAgentIds = useCityStore((s) => s.hiddenAgentIds)
  const agentTrailCursor = useCityStore((s) => s.agentTrailCursor)
  const { sessions, uncommitted, profiles } = useAgentActivity()

  // Build O(1) path → index lookup
  const pathIndex = useMemo(() => {
    const m = new Map<string, number>()
    for (let i = 0; i < snapshot.files.length; i++) m.set(snapshot.files[i].path, i)
    return m
  }, [snapshot.files])

  // The colours of the 3D city, so a folder reads the same in both views.
  const folderColorMap = useMemo(() => buildFolderColorMap(snapshot), [snapshot])
  const areaOf = useMemo(() => getFolderAreas(snapshot), [snapshot])

  // Pass 1: filter, group and lay out (independent of visualizationMode). The map is a
  // treemap: district > part of the project > folder > file, and a tile's area grows with its lines.
  const layoutState = useMemo(() => {
    interface Tile { file: FileData; label: string; value: number }
    interface Folder { key: string; tiles: Tile[]; value: number }

    const districts = new Map<string, Map<string, Folder>>()
    let fileTotal = 0
    for (const file of snapshot.files) {
      if (isPathHidden(file.path, hiddenPaths)) continue

      let folders = districts.get(file.district)
      if (!folders) districts.set(file.district, (folders = new Map()))
      const key = getInternalFolderKey(file)
      let folder = folders.get(key)
      if (!folder) folders.set(key, (folder = { key, tiles: [], value: 0 }))
      // Damped, so one generated file cannot take the map and short files stay clickable.
      const value = Math.pow(Math.max(1, file.lines), 0.6) + 6
      folder.tiles.push({ file, label: file.path.slice(file.path.lastIndexOf("/") + 1), value })
      folder.value += value
      fileTotal++
    }

    const mapWidth = Math.max(MIN_MAP_WIDTH, Math.sqrt(fileTotal * AREA_PER_FILE * MAP_ASPECT))
    const unit = mapWidth / OVERVIEW_WIDTH
    const inset = (rect: Rect, by: number, top = by): Rect => ({
      x: rect.x + by,
      y: rect.y + top,
      w: Math.max(0, rect.w - by * 2),
      h: Math.max(0, rect.h - by - top),
    })
    const byValue = (a: { value: number }, b: { value: number }) => b.value - a.value
    const total = (items: { value: number }[]) => items.reduce((sum, item) => sum + item.value, 0)

    interface Group { id: string; label: string; color: string; rect: Rect; header: number; fileCount: number; nested: boolean }
    const groups: Group[] = []
    const files: { file: FileData; label: string; rect: Rect }[] = []

    const sortedDistricts = [...districts]
      .map(([name, folders]) => {
        // Folders of one part share a colour, so they share a block of the map too
        const parts = new Map<string, Folder[]>()
        for (const folder of [...folders.values()].sort(byValue)) {
          const area = areaOf.get(folder.key)!
          const part = parts.get(area)
          if (part) part.push(folder)
          else parts.set(area, [folder])
        }
        const list = [...parts.values()].map((part) => ({ folders: part, value: total(part) })).sort(byValue)
        return { name, parts: list, value: total(list) }
      })
      .sort((a, b) => byValue(a, b) || a.name.localeCompare(b.name))
    const districtRects = squarify(
      sortedDistricts.map((d) => d.value),
      { x: 0, y: 0, w: mapWidth, h: mapWidth / MAP_ASPECT },
    )

    sortedDistricts.forEach((district, di) => {
      const folders = district.parts.flatMap((part) => part.folders)
      const rect = inset(districtRects[di], 3 * unit)
      const header = rect.w > 50 * unit && rect.h > 60 * unit ? DISTRICT_HEADER * unit : 0
      groups.push({
        id: `district:${district.name}`,
        label: district.name,
        color: (district.parts.length === 1 && folderColorMap.get(folders[0].key)) || UNKNOWN_COLOR,
        rect,
        header,
        fileCount: folders.reduce((sum, f) => sum + f.tiles.length, 0),
        nested: false,
      })

      const names = shortFolderNames(folders.map((f) => f.key))
      const partRects = squarify(district.parts.map((part) => part.value), inset(rect, 2 * unit, header + 2 * unit))
      const folderRects = district.parts.flatMap((part, pi) => {
        // "drivers/net" inside "drivers": a part big enough to look for gets its name on the map.
        const partRect = inset(partRects[pi], unit)
        const area = areaOf.get(part.folders[0].key)!
        const named = part.folders.length > 1 && area !== district.name && partRect.w > 70 * unit && partRect.h > 60 * unit
        const partHeader = named ? PART_HEADER * unit : 0
        if (named) {
          groups.push({
            id: `part:${district.name}::${area}`,
            label: area.startsWith(`${district.name}/`) ? area.slice(district.name.length + 1) : area,
            color: folderColorMap.get(part.folders[0].key) ?? UNKNOWN_COLOR,
            rect: partRect,
            header: partHeader,
            fileCount: part.folders.reduce((sum, f) => sum + f.tiles.length, 0),
            nested: true,
          })
        }
        return squarify(part.folders.map((f) => f.value), inset(partRect, 0, partHeader))
      })
      folders.forEach((folder, fi) => {
        const folderRect = inset(folderRects[fi], unit)
        const named = folders.length > 1 && folderRect.w > 70 * unit && folderRect.h > 48 * unit
        const folderHeader = named ? FOLDER_HEADER * unit : 0
        if (named) {
          groups.push({
            id: `folder:${district.name}::${folder.key}`,
            label: names.get(folder.key)!,
            color: folderColorMap.get(folder.key) ?? UNKNOWN_COLOR,
            rect: folderRect,
            header: folderHeader,
            fileCount: folder.tiles.length,
            nested: true,
          })
        }
        folder.tiles.sort((a, b) => byValue(a, b) || a.file.path.localeCompare(b.file.path))
        const tileRects = squarify(folder.tiles.map((t) => t.value), inset(folderRect, 0, folderHeader))
        folder.tiles.forEach((tile, ti) => {
          files.push({ file: tile.file, label: tile.label, rect: inset(tileRects[ti], 0.5 * unit) })
        })
      })
    })

    return { groups, files, unit }
  }, [snapshot.files, hiddenPaths, areaOf, folderColorMap])

  /** The middle of every visible tile, in map units. */
  const tileCenters = useMemo(
    () => new Map(layoutState.files.map(({ file, rect }) => [file.path, { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 }])),
    [layoutState],
  )

  const flowRef = useRef<ReactFlowInstance<Node<FileNodeData> | Node<DistrictNodeData>> | null>(null)
  const locateTile = useCallback(
    (path: string) => {
      const center = tileCenters.get(path)
      if (!center || !flowRef.current) return null
      const { x, y, zoom } = flowRef.current.getViewport()
      return { x: center.x * zoom + x, y: center.y * zoom + y }
    },
    [tileCenters],
  )

  // Deterministic keys ignore `idleSeconds` so periodic polls never churn nodes or edges.
  const trailKey =
    agentMode && showAgentTrails
      ? buildAgentTrailKey(sessions, {
          selectedSessionId: selectedAgentSessionId,
          hiddenAgentIds,
          includeReads: agentTrailIncludeReads,
          cursor: agentTrailCursor,
          maxHops: DEFAULT_MAX_AGENT_HOPS,
        })
      : ""
  const badgesKey = agentMode
    ? buildNodeBadgesKey(sessions, uncommitted, hiddenAgentIds)
    : ""
  const profilesKey = agentMode
    ? profiles.map((p) => `${p.id}:${p.name}:${p.color}`).join("|")
    : ""

  const latestAgentInputsRef = useRef({
    sessions,
    uncommitted,
    profiles,
    selectedAgentSessionId,
    hiddenAgentIds,
    agentTrailIncludeReads,
    agentTrailCursor,
  })
  latestAgentInputsRef.current = {
    sessions,
    uncommitted,
    profiles,
    selectedAgentSessionId,
    hiddenAgentIds,
    agentTrailIncludeReads,
    agentTrailCursor,
  }

  const nodeBadges = useMemo(() => {
    if (!agentMode || !badgesKey) return EMPTY_NODE_BADGES
    const {
      sessions: curSessions,
      uncommitted: curUncommitted,
      profiles: curProfiles,
      hiddenAgentIds: curHidden,
    } = latestAgentInputsRef.current
    return buildNodeAgentBadges(
      curSessions,
      curUncommitted,
      curHidden,
      (agentId) => resolveAgentMeta(agentId, curProfiles).color,
      (agentId) => resolveAgentMeta(agentId, curProfiles).name,
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentMode, badgesKey, profilesKey])

  // Pass 2: headings as elements, tiles as paint
  const headings = useMemo(() => {
    const out: Node<DistrictNodeData>[] = []

    for (const { id, label, color, rect, header, fileCount, nested } of layoutState.groups) {
      out.push({
        id,
        type: "district",
        position: { x: rect.x, y: rect.y },
        data: { label, color, fileCount, header, nested, showCount: rect.w > 100 * layoutState.unit },
        style: { width: rect.w, height: rect.h },
        width: rect.w,
        height: rect.h,
        measured: { width: rect.w, height: rect.h },
        draggable: false,
        selectable: false,
      })
    }
    return out
  }, [layoutState])

  const tiles = useMemo<MapTile[]>(() => {
    const color = new THREE.Color()
    return layoutState.files.map(({ file, label, rect }) => {
      getBuildingColor(file, visualizationMode, folderColorMap.get(getInternalFolderKey(file)) ?? UNKNOWN_COLOR, undefined, color)
      if (visualizationMode === "dependencies") calmTile(color, isLight)
      // Linear luminance; 0.18 is where black and white text contrast equally.
      const ink = 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b > 0.18 ? "#0a0a0a" : "#ffffff"
      return { path: file.path, label, rect, color: `#${color.getHexString()}`, ink }
    })
  }, [layoutState, visualizationMode, folderColorMap, isLight])

  const panels = useMemo(() => layoutState.groups.filter((group) => !group.nested), [layoutState])

  const tileUnder = useCallback(
    (e: React.MouseEvent) => {
      const flow = flowRef.current
      if (!flow || (e.target as HTMLElement).closest(".react-flow__controls")) return null
      const { x, y } = flow.screenToFlowPosition({ x: e.clientX, y: e.clientY })
      return tileAt(tiles, x, y)?.path ?? null
    },
    [tiles],
  )

  const handleClick = useCallback(
    (e: React.MouseEvent) => {
      const path = tileUnder(e)
      selectFile(path, path ? (pathIndex.get(path) ?? null) : null)
    },
    [tileUnder, pathIndex, selectFile],
  )

  const handleDoubleClick = useCallback(
    (e: React.MouseEvent) => {
      const path = tileUnder(e)
      if (path) openCodeViewer(path)
    },
    [tileUnder, openCodeViewer],
  )

  const containerRef = useRef<HTMLDivElement | null>(null)
  const lastHoverPath = useRef<string | null>(null)
  const handleMouseMove = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const path = tileUnder(e)
      if (path === lastHoverPath.current) return
      lastHoverPath.current = path
      containerRef.current?.classList.toggle("city2d-over-tile", path !== null)
      hoverFile(path, path ? (pathIndex.get(path) ?? null) : null)
    },
    [tileUnder, hoverFile, pathIndex],
  )
  const handleMouseLeave = useCallback(() => {
    if (lastHoverPath.current !== null) {
      lastHoverPath.current = null
      hoverFile(null, null)
    }
  }, [hoverFile])

  // Edges only for the selected file: outgoing imports + incoming importedBy.
  // Skip when nothing is selected: keeps the canvas clean and avoids per-frame edge work.
  const selectionEdges = useMemo<Edge[]>(() => {
    if (!selectedFile) return []
    const idx = pathIndex.get(selectedFile)
    if (idx === undefined) return []
    const file = snapshot.files[idx]

    const result: Edge[] = []
    const visible = (path: string) => {
      const i = pathIndex.get(path)
      if (i === undefined) return false
      return !isPathHidden(path, hiddenPaths)
    }
    // A file that imports itself, or a path listed twice, would give React Flow
    // two edges with one id.
    const seen = new Set<string>()
    const add = (edge: Edge) => {
      if (edge.source === edge.target || seen.has(edge.id)) return
      seen.add(edge.id)
      result.push(edge)
    }


    for (const target of file.imports.filter(visible).slice(0, MAX_LINES)) {
      add({
        id: `e:${file.path}->${target}`,
        source: file.path,
        target,
        type: "smoothstep",
        sourceHandle: "s",
        targetHandle: "t",
        animated: true,
        className: "city2d-edge city2d-edge-out",
        style: { stroke: OUTGOING_COLOR, strokeWidth: 2.5 },
        markerEnd: { type: MarkerType.ArrowClosed, color: OUTGOING_COLOR, width: 16, height: 16 },
        zIndex: 1000,
      })
    }
    for (const source of file.importedBy.filter(visible).slice(0, MAX_LINES)) {
      add({
        id: `e:${source}->${file.path}`,
        source,
        target: file.path,
        type: "smoothstep",
        sourceHandle: "s",
        targetHandle: "t",
        animated: true,
        className: "city2d-edge city2d-edge-in",
        style: { stroke: INCOMING_COLOR, strokeWidth: 2.5 },
        markerEnd: { type: MarkerType.ArrowClosed, color: INCOMING_COLOR, width: 16, height: 16 },
        zIndex: 1000,
      })
    }
    return result
  }, [selectedFile, pathIndex, snapshot.files, hiddenPaths])

  // Agent trail edges live in their own memo independent of `selectedFile` so
  // trails render even when no file is selected, and ignore idleSeconds polls.
  const agentTrailEdges = useMemo<Edge[]>(() => {
    if (!agentMode || !showAgentTrails || !trailKey) return []
    const {
      sessions: curSessions,
      profiles: curProfiles,
      selectedAgentSessionId: curSelected,
      hiddenAgentIds: curHidden,
      agentTrailIncludeReads: curReads,
      agentTrailCursor: curCursor,
    } = latestAgentInputsRef.current

    const { hops } = buildAgentHops(curSessions, {
      selectedSessionId: curSelected,
      hiddenAgentIds: curHidden,
      includeReads: curReads,
      cursor: curCursor,
      maxHops: DEFAULT_MAX_AGENT_HOPS,
    })

    return build2DTrailEdges(
      hops,
      tileCenters,
      (agentId) => resolveAgentMeta(agentId, curProfiles).color,
      showsStepNumbers({ cursor: curCursor, selectedSessionId: curSelected }),
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentMode, showAgentTrails, trailKey, profilesKey, tileCenters])

  const edges = useMemo<Edge[]>(
    () => (agentTrailEdges.length === 0 ? selectionEdges : [...selectionEdges, ...agentTrailEdges]),
    [selectionEdges, agentTrailEdges],
  )

  // Elements only for the tiles that a line ends on or an agent marked
  const nodes = useMemo<Array<Node<FileNodeData> | Node<DistrictNodeData>>>(() => {
    const paths = new Set(edges.flatMap((edge) => [edge.source, edge.target]))
    for (const path of nodeBadges.keys()) paths.add(path)
    if (paths.size === 0) return headings
    const anchors: Node<FileNodeData>[] = []
    for (const { file, rect } of layoutState.files) {
      if (!paths.has(file.path)) continue
      anchors.push({
        id: file.path,
        type: "file",
        position: { x: rect.x, y: rect.y },
        data: { agentBadges: nodeBadges.get(file.path) },
        width: rect.w,
        height: rect.h,
        measured: { width: rect.w, height: rect.h },
        draggable: false,
        selectable: false,
      })
    }
    return [...headings, ...anchors]
  }, [headings, layoutState, edges, nodeBadges])

  // The selected file and everything it is linked to stay bright, as in the 3D city
  const bright = useMemo(() => {
    const index = selectedFile ? pathIndex.get(selectedFile) : undefined
    if (index === undefined && highlightedFiles.size === 0) return null
    const file = index === undefined ? null : snapshot.files[index]
    return new Set([...highlightedFiles, ...(file ? [file.path, ...file.imports, ...file.importedBy] : [])])
  }, [selectedFile, highlightedFiles, pathIndex, snapshot.files])

  return (
    <div
      ref={containerRef}
      className="city2d absolute inset-0 bg-(--bg-deep)"
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
      onDoubleClick={handleDoubleClick}
    >
      <style>{CITY2D_STYLES}</style>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onInit={(instance) => {
          flowRef.current = instance
        }}
        onPaneClick={handleClick}
        fitView
        fitViewOptions={FIT_VIEW}
        onlyRenderVisibleElements
        // The whole map has to fit the window, however large it is
        minZoom={Math.min(0.05, 0.5 / layoutState.unit)}
        maxZoom={4}
        proOptions={{ hideAttribution: true }}
        nodesDraggable={false}
        nodesConnectable={false}
        panOnScroll
        panOnDrag
        selectionOnDrag={false}
        zoomOnDoubleClick={false}
        colorMode={isLight ? "light" : "dark"}
      >
        <Background color={palette.border} gap={32} size={1} />
        <TileLayer tiles={tiles} panels={panels} bright={bright} />
        <Controls position="bottom-right" showInteractive={false} />
      </ReactFlow>
      {agentMode && (
        <AgentMarkers sessions={sessions} profiles={profiles} places={tileCenters} locate={locateTile} />
      )}
    </div>
  )
}

const CITY2D_STYLES = `
/* Same canvas ground as the 3D and network views. */
.city2d .react-flow { --xy-background-color: var(--bg-deep); }
/* The painted map lies under the headings and lines */
.city2d-tiles { position: absolute; inset: 0; z-index: 0; overflow: hidden; pointer-events: none; }
.city2d-tiles canvas { width: 100%; height: 100%; font-family: var(--font-display); }
.city2d-outline { position: absolute; top: 0; left: 0; border-radius: 3px; }
.city2d-outline-hover { outline: 2px solid var(--cream); }
.city2d-outline-selected { outline: 2px solid var(--cream); }
.city2d-over-tile .react-flow__pane { cursor: pointer; }
.city2d-node { position: relative; width: 100%; height: 100%; border-radius: 3px; }
.city2d-node-agent-active {
  outline: 2px solid var(--agent-color);
  box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.35);
}
.city2d-node-agent-edited {
  box-shadow: inset 0 0 0 1.5px var(--agent-color);
}
.city2d-agent-badges {
  position: absolute;
  top: 3px;
  right: 3px;
  display: flex;
  align-items: center;
  gap: 2px;
  pointer-events: none;
  z-index: 2;
}
.city2d-agent-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  border: 1px solid var(--bg-deep);
  flex-shrink: 0;
}
.city2d-agent-dot-edited {
  width: 7px;
  height: 7px;
}
.city2d-agent-dot-active {
  width: 7px;
  height: 7px;
  animation: city2d-agent-pulse 1.6s ease-out infinite;
}
.city2d-agent-more {
  padding: 0 2px;
  border-radius: 999px;
  background: var(--bg-card);
  border: 1px solid var(--border-pixel);
  font-family: var(--font-display);
  font-size: 7px;
  font-weight: 600;
  line-height: 1.2;
  color: var(--cream);
}
@keyframes city2d-agent-pulse {
  0% { box-shadow: 0 0 0 0 var(--agent-dot-color); }
  70% { box-shadow: 0 0 0 5px transparent; }
  100% { box-shadow: 0 0 0 0 transparent; }
}
.city2d-folder .city2d-district-header { padding: 0 0.3em; }
.city2d-district-header {
  display: flex;
  align-items: center;
  gap: 0.5em;
  padding: 0 0.5em;
  font-family: var(--font-display);
  font-weight: 600;
  color: var(--cream);
}
.city2d-district-dot {
  width: 0.7em;
  height: 0.7em;
  border-radius: 0.2em;
  flex-shrink: 0;
}
.city2d-district-name {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  text-transform: none;
  letter-spacing: 0;
}
.city2d-district-count {
  font-size: 0.85em;
  font-weight: 500;
  color: var(--muted);
  flex-shrink: 0;
}
.city2d .react-flow__controls {
  border-radius: 14px;
  background-image: var(--glass-float);
  box-shadow: var(--glass-float-shadow);
  overflow: hidden;
}
.city2d .react-flow__controls-button {
  width: 28px;
  height: 28px;
  background: transparent;
  border: none;
  color: var(--cream-dark);
  fill: var(--cream-dark);
}
.city2d .react-flow__controls-button:hover { background: var(--hover); color: var(--cream); fill: var(--cream); }
/* Headings never intercept input */
.react-flow__node-district {
  background: transparent !important;
  border: none !important;
  padding: 0 !important;
  z-index: 0 !important;
  pointer-events: none !important;
}
.react-flow__node-file {
  z-index: 5;
}
/* Handles invisible: only used as edge anchor points */
.city2d-handle {
  width: 1px !important;
  height: 1px !important;
  min-width: 0 !important;
  min-height: 0 !important;
  background: transparent !important;
  border: none !important;
  opacity: 0;
  pointer-events: none;
}
/* The dashes run along the direction of the import, as in the 3D city */
.react-flow__edges {
  z-index: 1000;
  overflow: visible;
}
.city2d-edge .react-flow__edge-path {
  stroke-linecap: round;
  stroke-linejoin: round;
}
.city2d-edge.animated .react-flow__edge-path {
  stroke-dasharray: 8 6;
  animation: city2d-dashflow 0.7s linear infinite;
}
.city2d-agent-edge .react-flow__edge-path { vector-effect: non-scaling-stroke; }
.city2d-agent-edge-read.animated .react-flow__edge-path {
  stroke-dasharray: 6 5;
  animation: city2d-dashflow 0.9s linear infinite;
}
.city2d-edge-in.animated .react-flow__edge-path {
  animation-direction: reverse;
}
@keyframes city2d-dashflow {
  to { stroke-dashoffset: -14; }
}
`
