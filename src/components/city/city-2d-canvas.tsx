"use client"

import { memo, useCallback, useMemo, useRef } from "react"
import {
  ReactFlow,
  Background,
  Controls,
  MiniMap,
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

const MIN_NODE_SIZE = 24
const MAX_NODE_SIZE = 220
const NODE_GAP = 8
const DISTRICT_PADDING = 40
/** Leaves room for the floating toolbar at the top of the canvas. */
const FIT_VIEW = { padding: { top: "68px", right: "24px", bottom: "24px", left: "24px" }, maxZoom: 2 } as const
const DISTRICT_HEADER = 28
const DISTRICT_HEADER_MAX = 110
const DISTRICT_GAP = 32
/** Width / height the packed map aims for; matches a landscape canvas. */
const MAP_ASPECT = 1.7
/** File names are only drawn on tiles large enough to read them. */
const LABEL_MIN_SIZE = 56

const EMPTY_NODE_BADGES = new Map<string, NodeAgentBadge[]>()

interface FileNodeData extends Record<string, unknown> {
  color: string
  label: string
  path: string
  showLabel: boolean
  agentBadges?: NodeAgentBadge[]
}

interface DistrictNodeData extends Record<string, unknown> {
  label: string
  color: string
  fileCount: number
  /** Header height in px; grows with the district so names read at overview zoom. */
  header: number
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
      {/* Invisible edge anchors — IDs allow explicit source/target picking */}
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
      {data.showLabel && <span className="city2d-node-label">{data.label}</span>}
    </div>
  )
})

