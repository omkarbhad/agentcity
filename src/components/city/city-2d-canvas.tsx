"use client"

import { memo, useCallback, useMemo, useRef } from "react"
import {
  ReactFlow,
  Background,
  Controls,
  MarkerType,
  Handle,
  Position,
  type Node,
  type Edge,
  type NodeProps,
  type NodeMouseHandler,
} from "@xyflow/react"
import * as THREE from "three"
import "@xyflow/react/dist/style.css"

import type { CitySnapshot, FileData } from "@/lib/types/city"
import { isPathHidden, useCityStore } from "./use-city-store"
import { getExtension } from "./extension-filter"
import { getBuildingColor } from "@/lib/visualization/color-utils"
import { squarify, type Rect } from "@/lib/visualization/treemap"
import { buildIslandFolderColorMap, getInternalFolderKey } from "@/lib/district-colors"
import { INCOMING_COLOR, LIGHT_THEME, OUTGOING_COLOR, UNKNOWN_COLOR, usePalette } from "@/lib/theme"
import { resolveAgentMeta, useAgentActivity } from "./use-agent-activity"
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
const FOLDER_HEADER = 18
const FILE_LABEL = 11
const MIN_FILE_LABEL = 3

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

interface FileNodeData extends Record<string, unknown> {
  color: string
  label: string
  path: string
  /** Label size in map units; 0 when the name does not fit the tile. */
  labelSize: number
  labelColor: string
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

  const nodeClass = hasActive
    ? "city2d-node city2d-node-agent-active"
    : hasEdited
      ? "city2d-node city2d-node-agent-edited"
      : "city2d-node"

  const nodeStyle = primaryBadge
    ? { background: data.color, ["--agent-color" as string]: primaryBadge.color }
    : { background: data.color }

  return (
    <div
      className={nodeClass}
      style={nodeStyle}
      data-path={data.path}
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
      {data.labelSize > 0 && (
        <span className="city2d-node-label" style={{ fontSize: data.labelSize, color: data.labelColor }}>
          {data.label}
        </span>
      )}
    </div>
  )
})

const DistrictNode = memo(function DistrictNode({ data }: NodeProps<Node<DistrictNodeData>>) {
  return (
    <div className={data.nested ? "city2d-district city2d-folder" : "city2d-district"} style={{ ["--district-color" as string]: data.color }}>
      <div className="city2d-district-header" style={{ height: data.header, fontSize: data.header * 0.54 }}>
        {!data.nested && data.showCount && <span className="city2d-district-dot" style={{ background: data.color }} />}
        <span className="city2d-district-name" title={data.label}>{data.label}</span>
        {data.showCount && <span className="city2d-district-count">{data.fileCount}</span>}
      </div>
    </div>
  )
})

const nodeTypes = { file: FileNode, district: DistrictNode }

/** Same rule as the 3D buildings' search: a file matches by path, function or type name. */
function matchesSearch(file: FileData, q: string): boolean {
  if (!q) return true
  return (
    file.path.toLowerCase().includes(q) ||
    file.functions.some((fn) => fn.name.toLowerCase().includes(q)) ||
    file.types.some((t) => t.name.toLowerCase().includes(q))
  )
}

interface Props {
  snapshot: CitySnapshot
}

