"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Network, type Data, type Options } from "vis-network/standalone"
import { DataSet } from "vis-data/standalone"

import type { CitySnapshot, NetworkAnalysis } from "@/lib/types/city"
import { getProjectNetwork } from "@/lib/tauri"
import { isPathHidden, useCityStore } from "./use-city-store"
import { INCOMING_COLOR, UI_FONT, OUTGOING_COLOR, UNKNOWN_COLOR, usePalette } from "@/lib/theme"
import { Button } from "@/components/base/buttons/button"
import { CloseButton } from "@/components/base/buttons/close-button"
import { cx } from "@/utils/cx"
import { areaColor } from "@/lib/district-colors"
import { packClusters, spiralDisc } from "@/lib/visualization/cluster-layout"
import { resolveAgentMeta, useAgentActivity } from "./use-agent-activity"
import { AgentMarkers } from "./agent-markers"
import { NetworkTools } from "./network-tools"
import { showsStepNumbers } from "@/lib/visualization/agent-hops"
import {
  buildAgentHops,
  buildAgentTrailKey,
  DEFAULT_MAX_AGENT_HOPS,
  groupTrailHops,
  type TrailSegment,
} from "@/lib/visualization/agent-2d-trails"

/** Height the toolbar covers at the top. */
const BAR_RESERVED_PX = 64

interface NodeRecord {
  id: string
  color: { background: string; border: string; highlight: { background: string; border: string } }
  size: number
  title?: string
  baseColor: string
  x?: number
  y?: number
  fixed?: boolean
}
interface EdgeRecord {
  id: string
  from: string
  to: string
  color: { color: string; opacity: number }
  arrows?: "to" | ""
  hidden?: boolean
  width?: number
  /** Rest colour; `color` is overwritten while a selection or trace is painted. */
  baseColor: string
  /** Links between clusters are summed up as one band until something is followed. */
  crosses: boolean
}

/** Stabilization status emitted to the parent so it can render the same
 *  bottom-center progress strip the city uses. `null` means "no work in
 *  flight": the parent should hide the strip. */
export interface NetworkStabilizationProgress {
  /** 0-100. */
  percent: number
  /** True until vis-network reports `stabilizationIterationsDone`. */
  active: boolean
}

interface Props {
  snapshot: CitySnapshot
  projectId?: string
  onStabilizationProgress?: (progress: NetworkStabilizationProgress | null) => void
}

/** How many of the best-connected files are named in the overview. */
const LANDMARK_LABELS = 14
/** Zoomed in further than this, every name that has room is drawn. */
const ALL_NAMES_SCALE = 0.85
/** Files in a smaller cluster than this are drawn with the cluster they link to most. */
const MIN_CLUSTER = 6
/** Cap nodes/edges for huge repos (e.g. 3k+ files) so the canvas stays smooth. */
const MAX_NETWORK_NODES = 1200
const MAX_NETWORK_EDGES = 3600
/** Links inside a cluster at rest, and links that are not followed while others are. */
const REST_EDGE_OPACITY = 0.32
const FADED_EDGE_OPACITY = 0.05
/** Space between neighbouring dots in a cluster, and between two clusters. */
const DOT_GAP = 22
const CLUSTER_GAP = 110
/** Width / height of the layout; matches a landscape canvas. */
const NETWORK_ASPECT = 1.5
/** Files that link to none of the clusters stand together as one group. */
const NO_CLUSTER = -1

/** The folder most of these files are in, as its last two path segments, skipping names already taken. */
function commonFolder(paths: string[], taken: Set<string>): string | undefined {
  const counts = new Map<string, number>()
  for (const p of paths) {
    const folder = p.split("/").slice(0, -1).slice(-2).join("/") || "root"
    counts.set(folder, (counts.get(folder) ?? 0) + 1)
  }
  return [...counts].sort((a, b) => b[1] - a[1]).find(([folder]) => !taken.has(folder))?.[0]
}

interface Box {
  x0: number
  x1: number
  y0: number
  y1: number
}

/** Takes the space for a label, or returns false when something is already drawn there. */
export function claimSpace(box: Box, taken: Box[]): boolean {
  if (taken.some((b) => box.x0 < b.x1 && box.x1 > b.x0 && box.y0 < b.y1 && box.y1 > b.y0)) return false
  taken.push(box)
  return true
}

/** A link that is not followed while others are. */
const faded = (e: EdgeRecord): Partial<EdgeRecord> => ({
  color: { color: e.baseColor, opacity: FADED_EDGE_OPACITY },
  width: 0.5,
  hidden: e.crosses,
  arrows: "",
})

interface NetworkAgentOverlay {
  numbered: boolean
  enabled: boolean
  segments: TrailSegment[]
  nodeIds: string[]
}

const EMPTY_AGENT_OVERLAY: NetworkAgentOverlay = {
  numbered: false,
  enabled: false,
  segments: [],
  nodeIds: [],
}

function drawRoundedPill(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const radius = Math.min(r, w / 2, h / 2)
  ctx.beginPath()
  ctx.moveTo(x + radius, y)
  ctx.arcTo(x + w, y, x + w, y + h, radius)
  ctx.arcTo(x + w, y + h, x, y + h, radius)
  ctx.arcTo(x, y + h, x, y, radius)
  ctx.arcTo(x, y, x + w, y, radius)
  ctx.closePath()
}