const DistrictNode = memo(function DistrictNode({ data }: NodeProps<Node<DistrictNodeData>>) {
  return (
    <div className="city2d-district" style={{ ["--district-color" as string]: data.color }}>
      <div className="city2d-district-header" style={{ height: data.header, fontSize: Math.round(data.header * 0.42) }}>
        <span className="city2d-district-dot" style={{ background: data.color }} />
        <span className="city2d-district-name" title={data.label}>{data.label}</span>
        <span className="city2d-district-count">{data.fileCount}</span>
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

  const subDistrictColorMap = useMemo(() => {
    const m = new Map<string, string>()
    const walk = (
      list: { name: string; color: string; subDistricts?: unknown[] }[],
      parentName: string,
    ) => {
      for (const sd of list) {
        m.set(`${parentName}::${sd.name}`, sd.color)
        if (sd.subDistricts) walk(sd.subDistricts as never, parentName)
      }
    }
    for (const d of snapshot.districts) {
      if (d.subDistricts) walk(d.subDistricts as never, d.name)
    }
    return m
  }, [snapshot.districts])

  // Pass 1: filter, group, sort, and shelf-pack geometry (independent of visualizationMode)
  const layoutState = useMemo(() => {
    interface PreparedFile {
      file: FileData
      label: string
      size: number
      district: string
    }

    const prepared: PreparedFile[] = []
    for (let i = 0; i < snapshot.files.length; i++) {
      const file = snapshot.files[i]
      if (isPathHidden(file.path, hiddenPaths)) continue
      if (hiddenExtensions.has(getExtension(file.path))) continue
      if (!matchesSearch(file, search)) continue

      const linesScore = Math.sqrt(Math.max(1, file.lines))
      const fnBonus = Math.min(20, file.functions.length * 1.2)
      const sizePx = Math.max(MIN_NODE_SIZE, Math.min(MAX_NODE_SIZE, 22 + linesScore * 4 + fnBonus))

      const slash = file.path.lastIndexOf("/")
      const label = slash >= 0 ? file.path.slice(slash + 1) : file.path

      prepared.push({ file, label, size: sizePx, district: file.district })
    }

    // Group by district
    const groups = new Map<string, PreparedFile[]>()
    for (const p of prepared) {
      const arr = groups.get(p.district)
      if (arr) arr.push(p)
      else groups.set(p.district, [p])
    }

    interface PlacedRect { x: number; y: number; w: number; h: number }
    interface PlacedChild {
      file: FileData
      label: string
      size: number
      x: number
      y: number
    }
    interface PlacedDistrict {
      name: string
      rect: PlacedRect
      color: string
      fileCount: number
      header: number
      children: PlacedChild[]
    }
    const placedDistricts: PlacedDistrict[] = []

    const groupNames = Array.from(groups.keys())
    for (const name of groupNames) {
      const files = groups.get(name)!
      files.sort((a, b) => b.size - a.size)

      const cellSize = files[0].size + NODE_GAP
      const cols = Math.max(1, Math.ceil(Math.sqrt(files.length)))
      const rows = Math.ceil(files.length / cols)
      const innerPad = DISTRICT_PADDING / 2
      const gridWidth = cols * cellSize + DISTRICT_PADDING
      const header = Math.round(Math.max(DISTRICT_HEADER, Math.min(DISTRICT_HEADER_MAX, gridWidth * 0.07)))
      const gridHeight = rows * cellSize + DISTRICT_PADDING + header

      const children: PlacedChild[] = []
      for (let i = 0; i < files.length; i++) {
        const f = files[i]
        const col = i % cols
        const row = Math.floor(i / cols)
        const cellOriginX = innerPad + col * cellSize
        const cellOriginY = header + innerPad + row * cellSize
        const x = cellOriginX + (cellSize - NODE_GAP - f.size) / 2
        const y = cellOriginY + (cellSize - NODE_GAP - f.size) / 2
        children.push({ file: f.file, label: f.label, size: f.size, x, y })
      }

      placedDistricts.push({
        name,
        rect: { x: 0, y: 0, w: gridWidth, h: gridHeight },
        color: districtColorMap.get(name) ?? UNKNOWN_COLOR,
        fileCount: files.length,
        header,
        children,
      })
    }

    // Shelf-pack districts into rows, largest first, toward a landscape footprint
    // so the map fills a wide canvas instead of stacking into one column.
    placedDistricts.sort((a, b) => b.rect.h - a.rect.h || b.rect.w - a.rect.w || a.name.localeCompare(b.name))
    const totalArea = placedDistricts.reduce((sum, d) => sum + (d.rect.w + DISTRICT_GAP) * (d.rect.h + DISTRICT_GAP), 0)
    const rowLimit = Math.max(Math.sqrt(totalArea * MAP_ASPECT), ...placedDistricts.map((d) => d.rect.w))
    let cursorX = 0
    let cursorY = 0
    let rowHeight = 0
    for (const d of placedDistricts) {
      if (cursorX > 0 && cursorX + d.rect.w > rowLimit) {
        cursorX = 0
        cursorY += rowHeight + DISTRICT_GAP
        rowHeight = 0
      }
      d.rect = { ...d.rect, x: cursorX, y: cursorY }
      cursorX += d.rect.w + DISTRICT_GAP
      rowHeight = Math.max(rowHeight, d.rect.h)
    }

    return placedDistricts
  }, [snapshot.files, snapshot.districts, hiddenPaths, hiddenExtensions, search, districtColorMap])

  const visiblePathSet = useMemo(() => {
    const set = new Set<string>()
    for (const d of layoutState) {
      for (const child of d.children) set.add(child.file.path)
    }
    return set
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

    for (const d of layoutState) {
      out.push({
        id: `district:${d.name}`,
        type: "district",
        position: { x: d.rect.x, y: d.rect.y },
        data: { label: d.name, color: d.color, fileCount: d.fileCount, header: d.header },
        style: { width: d.rect.w, height: d.rect.h },
        width: d.rect.w,
        height: d.rect.h,
        measured: { width: d.rect.w, height: d.rect.h },
        draggable: false,
        selectable: false,
      })
    }
    for (const d of layoutState) {
      for (const child of d.children) {
        const sf = child.file.subFolder ?? "_root"
        const baseColor =
          subDistrictColorMap.get(`${child.file.district}::${sf}`) ??
          districtColorMap.get(child.file.district) ??
          UNKNOWN_COLOR
        const colorObj = getBuildingColor(child.file, visualizationMode, baseColor, false, tmp)
        const colorHex = `#${colorObj.getHexString()}`

        out.push({
          id: child.file.path,
          type: "file",
          position: { x: child.x + d.rect.x, y: child.y + d.rect.y },
          data: {
            color: colorHex,
            label: child.label,
            path: child.file.path,
            showLabel: child.size >= LABEL_MIN_SIZE,
          },
          style: { width: child.size, height: child.size },
          width: child.size,
          height: child.size,
          measured: { width: child.size, height: child.size },
          draggable: false,
          selectable: true,
        })
      }
    }
    return out
  }, [layoutState, visualizationMode, districtColorMap, subDistrictColorMap])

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

  // Lightweight throttled hover via DOM event delegation — avoids React re-renders.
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
  // Skip when nothing is selected — keeps the canvas clean and avoids per-frame edge work.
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
        <MiniMap
          position="bottom-left"
          pannable
          zoomable
          maskColor={isLight ? "rgba(245,245,246,0.7)" : "rgba(0,0,0,0.6)"}
          style={{ background: palette.bgDeep, border: `1px solid ${palette.border}`, borderRadius: 10 }}
          nodeColor={(n) => {
            if (n.type === "district") return (n.data as DistrictNodeData).color
            return (n.data as FileNodeData).color
          }}
          nodeStrokeWidth={0}
          nodeBorderRadius={0}
        />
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
  outline: 1px solid rgba(0,0,0,0.55);
  display: flex;
  align-items: flex-end;
  justify-content: center;
  overflow: hidden;
  cursor: pointer;
  transition: outline-color 120ms, opacity 120ms;
}
.city2d-node-label {
  pointer-events: none;
  width: 100%;
  padding: 0 4px 3px;
  text-align: center;
  font-family: var(--font-display);
  font-size: 9px;
  font-weight: 600;
  line-height: 1;
  color: var(--bg);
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
  background: color-mix(in srgb, var(--district-color) 5%, var(--bg-raised));
  border: 1px solid color-mix(in srgb, var(--district-color) 55%, var(--border-pixel));
  pointer-events: none;
  overflow: hidden;
}
.city2d-district-header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 0.8em;
  font-family: var(--font-display);
  font-weight: 600;
  color: var(--cream);
  border-bottom: 1px solid color-mix(in srgb, var(--district-color) 35%, var(--border-pixel));
  background: color-mix(in srgb, var(--district-color) 12%, var(--bg));
}
.city2d-district-dot {
  width: 0.7em;
  height: 0.7em;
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
/* Zoom controls — pixel theme */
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
/* District backgrounds — sit behind file nodes, never intercept input */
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
/* Handles invisible — only used as edge anchor points */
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
/* Edges — match 3D dependency-pipes look (pink out / cyan in, glow + dash flow) */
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