export function City2DCanvas({ snapshot }: Props) {
  const palette = usePalette()
  const isLight = palette === LIGHT_THEME
  const visualizationMode = useCityStore((s) => s.visualizationMode)
  const hiddenPaths = useCityStore((s) => s.hiddenPaths)
  const hiddenExtensions = useCityStore((s) => s.hiddenExtensions)
  const searchQuery = useCityStore((s) => s.searchQuery)
  const search = searchQuery.toLowerCase()
  const selectedFile = useCityStore((s) => s.selectedFile)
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

  // Top-level districts only: a sub-folder that shares a district's name
  // (src and packages/x/src) has its own entry in subDistrictColorMap.
  const districtColorMap = useMemo(
    () => new Map(snapshot.districts.map((d) => [d.name, d.color])),
    [snapshot.districts]
  )

  // The 3D islands' folder colours, so a folder reads the same in both views.
  const folderColorMap = useMemo(() => buildIslandFolderColorMap(snapshot), [snapshot])

  // Pass 1: filter, group and lay out (independent of visualizationMode). The map
  // is a treemap: district > folder > file, and a tile's area grows with its lines.
  const layoutState = useMemo(() => {
    interface Tile { file: FileData; label: string; value: number }
    interface Folder { key: string; tiles: Tile[]; value: number }

    const districts = new Map<string, Map<string, Folder>>()
    let fileTotal = 0
    for (const file of snapshot.files) {
      if (isPathHidden(file.path, hiddenPaths)) continue
      if (hiddenExtensions.has(getExtension(file.path))) continue
      if (!matchesSearch(file, search)) continue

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

    interface Group { id: string; label: string; color: string; rect: Rect; header: number; fileCount: number; nested: boolean }
    const groups: Group[] = []
    const files: { file: FileData; label: string; rect: Rect }[] = []

    const sortedDistricts = [...districts]
      .map(([name, folders]) => {
        const list = [...folders.values()].sort(byValue)
        return { name, folders: list, value: list.reduce((sum, f) => sum + f.value, 0) }
      })
      .sort((a, b) => byValue(a, b) || a.name.localeCompare(b.name))
    const districtRects = squarify(
      sortedDistricts.map((d) => d.value),
      { x: 0, y: 0, w: mapWidth, h: mapWidth / MAP_ASPECT },
    )

    sortedDistricts.forEach((district, di) => {
      const rect = inset(districtRects[di], 3 * unit)
      const header = rect.w > 50 * unit && rect.h > 60 * unit ? DISTRICT_HEADER * unit : 0
      groups.push({
        id: `district:${district.name}`,
        label: district.name,
        color: districtColorMap.get(district.name) ?? UNKNOWN_COLOR,
        rect,
        header,
        fileCount: district.folders.reduce((sum, f) => sum + f.tiles.length, 0),
        nested: false,
      })

      // "packages/app/components" reads as "components" unless two folders share that name.
      const tails = new Map<string, number>()
      const tail = (key: string, segments: number) => key.split("/").slice(-segments).join("/")
      for (const f of district.folders) tails.set(tail(f.key, 1), (tails.get(tail(f.key, 1)) ?? 0) + 1)

      const folderRects = squarify(district.folders.map((f) => f.value), inset(rect, 2 * unit, header + 2 * unit))
      district.folders.forEach((folder, fi) => {
        const folderRect = inset(folderRects[fi], unit)
        const named = district.folders.length > 1 && folderRect.w > 70 * unit && folderRect.h > 48 * unit
        const folderHeader = named ? FOLDER_HEADER * unit : 0
        if (named) {
          groups.push({
            id: `folder:${district.name}::${folder.key}`,
            label: tail(folder.key, tails.get(tail(folder.key, 1)) === 1 ? 1 : 2),
            color: folderColorMap.get(`${district.name}::${folder.key}`) ?? UNKNOWN_COLOR,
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
  }, [snapshot.files, hiddenPaths, hiddenExtensions, search, districtColorMap, folderColorMap])

  const visiblePathSet = useMemo(() => {
    return new Set(layoutState.files.map((f) => f.file.path))
  }, [layoutState])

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

  // Pass 2: paint node colours when visualizationMode changes without recomputing positions
  const baseNodes = useMemo<Array<Node<FileNodeData> | Node<DistrictNodeData>>>(() => {
    const tmp = new THREE.Color()
    const out: Array<Node<FileNodeData> | Node<DistrictNodeData>> = []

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
    const { unit } = layoutState
    for (const { file, label, rect } of layoutState.files) {
      const baseColor =
        folderColorMap.get(`${file.district}::${getInternalFolderKey(file)}`) ??
        districtColorMap.get(file.district) ??
        UNKNOWN_COLOR
      const color = getBuildingColor(file, visualizationMode, baseColor, false, tmp)
      if (visualizationMode === "dependencies") calmTile(color, isLight)
      const labelSize = Math.min(FILE_LABEL * unit, rect.h * 0.5, (rect.w - 6 * unit) / (label.length * 0.58))

      out.push({
        id: file.path,
        type: "file",
        position: { x: rect.x, y: rect.y },
        data: {
          color: `#${color.getHexString()}`,
          label,
          path: file.path,
          labelSize: labelSize >= MIN_FILE_LABEL * unit ? labelSize : 0,
          // Linear luminance; 0.18 is where black and white text contrast equally.
          labelColor: 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b > 0.18 ? "#0a0a0a" : "#ffffff",
        },
        style: { width: rect.w, height: rect.h },
        width: rect.w,
        height: rect.h,
        measured: { width: rect.w, height: rect.h },
        draggable: false,
        selectable: true,
      })
    }
    return out
  }, [layoutState, visualizationMode, districtColorMap, folderColorMap, isLight])

  // Pass 3: overlay agent badges onto only the touched file nodes, preserving
  // object identity for untouched nodes so memo(FileNode) skips them.
  const nodes = useMemo<Array<Node<FileNodeData> | Node<DistrictNodeData>>>(() => {
    if (nodeBadges.size === 0) return baseNodes
    return baseNodes.map((node) => {
      if (node.type !== "file") return node
      const badges = nodeBadges.get(node.id)
      if (!badges || badges.length === 0) return node
      const fileNode = node as Node<FileNodeData>
      return {
        ...fileNode,
        data: {
          ...fileNode.data,
          agentBadges: badges,
        },
      }
    })
  }, [baseNodes, nodeBadges])

  const handleNodeClick = useCallback<NodeMouseHandler>(
    (_event, node) => {
      if (node.type !== "file") return
      const idx = pathIndex.get(node.id)
      selectFile(node.id, idx ?? null)
    },
    [pathIndex, selectFile],
  )

  const handleNodeDoubleClick = useCallback<NodeMouseHandler>(
    (_event, node) => {
      if (node.type !== "file") return
      const idx = pathIndex.get(node.id)
      selectFile(node.id, idx ?? null)
      openCodeViewer(node.id)
    },
    [pathIndex, selectFile, openCodeViewer],
  )

  const handlePaneClick = useCallback(() => selectFile(null, null), [selectFile])

  // Lightweight throttled hover via DOM event delegation, avoids React re-renders.
  const containerRef = useRef<HTMLDivElement | null>(null)
  const lastHoverPath = useRef<string | null>(null)
  const handleMouseMove = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const target = (e.target as HTMLElement).closest<HTMLElement>("[data-path]")
      const path = target?.dataset.path ?? null
      if (path === lastHoverPath.current) return
      lastHoverPath.current = path
      if (path) {
        hoverFile(path, pathIndex.get(path) ?? null)
      } else {
        hoverFile(null, null)
      }
    },
    [hoverFile, pathIndex],
  )
  const handleMouseLeave = useCallback(() => {
    if (lastHoverPath.current !== null) {
      lastHoverPath.current = null
      hoverFile(null, null)
    }
  }, [hoverFile])

  const wrapperClass = `absolute inset-0 bg-(--bg-deep) city2d ${
    selectedFile ? "city2d-has-selection" : ""
  } city2d-dim`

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
      const f = snapshot.files[i]
      if (isPathHidden(f.path, hiddenPaths)) return false
      if (hiddenExtensions.has(getExtension(f.path))) return false
      return matchesSearch(f, search)
    }
    // A file that imports itself, or a path listed twice, would give React Flow
    // two edges with one id.
    const seen = new Set<string>()
    const add = (edge: Edge) => {
      if (edge.source === edge.target || seen.has(edge.id)) return
      seen.add(edge.id)
      result.push(edge)
    }

    // Same as the 3D dependency pipes: pink = outgoing, cyan = incoming.
    const OUTGOING = OUTGOING_COLOR
    const INCOMING = INCOMING_COLOR

    for (const target of file.imports) {
      if (!visible(target)) continue
      add({
        id: `e:${file.path}->${target}`,
        source: file.path,
        target,
        type: "smoothstep",
        sourceHandle: "s",
        targetHandle: "t",
        animated: true,
        className: "city2d-edge city2d-edge-out",
        style: { stroke: OUTGOING, strokeWidth: 2.5 },
        markerEnd: { type: MarkerType.ArrowClosed, color: OUTGOING, width: 16, height: 16 },
        zIndex: 1000,
      })
    }
    for (const source of file.importedBy) {
      if (!visible(source)) continue
      add({
        id: `e:${source}->${file.path}`,
        source,
        target: file.path,
        type: "smoothstep",
        sourceHandle: "s",
        targetHandle: "t",
        animated: true,
        className: "city2d-edge city2d-edge-in",
        style: { stroke: INCOMING, strokeWidth: 2.5 },
        markerEnd: { type: MarkerType.ArrowClosed, color: INCOMING, width: 16, height: 16 },
        zIndex: 1000,
      })
    }
    return result
  }, [selectedFile, pathIndex, snapshot.files, hiddenPaths, hiddenExtensions, search])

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
      visiblePathSet,
      (agentId) => resolveAgentMeta(agentId, curProfiles).color,
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentMode, showAgentTrails, trailKey, profilesKey, visiblePathSet])

  const edges = useMemo<Edge[]>(
    () => (agentTrailEdges.length === 0 ? selectionEdges : [...selectionEdges, ...agentTrailEdges]),
    [selectionEdges, agentTrailEdges],
  )

  // Inline style targeting the selected node by data-path. Cheap: only updates on selection change.
  const selectionStyle = useMemo(() => {
    if (!selectedFile) return ""
    return `.city2d-node[data-path="${CSS.escape(selectedFile)}"] {
      opacity: 1 !important;
      outline: 2px solid var(--lime) !important;
      box-shadow: var(--shadow-accent) !important;
      z-index: 10;
    }`
  }, [selectedFile])

  return (
    <div
      ref={containerRef}
      className={wrapperClass}
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
    >
      <style>{CITY2D_STYLES}</style>
      {selectionStyle && <style>{selectionStyle}</style>}
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodeClick={handleNodeClick}
        onNodeDoubleClick={handleNodeDoubleClick}
        onPaneClick={handlePaneClick}
        fitView
        fitViewOptions={FIT_VIEW}
        onlyRenderVisibleElements
        minZoom={0.05}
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
        <Controls position="bottom-right" showInteractive={false} />
      </ReactFlow>
    </div>
  )
}

const CITY2D_STYLES = `
/* Same canvas ground as the 3D and network views. */
.city2d .react-flow { --xy-background-color: var(--bg-deep); }
.city2d-node {
  position: relative;
  width: 100%;
  height: 100%;
  border-radius: 3px;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  cursor: pointer;
  transition: outline-color 120ms, opacity 120ms;
}
.city2d-node-label {
  pointer-events: none;
  width: 100%;
  text-align: center;
  font-family: var(--font-display);
  font-weight: 600;
  line-height: 1.2;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.city2d-node:hover {
  outline: 2px solid var(--cream);
  z-index: 5;
}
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
.city2d.city2d-has-selection.city2d-dim .city2d-node {
  opacity: 0.1;
}
.city2d-district {
  width: 100%;
  height: 100%;
  border-radius: var(--r-lg);
  background: color-mix(in srgb, var(--district-color) 5%, var(--bg));
  border: 1px solid color-mix(in srgb, var(--district-color) 25%, var(--border-pixel));
  pointer-events: none;
  overflow: hidden;
}
.city2d-folder { background: transparent; border: none; border-radius: 3px; }
.city2d-folder .city2d-district-header { padding: 0 0.3em; border: none; background: transparent; }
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
/* Zoom controls: pixel theme */
.city2d .react-flow__controls {
  border: 1px solid var(--border-pixel);
  border-radius: var(--r);
  box-shadow: var(--shadow-sm);
  overflow: hidden;
}
.city2d .react-flow__controls-button {
  width: 28px;
  height: 28px;
  background: var(--bg-raised);
  border: none;
  border-bottom: 1px solid var(--border-pixel);
  color: var(--cream-dark);
  fill: var(--cream-dark);
}
.city2d .react-flow__controls-button:last-child { border-bottom: none; }
.city2d .react-flow__controls-button:hover { background: var(--bg-card); color: var(--cream); fill: var(--cream); }
/* District backgrounds: sit behind file nodes, never intercept input */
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
/* Edges: match 3D dependency-pipes look (pink out / cyan in, glow + dash flow) */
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