export function CityNetworkCanvas({ snapshot, projectId, onStabilizationProgress }: Props) {
  // Colours for the current scheme; the accent marks selection and traces.
  const palette = usePalette()
  const ACCENT = palette.cream
  const containerRef = useRef<HTMLDivElement | null>(null)
  const networkRef = useRef<Network | null>(null)
  const nodesDsRef = useRef<DataSet<NodeRecord> | null>(null)
  const edgesDsRef = useRef<DataSet<EdgeRecord> | null>(null)
  const paintedModeRef = useRef<{
    mode: "rest" | "search" | "selection" | "trace"
    palette: typeof palette
    nodesDs: DataSet<NodeRecord> | null
  }>({ mode: "rest", palette, nodesDs: null })
  const [phase, setPhase] = useState<"stabilizing" | "ready">("stabilizing")
  const [progress, setProgress] = useState(0)
  const [traceFrom, setTraceFrom] = useState<string | null>(null)
  const [traceDepth, setTraceDepth] = useState<number>(Infinity)
  const hasInlineNetwork = Boolean(
    snapshot.network &&
      ((snapshot.network.nodes?.length ?? 0) > 0 ||
        (snapshot.network.communities?.length ?? 0) > 0),
  )
  const [lazyNetwork, setLazyNetwork] = useState<NetworkAnalysis | null>(null)
  const [networkLoading, setNetworkLoading] = useState(false)
  const [networkError, setNetworkError] = useState<string | null>(null)

  useEffect(() => {
    setLazyNetwork(null)
    setNetworkError(null)
    if (hasInlineNetwork || !projectId) {
      setNetworkLoading(false)
      return
    }
    let cancelled = false
    setNetworkLoading(true)
    getProjectNetwork(projectId)
      .then((data) => {
        if (cancelled) return
        if (data) setLazyNetwork(data as unknown as NetworkAnalysis)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setNetworkError(err instanceof Error ? err.message : "Failed to load network graph.")
      })
      .finally(() => {
        if (!cancelled) setNetworkLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [hasInlineNetwork, projectId])

  const effectiveNetwork = hasInlineNetwork ? snapshot.network : (lazyNetwork ?? snapshot.network)

  // Surface stabilization to the parent so it can render the same load
  // strip the city uses. Held in a ref so the effect's deps stay stable
  // even if the parent recreates the callback identity each render.
  const onStabilizationProgressRef = useRef(onStabilizationProgress)
  onStabilizationProgressRef.current = onStabilizationProgress
  useEffect(() => {
    const cb = onStabilizationProgressRef.current
    if (!cb) return
    if (phase === "ready") {
      cb({ percent: 100, active: false })
      // Brief tail so the parent can play the same fade-out the city does
      // before unmounting the strip.
      const timeoutId = setTimeout(() => cb(null), 600)
      return () => clearTimeout(timeoutId)
    }
    cb({ percent: progress, active: true })
  }, [phase, progress])
  // Unmounting mid-stabilization (view switch, error) must not leave the strip up
  useEffect(() => () => onStabilizationProgressRef.current?.(null), [])

  // The landmark tags are drawn from a long-lived vis-network callback, so it reads the current palette here
  const paletteRef = useRef(palette)
  paletteRef.current = palette

  const selectedFile = useCityStore((s) => s.selectedFile)
  const hiddenPaths = useCityStore((s) => s.hiddenPaths)
  const selectFile = useCityStore((s) => s.selectFile)
  const openCodeViewer = useCityStore((s) => s.openCodeViewer)
  const hoverFile = useCityStore((s) => s.hoverFile)
  const highlightedFiles = useCityStore((s) => s.highlightedFiles)
  const agentMode = useCityStore((s) => s.agentMode)
  const showAgentTrails = useCityStore((s) => s.showAgentTrails)
  const agentTrailIncludeReads = useCityStore((s) => s.agentTrailIncludeReads)
  const selectedAgentSessionId = useCityStore((s) => s.selectedAgentSessionId)
  const hiddenAgentIds = useCityStore((s) => s.hiddenAgentIds)
  const agentTrailCursor = useCityStore((s) => s.agentTrailCursor)
  const { sessions, profiles } = useAgentActivity()

  const selectFileRef = useRef(selectFile)
  const openCodeViewerRef = useRef(openCodeViewer)
  const hoverFileRef = useRef(hoverFile)
  selectFileRef.current = selectFile
  openCodeViewerRef.current = openCodeViewer
  hoverFileRef.current = hoverFile

  // Network analysis comes pre-baked from the Rust analyzer (loaded lazily when
  // the slim initial snapshot stripped it). The frontend never re-runs Louvain
  // or BFS; it just filters the graph for visibility.
  const dataset = useMemo(() => {
    // Defensive default: older cached snapshots predate the `network` field.
    const network = effectiveNetwork ?? { communities: [], entryPoints: [], hubs: [] }
    const visiblePaths = new Set<string>()
    for (const f of snapshot.files) {
      if (isPathHidden(f.path, hiddenPaths)) continue
      visiblePaths.add(f.path)
    }

    // Find file metadata by path quickly
    const filesByPath = new Map(snapshot.files.map((f) => [f.path, f]))

    // File name for lists and node labels; names that repeat in the repo
    // (page.tsx, index.ts, mod.rs) get their folder so rows can be told apart.
    const nameCounts = new Map<string, number>()
    for (const f of snapshot.files) {
      const name = f.path.slice(f.path.lastIndexOf("/") + 1)
      nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1)
    }
    const shortLabel = (p: string): string => {
      const parts = p.split("/")
      const name = parts[parts.length - 1]
      return (nameCounts.get(name) ?? 0) > 1 && parts.length > 1 ? `${parts[parts.length - 2]}/${name}` : name
    }

    // Render the symbol-rich graph that Rust ships in `network.nodes` /
    // `network.edges`: same data shape graphify uses (files + functions +
    // types as nodes, calls + contains as edges). We previously rendered
    // only files with a derived edge list, which threw away the structure
    // the analyzer worked to extract.
    const symbolNodes = network.nodes ?? []
    const symbolEdges = network.edges ?? []

    // Visibility: a symbol node is visible when its owning file is visible.
    const isNodeVisible = (n: { filePath: string }) => visiblePaths.has(n.filePath)

    // File nodes sized larger than symbol nodes, same convention as graphify.
    // The more connected a file is, the bigger its dot, so hubs stand out at a glance.
    const sizeFor = (kind: string, degree: number): number => {
      if (kind !== "file") return Math.min(7, 3 + Math.sqrt(degree) * 0.6)
      return Math.min(30, 8 + Math.sqrt(degree) * 2.4)
    }

    const nodeFileOf = new Map(symbolNodes.map((n) => [n.id, n.filePath]))
    type CandidateNode = {
      sn: (typeof symbolNodes)[number]
      total: number
      cid: number
    }
    const candidates: CandidateNode[] = []
    // A dot with no import or call to draw is only noise in a view about links.
    const linkedIds = new Set<string>()
    for (const e of symbolEdges) {
      if (e.kind === "contains" || e.source === e.target) continue
      linkedIds.add(e.source)
      linkedIds.add(e.target)
    }
    // vis-network throws on a repeated id, which would take down the whole view,
    // so a duplicate from the analyzer (two symbols with one name in a file) is skipped.
    const seenNodeIds = new Set<string>()
    for (const sn of symbolNodes) {
      if (!isNodeVisible(sn)) continue
      if (seenNodeIds.has(sn.id)) continue
      seenNodeIds.add(sn.id)
      const total = (sn.inDegree ?? 0) + (sn.outDegree ?? 0)
      if (total === 0 || !linkedIds.has(sn.id)) continue
      if (total === 1 && sn.kind !== "file") continue
      candidates.push({ sn, total, cid: sn.community ?? -1 })
    }

    // For large repos (e.g. hindsight), prioritize file nodes and highest-degree symbols
    // so drawing does not choke the main thread.
    let kept = candidates
    if (kept.length > MAX_NETWORK_NODES) {
      const fileOnly = kept.filter((c) => c.sn.kind === "file")
      if (fileOnly.length <= MAX_NETWORK_NODES) {
        const extraSymbols = kept
          .filter((c) => c.sn.kind !== "file")
          .sort((a, b) => b.total - a.total)
          .slice(0, MAX_NETWORK_NODES - fileOnly.length)
        kept = [...fileOnly, ...extraSymbols]
      } else {
        kept = [...fileOnly].sort((a, b) => b.total - a.total).slice(0, MAX_NETWORK_NODES)
      }
    }

    // A file the analyzer left on its own joins the cluster it links to most;
    // otherwise hundreds of loose dots bury the clusters.
    const keptCount = new Map<number, number>()
    for (const c of kept) keptCount.set(c.cid, (keptCount.get(c.cid) ?? 0) + 1)
    const isLoose = (c: CandidateNode) => c.cid < 0 || (keptCount.get(c.cid) ?? 0) < MIN_CLUSTER
    const keptById = new Map(kept.map((c) => [c.sn.id, c]))
    const homeVotes = new Map<string, Map<number, number>>()
    const vote = (loose: CandidateNode, other: CandidateNode) => {
      if (!isLoose(loose) || isLoose(other)) return
      let votes = homeVotes.get(loose.sn.id)
      if (!votes) homeVotes.set(loose.sn.id, (votes = new Map()))
      votes.set(other.cid, (votes.get(other.cid) ?? 0) + 1)
    }
    for (const e of symbolEdges) {
      if (e.kind === "contains") continue
      const from = keptById.get(e.source)
      const to = keptById.get(e.target)
      if (!from || !to) continue
      vote(from, to)
      vote(to, from)
    }
    kept = kept.map((c) => {
      const votes = homeVotes.get(c.sn.id)
      if (votes) return { ...c, cid: [...votes].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0] }
      return isLoose(c) ? { ...c, cid: NO_CLUSTER } : c
    })

    // Each cluster is its own round group, best-connected file in the middle.
    kept = kept.filter((c) => c.cid !== NO_CLUSTER || c.sn.kind === "file")
    const membersByCommunity = new Map<number, CandidateNode[]>()
    for (const c of kept) {
      const members = membersByCommunity.get(c.cid)
      if (members) members.push(c)
      else membersByCommunity.set(c.cid, [c])
    }
    const groups = [...membersByCommunity]
      .sort((a, b) => Number(a[0] === NO_CLUSTER) - Number(b[0] === NO_CLUSTER) || b[1].length - a[1].length || a[0] - b[0])
      .map(([cid, members]) => {
        members.sort((a, b) => b.total - a.total || a.sn.id.localeCompare(b.sn.id))
        return { cid, members, disc: spiralDisc(members.map((m) => sizeFor(m.sn.kind, m.total)), DOT_GAP) }
      })
    const circles = packClusters(groups.map(({ disc }) => disc.r), CLUSTER_GAP, NETWORK_ASPECT)
    const positionById = new Map<string, { x: number; y: number }>()
    const usedNames = new Set<string>()
    const clusters = groups.map(({ cid, members, disc }, i) => {
      const { x, y, r } = circles[i]
      members.forEach((m, k) => positionById.set(m.sn.id, { x: x + disc.offsets[k].x, y: y + disc.offsets[k].y }))
      // The files its dots are, or are part of, the best linked first
      const files = [...new Set(members.map((m) => m.sn.filePath))].map(shortLabel)
      const label =
        cid === NO_CLUSTER
          ? "Other files"
          : commonFolder(members.map((m) => m.sn.filePath), usedNames) ?? shortLabel(members[0].sn.filePath)
      usedNames.add(label)
      const color = cid === NO_CLUSTER ? UNKNOWN_COLOR : areaColor(i)
      return { id: cid, label, color, files, ids: members.map((m) => m.sn.id), x, y, r }
    })

    const clusterById = new Map(clusters.map((c) => [c.id, c]))
    const nodes: NodeRecord[] = []
    // Functions and types stay unnamed; the names are drawn after the graph, see the mount effect.
    const names: { id: string; label: string; size: number }[] = []
    for (const { sn, total, cid } of kept) {
      const { color } = clusterById.get(cid)!
      nodes.push({
        id: sn.id,
        color: {
          background: color,
          border: color,
          highlight: { background: palette.cream, border: color },
        },
        size: sizeFor(sn.kind, total),
        baseColor: color,
        ...positionById.get(sn.id),
      })
      if (sn.kind === "file") names.push({ id: sn.id, label: shortLabel(sn.filePath), size: sizeFor(sn.kind, total) })
    }
    const visibleIds = new Set(nodes.map((n) => n.id))
    const nodeDegree = new Map(kept.map((k) => [k.sn.id, k.total]))

    // Edges come straight from the symbol graph. `contains` edges are dropped
    // visually: every file already visually owns its symbols via co-location,
    // so drawing the link adds noise without information.
    const nodeColor = new Map(nodes.map((n) => [n.id, n.baseColor]))
    const communityOf = new Map(kept.map((k) => [k.sn.id, k.cid]))
    const rawEdges: { id: string; from: string; to: string; color: string; weight: number }[] = []
    const seenEdge = new Set<string>()
    const bandCounts = new Map<string, number>()
    for (const e of symbolEdges) {
      if (e.kind === "contains") continue
      if (!visibleIds.has(e.source) || !visibleIds.has(e.target)) continue
      if (e.source === e.target) continue
      const id = `${e.source}->${e.target}`
      if (seenEdge.has(id)) continue
      seenEdge.add(id)
      const ends = [communityOf.get(e.source)!, communityOf.get(e.target)!].sort((a, b) => a - b)
      if (ends[0] !== ends[1]) bandCounts.set(ends.join(), (bandCounts.get(ends.join()) ?? 0) + 1)
      const edgeColor = nodeColor.get(e.source) ?? UNKNOWN_COLOR
      const weight = (nodeDegree.get(e.source) ?? 0) + (nodeDegree.get(e.target) ?? 0)
      rawEdges.push({ id, from: e.source, to: e.target, color: edgeColor, weight })
    }
    if (rawEdges.length > MAX_NETWORK_EDGES) {
      // Every dot keeps its strongest link; the busiest links fill the rest.
      rawEdges.sort((a, b) => b.weight - a.weight)
      const covered = new Set<string>()
      const first: typeof rawEdges = []
      const rest: typeof rawEdges = []
      for (const e of rawEdges) {
        if (covered.has(e.from) && covered.has(e.to)) rest.push(e)
        else first.push(e)
        covered.add(e.from)
        covered.add(e.to)
      }
      rawEdges.splice(0, rawEdges.length, ...first, ...rest)
      rawEdges.length = MAX_NETWORK_EDGES
    }
    const edges: EdgeRecord[] = rawEdges.map((e) => {
      const crosses = communityOf.get(e.from) !== communityOf.get(e.to)
      return {
        id: e.id,
        from: e.from,
        to: e.to,
        color: { color: e.color, opacity: REST_EDGE_OPACITY },
        baseColor: e.color,
        crosses,
        hidden: crosses,
        arrows: "",
        width: 1,
      }
    })

    // One band per pair of clusters, wider the more links it stands for
    const bands = [...bandCounts].map(([ends, count]) => {
      const [from, to] = ends.split(",").map((id) => clusterById.get(Number(id))!)
      return { from, to, width: Math.min(26, 2 + Math.sqrt(count) * 2.2) }
    })

    // Entry points and hubs that are drawn; the data is already ranked.
    const entryPoints = network.entryPoints
      .filter((e) => visibleIds.has(e.path))
      .map((e) => ({ path: e.path, label: shortLabel(e.path), outDegree: e.outDegree, reachable: e.reachable }))

    const hubs = network.hubs
      .filter((h) => visibleIds.has(h.path))
      .map((h) => ({ path: h.path, label: shortLabel(h.path), inDegree: h.inDegree }))

    // Build outAdj only for trace BFS at runtime (cheap to construct from filtered set)
    const outAdj = new Map<string, string[]>()
    for (const e of edges) {
      const arr = outAdj.get(e.from)
      if (arr) arr.push(e.to)
      else outAdj.set(e.from, [e.to])
    }

    // Map every rendered node id back to its owning file path. For file
    // nodes this is identity; for symbol nodes (functions/types/classes)
    // it's the file the symbol lives in. Used by click/hover so selection
    // routes to the file even when the user clicks a tiny symbol dot.
    const nodeIdToPath = new Map<string, string>()
    for (const sn of symbolNodes) {
      if (!visibleIds.has(sn.id)) continue
      nodeIdToPath.set(sn.id, sn.filePath)
    }

    names.sort((a, b) => b.size - a.size)
    const landmarkFileCount = new Set(nodes.map((n) => nodeFileOf.get(n.id) ?? n.id)).size
    const nodeSizeById = new Map(nodes.map((n) => [n.id, n.size]))

    return {
      nodes,
      edges,
      clusters,
      bands,
      names,
      landmarkFileCount,
      entryPoints,
      hubs,
      outAdj,
      nodeIdToPath,
      visibleIds,
      nodeSizeById,
    }
  }, [snapshot, effectiveNetwork, hiddenPaths])

  const agentTrailActive = agentMode && showAgentTrails
  const trailKey = agentTrailActive
    ? buildAgentTrailKey(sessions, {
        selectedSessionId: selectedAgentSessionId,
        hiddenAgentIds,
        includeReads: agentTrailIncludeReads,
        cursor: agentTrailCursor,
        maxHops: DEFAULT_MAX_AGENT_HOPS,
      })
    : ""
  const profilesKey = agentTrailActive
    ? profiles.map((p) => `${p.id}:${p.name}:${p.color}`).join("|")
    : ""

  const latestAgentInputsRef = useRef({
    sessions,
    profiles,
    selectedAgentSessionId,
    hiddenAgentIds,
    agentTrailIncludeReads,
    agentTrailCursor,
  })
  latestAgentInputsRef.current = {
    sessions,
    profiles,
    selectedAgentSessionId,
    hiddenAgentIds,
    agentTrailIncludeReads,
    agentTrailCursor,
  }

  const agentOverlay = useMemo<NetworkAgentOverlay>(() => {
    if (!agentTrailActive) return EMPTY_AGENT_OVERLAY
    const {
      sessions: curSessions,
      profiles: curProfiles,
      selectedAgentSessionId: curSelected,
      hiddenAgentIds: curHidden,
      agentTrailIncludeReads: curReads,
      agentTrailCursor: curCursor,
    } = latestAgentInputsRef.current

    const colorForAgent = (agentId: string) => resolveAgentMeta(agentId, curProfiles).color

    const { hops } = buildAgentHops(curSessions, {
      selectedSessionId: curSelected,
      hiddenAgentIds: curHidden,
      includeReads: curReads,
      cursor: curCursor,
      maxHops: DEFAULT_MAX_AGENT_HOPS,
    })

    const segments = groupTrailHops(hops, dataset.visibleIds, colorForAgent)
    return {
      enabled: true,
      numbered: showsStepNumbers({ cursor: curCursor, selectedSessionId: curSelected }),
      segments,
      nodeIds: [...new Set(segments.flatMap((seg) => [seg.fromPath, seg.toPath]))],
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentTrailActive, trailKey, profilesKey, dataset.visibleIds])

  /** While something is followed only its files are named, `main` first. */
  const namedRef = useRef<{ main: string | null; ids: ReadonlySet<string> | null }>({ main: null, ids: null })

  const agentOverlayRef = useRef<NetworkAgentOverlay>(agentOverlay)
  agentOverlayRef.current = agentOverlay

  // Redraw canvas immediately when agent trail overlay toggles or updates
  useEffect(() => {
    networkRef.current?.redraw()
  }, [agentOverlay])

  const locateNode = useCallback((path: string) => {
    const network = networkRef.current
    const at = network?.getPositions([path])[path]
    return network && at ? network.canvasToDOM(at) : null
  }, [])

  const pathIndex = useMemo(() => {
    const m = new Map<string, number>()
    for (let i = 0; i < snapshot.files.length; i++) m.set(snapshot.files[i].path, i)
    return m
  }, [snapshot.files])

  // The files picked in the Git sidebar. The others are dimmed rather than removed: removing them
  // would rebuild the graph.
  const pickedFiles = highlightedFiles.size > 0 ? highlightedFiles : null

  // Mount the network when we have data + container.
  // This effect re-runs on every dataset change (filter toggle, snapshot swap).
  useEffect(() => {
    if (!containerRef.current) return
    if (dataset.nodes.length === 0) {
      // Nothing to render: flip out of the loading spinner so the user
      // sees the empty-state instead of a permanent "Stabilizing 0%".
      setPhase("ready")
      setProgress(100)
      return
    }

    setPhase("stabilizing")
    setProgress(0)

    const nodesDs = new DataSet<NodeRecord>(dataset.nodes)
    const edgesDs = new DataSet<EdgeRecord>(dataset.edges)
    nodesDsRef.current = nodesDs
    edgesDsRef.current = edgesDs
    paintedModeRef.current = { mode: "rest", palette: paletteRef.current, nodesDs }

    const nameIds = dataset.names.map((n) => n.id)
    const textWidthCache = new Map<string, number>()
    const measureTextCached = (ctx: CanvasRenderingContext2D, fontSizeKey: string, label: string): number => {
      const key = `${fontSizeKey}:${label}`
      const cached = textWidthCache.get(key)
      if (cached !== undefined) return cached
      if (textWidthCache.size > 2000) textWidthCache.clear()
      const width = ctx.measureText(label).width
      textWidthCache.set(key, width)
      return width
    }

    const isLarge = dataset.nodes.length > 400

    const data: Data = { nodes: nodesDs as unknown as Data["nodes"], edges: edgesDs as unknown as Data["edges"] }
    const options: Options = {
      // Positions come from the cluster layout, so nothing has to settle.
      physics: { enabled: false },
      interaction: {
        hover: true,
        tooltipDelay: 150,
        hideEdgesOnDrag: true,
        hideEdgesOnZoom: true,
        navigationButtons: false,
        keyboard: false,
      },
      nodes: { shape: "dot", borderWidth: 1.5 },
      edges: {
        arrows: { to: { scaleFactor: 0.45 } },
        smooth: isLarge ? false : { enabled: true, type: "continuous", roundness: 0.2 },
        selectionWidth: 3,
      },
    }

    const network = new Network(containerRef.current, data, options)
    networkRef.current = network

    const frame = requestAnimationFrame(() => {
      // Fit the graph into the area the toolbar leaves free, not under it
      const height = containerRef.current?.clientHeight ?? 0
      network.fit({ animation: false })
      if (height > BAR_RESERVED_PX * 3) {
        network.moveTo({
          scale: network.getScale() * ((height - BAR_RESERVED_PX) / height),
          position: network.getViewPosition(),
          offset: { x: 0, y: BAR_RESERVED_PX / 2 },
          animation: false,
        })
      }
      setPhase("ready")
      setProgress(100)
    })

    // The clusters as places: a tinted ground under each, and bands for the links between them.
    network.on("beforeDrawing", (ctx: CanvasRenderingContext2D) => {
      const palette = paletteRef.current
      const followed = namedRef.current.ids !== null
      ctx.save()
      ctx.lineCap = "round"
      ctx.strokeStyle = palette.dim
      ctx.globalAlpha = followed ? 0.05 : 0.2
      for (const { from, to, width } of dataset.bands) {
        const [dx, dy] = [to.x - from.x, to.y - from.y]
        ctx.lineWidth = width
        ctx.beginPath()
        ctx.moveTo(from.x, from.y)
        ctx.quadraticCurveTo((from.x + to.x) / 2 - dy * 0.12, (from.y + to.y) / 2 + dx * 0.12, to.x, to.y)
        ctx.stroke()
      }
      for (const { x, y, r, color } of dataset.clusters) {
        ctx.beginPath()
        ctx.arc(x, y, r, 0, Math.PI * 2)
        ctx.globalAlpha = 1
        ctx.fillStyle = palette.bgDeep
        ctx.fill()
        ctx.globalAlpha = followed ? 0.05 : 0.11
        ctx.fillStyle = color
        ctx.fill()
      }
      ctx.restore()
    })

    // Names at a constant size on screen: first those of the files being followed, then the
    // clusters, then the best-linked files. A name without room is left out.
    // Also draws the chronological agent trail overlay when Agent Mode & trails are on.
    network.on("afterDrawing", (ctx: CanvasRenderingContext2D) => {
      const palette = paletteRef.current
      const scale = network.getScale()
      const { main, ids: followed } = namedRef.current
      if (dataset.names.length > 0) {
        const positions = network.getPositions(nameIds)
        const fontSize = 11.5 / scale
        const gap = 5 / scale
        const taken: Box[] = []
        ctx.save()
        ctx.textAlign = "center"
        ctx.lineJoin = "round"
        ctx.lineWidth = 3.5 / scale
        ctx.strokeStyle = palette.bgDeep

        const drawNames = (names: typeof dataset.names, weight: number, color: string) => {
          ctx.font = `${weight} ${fontSize}px ${UI_FONT}`
          ctx.textBaseline = "top"
          ctx.fillStyle = color
          for (const { id, label, size } of names) {
            const at = positions[id]
            if (!at) continue
            const half = measureTextCached(ctx, `${weight} ${fontSize.toFixed(2)}`, label) / 2 + gap
            const y = at.y + size + 3 / scale
            if (!claimSpace({ x0: at.x - half, x1: at.x + half, y0: y, y1: y + 16 / scale }, taken)) continue
            ctx.strokeText(label, at.x, y)
            ctx.fillText(label, at.x, y)
          }
        }

        if (followed) {
          drawNames(dataset.names.filter((n) => n.id === main), 600, palette.cream)
          drawNames(dataset.names.filter((n) => n.id !== main && followed.has(n.id)), 500, palette.cream)
        }

        const clusterFontSize = 15 / scale
        ctx.font = `600 ${clusterFontSize}px ${UI_FONT}`
        ctx.textBaseline = "bottom"
        ctx.fillStyle = followed ? palette.dim : palette.cream
        for (const { label, x, y, r } of dataset.clusters) {
          const half = measureTextCached(ctx, `cluster ${clusterFontSize.toFixed(2)}`, label) / 2 + gap
          const bottom = y - r - 4 / scale
          if (!claimSpace({ x0: x - half, x1: x + half, y0: bottom - 18 / scale, y1: bottom }, taken)) continue
          ctx.strokeText(label, x, bottom)
          ctx.fillText(label, x, bottom)
        }

        if (!followed) {
          drawNames(scale > ALL_NAMES_SCALE ? dataset.names : dataset.names.slice(0, LANDMARK_LABELS), 500, palette.creamDark)
        }
        ctx.restore()
      }

      const overlay = agentOverlayRef.current
      if (!overlay.enabled || overlay.nodeIds.length === 0) return

      const positions = network.getPositions(overlay.nodeIds)
      const invScale = 1 / Math.max(0.05, scale)

      ctx.save()
      ctx.lineCap = "round"
      ctx.lineJoin = "round"

      // 1. Directional curved trail segments with arrowheads
      const badgeAnchors: { seg: TrailSegment; mx: number; my: number }[] = []
      for (const seg of overlay.segments) {
        const p1 = positions[seg.fromPath]
        const p2 = positions[seg.toPath]
        if (!p1 || !p2) continue

        const dx = p2.x - p1.x
        const dy = p2.y - p1.y
        const dist = Math.hypot(dx, dy)
        if (dist < 1) continue

        const nx = -dy / dist
        const ny = dx / dist
        const bend = seg.hasReverse
          ? Math.min(44 * invScale, dist * 0.22)
          : Math.min(18 * invScale, dist * 0.08)
        const cxPt = (p1.x + p2.x) / 2 + nx * bend
        const cyPt = (p1.y + p2.y) / 2 + ny * bend

        const srcR = (dataset.nodeSizeById.get(seg.fromPath) ?? 10) + 2 * invScale
        const tgtR = (dataset.nodeSizeById.get(seg.toPath) ?? 10) + 3.5 * invScale

        const startDx = cxPt - p1.x
        const startDy = cyPt - p1.y
        const startLen = Math.hypot(startDx, startDy) || 1
        const sx = p1.x + (startDx / startLen) * Math.min(srcR, dist * 0.35)
        const sy = p1.y + (startDy / startLen) * Math.min(srcR, dist * 0.35)

        const endDx = p2.x - cxPt
        const endDy = p2.y - cyPt
        const endLen = Math.hypot(endDx, endDy) || 1
        const ux = endDx / endLen
        const uy = endDy / endLen
        const ex = p2.x - ux * Math.min(tgtR, dist * 0.35)
        const ey = p2.y - uy * Math.min(tgtR, dist * 0.35)

        const alpha = seg.isEdit
          ? 0.45 + seg.alpha * 0.55
          : 0.22 + seg.alpha * 0.48

        ctx.save()
        ctx.globalAlpha = alpha
        ctx.strokeStyle = seg.color
        ctx.lineWidth = (seg.isEdit ? 2.6 : 1.75) * invScale
        ctx.setLineDash(seg.isEdit ? [] : [7 * invScale, 5 * invScale])
        ctx.beginPath()
        ctx.moveTo(sx, sy)
        ctx.quadraticCurveTo(cxPt, cyPt, ex, ey)
        ctx.stroke()

        // Solid directional arrowhead
        ctx.setLineDash([])
        ctx.fillStyle = seg.color
        const arrowLen = (seg.isEdit ? 9.5 : 8) * invScale
        const arrowHalfW = (seg.isEdit ? 4.8 : 3.9) * invScale
        const bx = ex - ux * arrowLen
        const by = ey - uy * arrowLen
        ctx.beginPath()
        ctx.moveTo(ex, ey)
        ctx.lineTo(bx - uy * arrowHalfW, by + ux * arrowHalfW)
        ctx.lineTo(bx + uy * arrowHalfW, by - ux * arrowHalfW)
        ctx.closePath()
        ctx.fill()
        ctx.restore()

        const mx = 0.25 * sx + 0.5 * cxPt + 0.25 * ex
        const my = 0.25 * sy + 0.5 * cyPt + 0.25 * ey
        badgeAnchors.push({ seg, mx, my })
      }

      // 2. Numbered step badges (#1, #1, #3), newest first so recent steps win collisions
      if (overlay.numbered && badgeAnchors.length > 0) {
        const badgeFontSize = 10 * invScale
        const badgeFontKey = badgeFontSize.toFixed(2)
        ctx.font = `600 ${badgeFontSize}px ${UI_FONT}`
        ctx.textAlign = "center"
        ctx.textBaseline = "middle"
        const placedBadges: Box[] = []
        const padX = 5 * invScale
        const pillH = 15 * invScale

        for (let i = badgeAnchors.length - 1; i >= 0; i--) {
          const { seg, mx, my } = badgeAnchors[i]
          const textW = measureTextCached(ctx, badgeFontKey, seg.label)
          const pillW = textW + padX * 2
          const box = {
            x0: mx - pillW / 2,
            x1: mx + pillW / 2,
            y0: my - pillH / 2,
            y1: my + pillH / 2,
          }
          if (!claimSpace(box, placedBadges)) continue

          ctx.save()
          ctx.globalAlpha = seg.isEdit ? 0.96 : 0.85
          drawRoundedPill(ctx, box.x0, box.y0, pillW, pillH, pillH / 2)
          ctx.fillStyle = palette.bgCard
          ctx.fill()
          ctx.lineWidth = (seg.isEdit ? 1.25 : 0.9) * invScale
          ctx.strokeStyle = seg.color
          ctx.stroke()
          ctx.fillStyle = palette.cream
          ctx.fillText(seg.label, mx, my + 0.5 * invScale)
          ctx.restore()
        }
      }

      ctx.restore()
    })

    network.on("click", (params: { nodes: string[] }) => {
      const id = params.nodes[0]
      if (!id) {
        selectFileRef.current(null, null)
        return
      }
      // Symbol nodes (function/type/class) route their selection to the
      // owning file: same UX as clicking the file dot directly.
      const path = dataset.nodeIdToPath.get(id) ?? id
      const idx = pathIndex.get(path)
      selectFileRef.current(path, idx ?? null)
    })

    network.on("doubleClick", (params: { nodes: string[] }) => {
      const id = params.nodes[0]
      if (!id) return
      const path = dataset.nodeIdToPath.get(id) ?? id
      const idx = pathIndex.get(path)
      selectFileRef.current(path, idx ?? null)
      openCodeViewerRef.current(path)
    })

    network.on("hoverNode", (params: { node: string }) => {
      if (containerRef.current) containerRef.current.style.cursor = "pointer"
      const path = dataset.nodeIdToPath.get(params.node) ?? params.node
      const idx = pathIndex.get(path)
      hoverFileRef.current(path, idx ?? null)
    })
    network.on("blurNode", () => {
      if (containerRef.current) containerRef.current.style.cursor = "default"
      hoverFileRef.current(null, null)
    })

    return () => {
      cancelAnimationFrame(frame)
      network.destroy()
      networkRef.current = null
      nodesDsRef.current = null
      edgesDsRef.current = null
    }
  }, [dataset, pathIndex])

  // Trace set: BFS from selected entry point through the visible adjacency.
  // Cheap (just runtime traversal: no algorithms here, no computation per render).
  const traceSet = useMemo(() => {
    if (!traceFrom) return null
    const adj = dataset.outAdj
    const visited = new Set<string>([traceFrom])
    const depths = new Map<string, number>([[traceFrom, 0]])
    const queue: string[] = [traceFrom]
    let head = 0
    while (head < queue.length) {
      const cur = queue[head++]
      const d = depths.get(cur) ?? 0
      if (d >= traceDepth) continue
      const targets = adj.get(cur)
      if (!targets) continue
      for (const t of targets) {
        if (visited.has(t)) continue
        visited.add(t)
        depths.set(t, d + 1)
        queue.push(t)
      }
    }
    return { nodes: visited, depths }
  }, [traceFrom, traceDepth, dataset.outAdj])

  // Combined paint effect: trace beats selection beats rest-state.
  useEffect(() => {
    const nodes = nodesDsRef.current
    const edges = edgesDsRef.current
    if (!edges || !nodes) return

    if (traceSet) {
      const { nodes: traced } = traceSet
      namedRef.current = { main: traceFrom, ids: traced }
      const nodeUpdates: Partial<NodeRecord>[] = []
      nodes.forEach((n) => {
        if (n.id === traceFrom) {
          nodeUpdates.push({
            id: n.id,
            color: { background: palette.cream, border: ACCENT, highlight: { background: palette.cream, border: ACCENT } },
          })
        } else if (traced.has(n.id)) {
          nodeUpdates.push({
            id: n.id,
            color: { background: n.baseColor, border: ACCENT, highlight: { background: palette.cream, border: ACCENT } },
          })
        } else {
          nodeUpdates.push({
            id: n.id,
            color: { background: `${n.baseColor}33`, border: `${n.baseColor}33`, highlight: { background: palette.cream, border: n.baseColor } },
          })
        }
      })
      if (nodeUpdates.length > 0) nodes.update(nodeUpdates)

      const edgeUpdates: Partial<EdgeRecord>[] = []
      edges.forEach((e) => {
        const inTrace = traced.has(e.from) && traced.has(e.to)
        if (inTrace) {
          edgeUpdates.push({ id: e.id, color: { color: e.baseColor, opacity: 0.55 }, width: 1.2, hidden: false, arrows: "to" })
        } else {
          edgeUpdates.push({ id: e.id, ...faded(e) })
        }
      })
      if (edgeUpdates.length > 0) edges.update(edgeUpdates)
      paintedModeRef.current = { mode: "trace", palette, nodesDs: nodes }
      return
    }

    // No selection: paint everything at rest state, with search non-matches dimmed.
    if (!selectedFile) {
      const nextMode = pickedFiles ? "search" : "rest"
      namedRef.current = { main: null, ids: pickedFiles }
      const prev = paintedModeRef.current
      if (nextMode === "rest" && prev.mode === "rest" && prev.palette === palette && prev.nodesDs === nodes) {
        return
      }
      const idToPath = dataset.nodeIdToPath
      const matches = (id: string) => !pickedFiles || pickedFiles.has(idToPath.get(id) ?? id)
      const nodeRestore: Partial<NodeRecord>[] = []
      nodes.forEach((n) => {
        const c = matches(n.id) ? n.baseColor : `${n.baseColor}26`
        nodeRestore.push({
          id: n.id,
          color: { background: c, border: c, highlight: { background: palette.cream, border: n.baseColor } },
        })
      })
      if (nodeRestore.length > 0) nodes.update(nodeRestore)

      const edgeRestore: Partial<EdgeRecord>[] = []
      edges.forEach((e) => {
        const lit = matches(e.from) && matches(e.to)
        edgeRestore.push({
          id: e.id,
          ...(lit ? { color: { color: e.baseColor, opacity: REST_EDGE_OPACITY }, width: 1, hidden: e.crosses && !pickedFiles, arrows: "" } : faded(e)),
        })
      })
      if (edgeRestore.length > 0) edges.update(edgeRestore)
      paintedModeRef.current = { mode: nextMode, palette, nodesDs: nodes }
      return
    }

    // A file is selected. Symbol nodes use IDs like `path::fn::name`, so
    // we resolve membership through `dataset.nodeIdToPath` rather than
    // string-matching on the node id. An edge "touches the selection"
    // when at least one endpoint's owning file is the selected file,
    // that catches calls between any two symbols where one of them
    // lives in the selected file.
    const idToPath = dataset.nodeIdToPath
    const touchedNodes = new Set<string>()
    const incoming = new Set<string>()
    const outgoing = new Set<string>()
    edges.forEach((e) => {
      const fromFile = idToPath.get(e.from) ?? e.from
      const toFile = idToPath.get(e.to) ?? e.to
      if (fromFile === selectedFile) {
        outgoing.add(e.id)
        touchedNodes.add(e.from)
        touchedNodes.add(e.to)
      } else if (toFile === selectedFile) {
        incoming.add(e.id)
        touchedNodes.add(e.from)
        touchedNodes.add(e.to)
      }
    })
    // Always include the selected file's own symbols in the highlighted set
    // so they stay bright even when none of their edges escape the file.
    nodes.forEach((n) => {
      if ((idToPath.get(n.id) ?? n.id) === selectedFile) touchedNodes.add(n.id)
    })

    namedRef.current = { main: selectedFile, ids: touchedNodes }

    // Paint nodes: bright for touched, dimmed but visible for the rest
    // (~25% alpha: high enough to keep architectural context, low enough
    // to make the selection's neighborhood pop).
    const nodeUpdates: Partial<NodeRecord>[] = []
    nodes.forEach((n) => {
      if (touchedNodes.has(n.id)) {
        nodeUpdates.push({
          id: n.id,
          color: { background: n.baseColor, border: n.baseColor, highlight: { background: palette.cream, border: n.baseColor } },
        })
      } else {
        nodeUpdates.push({
          id: n.id,
          color: { background: `${n.baseColor}40`, border: `${n.baseColor}40`, highlight: { background: palette.cream, border: n.baseColor } },
        })
      }
    })
    if (nodeUpdates.length > 0) nodes.update(nodeUpdates)

    // Paint edges: red outgoing, blue incoming, dimmed gray for the rest.
    const edgeUpdates: Partial<EdgeRecord>[] = []
    edges.forEach((e) => {
      if (outgoing.has(e.id)) {
        edgeUpdates.push({ id: e.id, color: { color: OUTGOING_COLOR, opacity: 0.95 }, width: 1.6, hidden: false, arrows: "to" })
      } else if (incoming.has(e.id)) {
        edgeUpdates.push({ id: e.id, color: { color: INCOMING_COLOR, opacity: 0.95 }, width: 1.6, hidden: false, arrows: "to" })
      } else {
        edgeUpdates.push({ id: e.id, ...faded(e) })
      }
    })
    if (edgeUpdates.length > 0) edges.update(edgeUpdates)
    paintedModeRef.current = { mode: "selection", palette, nodesDs: nodes }
  }, [selectedFile, traceFrom, traceSet, dataset.nodeIdToPath, pickedFiles, palette, ACCENT])

  const focusCluster = (ids: string[]) => {
    networkRef.current?.fit({ nodes: ids, animation: { duration: 600, easingFunction: "easeInOutQuad" } })
  }

  const focusFile = (path: string) => {
    const network = networkRef.current
    if (!network) return
    network.focus(path, { scale: 1.4, animation: { duration: 500, easingFunction: "easeInOutQuad" } })
    network.selectNodes([path])
    const idx = pathIndex.get(path)
    selectFile(path, idx ?? null)
  }

  return (
    <div className="absolute inset-0 bg-(--bg-deep)">
      <div ref={containerRef} className="absolute inset-0" />
      {agentMode && phase === "ready" && (
        <AgentMarkers sessions={sessions} profiles={profiles} places={dataset.visibleIds} locate={locateNode} />
      )}

      {networkLoading && (
        <div
          role="status"
          aria-live="polite"
          className="absolute inset-0 z-20 flex items-center justify-center bg-[color-mix(in_srgb,var(--bg-deep)_75%,transparent)]"
        >
          <span className="text-[13px] text-(--cream)">
            Loading network graph…
          </span>
        </div>
      )}

      {!networkLoading && networkError && (
        <div
          role="alert"
          className="absolute inset-0 z-20 flex items-center justify-center bg-[color-mix(in_srgb,var(--bg-deep)_85%,transparent)] p-6"
        >
          <div className="max-w-sm text-center">
            <p className="text-[13px] font-medium text-(--cream)">The network could not be loaded</p>
            <p className="mt-1 text-[12px] text-(--muted)">{networkError}</p>
          </div>
        </div>
      )}

      {phase === "ready" && dataset.nodes.length > 0 && (
        <div className="pointer-events-none absolute bottom-4 left-4">
          <span className="flex items-center gap-3 text-[12px] text-(--cream-dark)">
            <span>
              {dataset.landmarkFileCount < snapshot.files.length
                ? `${dataset.landmarkFileCount.toLocaleString()} ${dataset.landmarkFileCount >= MAX_NETWORK_NODES ? "best-linked " : ""}of ${snapshot.files.length.toLocaleString()} files`
                : `${dataset.landmarkFileCount.toLocaleString()} files`}
            </span>
            <span>{dataset.edges.length.toLocaleString()} links</span>
            <span>{dataset.clusters.filter((c) => c.id !== NO_CLUSTER).length} clusters</span>
          </span>
        </div>
      )}

      {phase === "ready" && traceFrom && (
        <div className="absolute top-16 left-1/2 -translate-x-1/2 z-10 flex items-center gap-3 rounded-full glass-float py-1.5 pl-4 pr-2">
          <span className="text-[13px] text-(--cream)">
            Links from <span className="text-(--sev-low)">{traceFrom.split("/").pop()}</span>
          </span>
          {traceSet && (
            <span className="text-[12px] tabular-nums text-(--muted)">
              {(traceSet.nodes.size - 1).toLocaleString()} {traceSet.nodes.size === 2 ? "file" : "files"}
            </span>
          )}
          <div role="group" aria-label="Steps to follow" className="flex items-center gap-0.5">
            <span aria-hidden className="pr-1 text-[12px] text-(--muted)">Steps</span>
            {[1, 2, 3, Infinity].map((d) => (
              <Button
                key={String(d)}
                variant="quiet"
                aria-pressed={traceDepth === d}
                size="xs"
                onClick={() => setTraceDepth(d)}
                className={cx("tabular-nums", traceDepth === d && "bg-(--selected) text-(--cream)")}
              >
                {d === Infinity ? "All" : d}
              </Button>
            ))}
          </div>
          <CloseButton
            size="sm"
            onClick={() => setTraceFrom(null)}
            aria-label="Stop following links"
            title="Stop following links"
          />
        </div>
      )}

      {phase === "ready" && (
        <NetworkTools
          entryPoints={dataset.entryPoints}
          hubs={dataset.hubs}
          clusters={dataset.clusters}
          tracing={traceFrom}
          onFile={focusFile}
          onCluster={focusCluster}
          onTrace={(path) => {
            setTraceFrom(path)
            if (path) networkRef.current?.fit({ animation: { duration: 500, easingFunction: "easeInOutQuad" } })
          }}
        />
      )}
    </div>
  )
}
