"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { Network, type Data, type Options } from "vis-network/standalone"
import { DataSet } from "vis-data/standalone"

import type { CitySnapshot, NetworkAnalysis } from "@/lib/types/city"
import { getProjectNetwork } from "@/lib/tauri"
import { isPathHidden, useCityStore } from "./use-city-store"
import { getExtension } from "./extension-filter"
import { DISTRICT_PALETTE, INCOMING_COLOR, UI_FONT, OUTGOING_COLOR, UNKNOWN_COLOR, usePalette } from "@/lib/theme"
import { ChevronLeftIcon, ChevronRightIcon } from "@/components/ui/icons"
import { FileIcon } from "./file-icons"
import { AppIcon } from "@/components/ui/app-icon"
import { Button } from "@/components/base/buttons/button"
import { CloseButton } from "@/components/base/buttons/close-button"
import { cx } from "@/utils/cx"
import { memberOffset, packClusters } from "@/lib/visualization/cluster-layout"
import { resolveAgentMeta, useAgentActivity } from "./use-agent-activity"
import {
  buildActiveAgentNodes,
  buildAgentHops,
  buildAgentTrailKey,
  DEFAULT_MAX_AGENT_HOPS,
  groupTrailHops,
  type ActiveAgentNode,
  type TrailSegment,
} from "@/lib/visualization/agent-2d-trails"

// Communities use the city's district palette, so a cluster reads the same
// colour family here as in the 3D and 2D views. Stable per-rank assignment.
const COMMUNITY_PALETTE = DISTRICT_PALETTE

/** Width the insights panel covers on the right (300px panel + 16px margin). */
const PANEL_RESERVED_PX = 316

interface NodeRecord {
  id: string
  label: string
  color: { background: string; border: string; highlight: { background: string; border: string } }
  size: number
  font: { size: number; color: string }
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
  arrows?: string
  width?: number
  /** Rest colour; `color` is overwritten while a selection or trace is painted. */
  baseColor: string
  /** Rest opacity; links between clusters are fainter than links inside one. */
  restOpacity: number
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

type PanelView = "entries" | "hubs" | "clusters"

/** The lists inside the Insights panel. */
const PANEL_VIEWS: Record<PanelView, { title: string; hint: string }> = {
  entries: { title: "Entry points", hint: "Files that nothing else imports" },
  hubs: { title: "Hubs", hint: "The files most others import" },
  clusters: { title: "Clusters", hint: "Groups of files that import each other" },
}

const panelRow = "flex h-8 items-center gap-2 rounded-[8px] px-2.5 text-left text-[13px] text-(--cream-dark) transition-colors hover:text-(--cream)"

/** How many of the best-connected files get a name tag large enough to read from the overview. */
const LANDMARK_LABELS = 14
/** Communities smaller than this are drawn in a neutral colour. */
const MIN_COLOURED_COMMUNITY = 3
/** Files in a smaller cluster than this are drawn with the cluster they link to most. */
const MIN_CLUSTER = 6
/** Only this many clusters are coloured; more colours than this cannot be told apart. */
const COLOURED_COMMUNITIES = 14
/** Cap nodes/edges for huge repos (e.g. 3k+ files) so the canvas stays smooth. */
const MAX_NETWORK_NODES = 1200
const MAX_NETWORK_EDGES = 3600
/** Links inside a cluster are visible; links between clusters stay faint so they do not hide the dots. */
const CLUSTER_EDGE_OPACITY = 0.3
const CROSS_EDGE_OPACITY = 0.07
/** Distance between neighbouring dots in a cluster, and between two clusters. */
const NODE_SPACING = 72
const CLUSTER_GAP = 90
/** Width / height of the layout; matches a landscape canvas. */
const NETWORK_ASPECT = 1.5
/** Clusters at least this large are named after the folder most of their files are in. */
const MIN_NAMED_CLUSTER = 10

/** The folder most of these files are in, as its last two path segments, skipping names already taken. */
function commonFolder(paths: string[], taken: Set<string>): string | undefined {
  const counts = new Map<string, number>()
  for (const p of paths) {
    const folder = p.split("/").slice(0, -1).slice(-2).join("/") || "root"
    counts.set(folder, (counts.get(folder) ?? 0) + 1)
  }
  return [...counts].sort((a, b) => b[1] - a[1]).find(([folder]) => !taken.has(folder))?.[0]
}

interface NetworkAgentOverlay {
  enabled: boolean
  segments: TrailSegment[]
  activeNodes: ActiveAgentNode[]
  nodeIds: string[]
}

const EMPTY_AGENT_OVERLAY: NetworkAgentOverlay = {
  enabled: false,
  segments: [],
  activeNodes: [],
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
  const ACCENT = palette.lime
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
  const [expandedCommunity, setExpandedCommunity] = useState<number | null>(null)
  const [panelOpen, setPanelOpen] = useState(true)
  const panelOpenRef = useRef(panelOpen)
  panelOpenRef.current = panelOpen
  const [panelView, setPanelView] = useState<PanelView | null>(null)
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
  const hiddenExtensions = useCityStore((s) => s.hiddenExtensions)
  const selectFile = useCityStore((s) => s.selectFile)
  const openCodeViewer = useCityStore((s) => s.openCodeViewer)
  const hoverFile = useCityStore((s) => s.hoverFile)
  const searchQuery = useCityStore((s) => s.searchQuery)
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
      if (hiddenExtensions.has(getExtension(f.path))) continue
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

    // Map community id → rank for color (rank 0 = largest = palette[0])
    const rankByCommunity = new Map<number, number>()
    const sizeByCommunity = new Map<number, number>()
    for (const c of network.communities) {
      rankByCommunity.set(c.id, c.rank)
      sizeByCommunity.set(c.id, c.size)
    }

    // Only the largest clusters get a colour, so each colour means one cluster.
    const colorForCommunity = (id: number): string => {
      const rank = rankByCommunity.get(id) ?? Infinity
      if (rank >= COLOURED_COMMUNITIES || (sizeByCommunity.get(id) ?? 0) < MIN_COLOURED_COMMUNITY) return UNKNOWN_COLOR
      return COMMUNITY_PALETTE[rank]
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

    // The best-connected files get a name tag that stays readable from the overview
    // (drawn after the graph, at a constant size on screen; see the mount effect).
    const fileDegrees = symbolNodes
      .filter((n) => n.kind === "file")
      .map((n) => (n.inDegree ?? 0) + (n.outDegree ?? 0))
      .sort((a, b) => b - a)
    const landmarkDegree = Math.max(3, fileDegrees[Math.min(fileDegrees.length - 1, LANDMARK_LABELS - 1)] ?? 3)
    const landmarks: { id: string; label: string; size: number }[] = []

    // Function/type/class symbols stay anonymous in the rendered view (no
    // label text) to keep the canvas readable; file nodes get their basename.
    const labelFor = (n: { kind: string; label: string; filePath: string }): string => {
      if (n.kind !== "file") return ""
      return shortLabel(n.filePath)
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
      return votes ? { ...c, cid: [...votes].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0] } : c
    })

    // Each cluster is its own round group, best-connected file in the middle.
    const membersByCommunity = new Map<number, CandidateNode[]>()
    for (const c of kept) {
      const members = membersByCommunity.get(c.cid)
      if (members) members.push(c)
      else membersByCommunity.set(c.cid, [c])
    }
    const clusters = [...membersByCommunity].sort((a, b) => b[1].length - a[1].length || a[0] - b[0])
    const circles = packClusters(clusters.map(([, m]) => m.length), NODE_SPACING, CLUSTER_GAP, NETWORK_ASPECT)
    const positionById = new Map<string, { x: number; y: number }>()
    const clusterLabels: { label: string; x: number; y: number }[] = []
    const usedNames = new Set<string>()
    clusters.forEach(([cid, members], i) => {
      const { x, y, r } = circles[i]
      members.sort((a, b) => b.total - a.total || a.sn.id.localeCompare(b.sn.id))
      members.forEach((m, k) => {
        const offset = memberOffset(k, NODE_SPACING)
        positionById.set(m.sn.id, { x: x + offset.x, y: y + offset.y })
      })
      if (cid < 0 || members.length < MIN_NAMED_CLUSTER) return
      const name = commonFolder(members.map((m) => m.sn.filePath), usedNames)
      if (!name) return
      usedNames.add(name)
      clusterLabels.push({ label: name, x, y: y - r })
    })

    const nodes: NodeRecord[] = []
    for (const { sn, total, cid } of kept) {
      const color = cid >= 0 ? colorForCommunity(cid) : UNKNOWN_COLOR
      nodes.push({
        id: sn.id,
        label: labelFor(sn),
        color: {
          background: color,
          border: color,
          highlight: { background: palette.cream, border: color },
        },
        size: sizeFor(sn.kind, total),
        font: { size: sn.kind === "file" ? 11 : 0, color: palette.cream },
        baseColor: color,
        ...positionById.get(sn.id),
      })
      if (sn.kind === "file" && total >= landmarkDegree) {
        landmarks.push({ id: sn.id, label: shortLabel(sn.filePath), size: sizeFor(sn.kind, total) })
      }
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
    for (const e of symbolEdges) {
      if (e.kind === "contains") continue
      if (!visibleIds.has(e.source) || !visibleIds.has(e.target)) continue
      if (e.source === e.target) continue
      const id = `${e.source}->${e.target}`
      if (seenEdge.has(id)) continue
      seenEdge.add(id)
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
      const restOpacity = communityOf.get(e.from) === communityOf.get(e.to) ? CLUSTER_EDGE_OPACITY : CROSS_EDGE_OPACITY
      return {
        id: e.id,
        from: e.from,
        to: e.to,
        color: { color: e.color, opacity: restOpacity },
        baseColor: e.color,
        restOpacity,
        arrows: "to",
        width: 0.8,
      }
    })

    // Filter community summaries to only members that are still visible.
    // Members come pre-sorted by degree desc from the Rust side.
    const communitySummaries = network.communities
      .map((c) => {
        const members = c.members
          .filter((p) => visibleIds.has(p))
          .map((p) => {
            const f = filesByPath.get(p)
            const label = shortLabel(p)
            const degree = f ? (f.inDegree ?? 0) + (f.outDegree ?? 0) : 0
            return { path: p, label, degree }
          })
        const hubs = members.slice(0, 5)
        return {
          id: c.id,
          rank: c.rank,
          color: colorForCommunity(c.id),
          size: members.length,
          members,
          hubs,
        }
      })
      .filter((c) => c.size > 0)

    // Filter entry points + hubs to visible set; data is already pre-ranked.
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

    landmarks.sort((a, b) => b.size - a.size)
    const landmarkFileCount = new Set(nodes.map((n) => nodeFileOf.get(n.id) ?? n.id)).size
    const nodeSizeById = new Map(nodes.map((n) => [n.id, n.size]))

    return {
      nodes,
      edges,
      clusterLabels,
      landmarks,
      landmarkFileCount,
      communityCount: communitySummaries.length,
      communitySummaries,
      entryPoints,
      hubs,
      outAdj,
      nodeIdToPath,
      visibleIds,
      nodeSizeById,
    }
  }, [snapshot, effectiveNetwork, hiddenPaths, hiddenExtensions])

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
  const activeAgentsKey = agentTrailActive
    ? sessions
        .filter((s) => s.active && s.currentFile && !hiddenAgentIds.has(s.agent))
        .map((s) => `${s.id}:${s.agent}:${s.parentSessionId ?? ""}:${s.currentFile}`)
        .sort()
        .join(";") + `|sel=${selectedAgentSessionId ?? ""}`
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
    const nameForAgent = (agentId: string) => resolveAgentMeta(agentId, curProfiles).name

    const { hops } = buildAgentHops(curSessions, {
      selectedSessionId: curSelected,
      hiddenAgentIds: curHidden,
      includeReads: curReads,
      cursor: curCursor,
      maxHops: DEFAULT_MAX_AGENT_HOPS,
    })

    const segments = groupTrailHops(hops, dataset.visibleIds, colorForAgent)
    const activeNodes = buildActiveAgentNodes(
      curSessions,
      dataset.visibleIds,
      curHidden,
      colorForAgent,
      nameForAgent,
      curSelected,
    )

    if (segments.length === 0 && activeNodes.length === 0) {
      return { enabled: true, segments: [], activeNodes: [], nodeIds: [] }
    }

    const idSet = new Set<string>()
    for (const seg of segments) {
      idSet.add(seg.fromPath)
      idSet.add(seg.toPath)
    }
    for (const node of activeNodes) {
      idSet.add(node.path)
    }

    return {
      enabled: true,
      segments,
      activeNodes,
      nodeIds: [...idSet],
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentTrailActive, trailKey, activeAgentsKey, profilesKey, dataset.visibleIds])

  const agentOverlayRef = useRef<NetworkAgentOverlay>(agentOverlay)
  agentOverlayRef.current = agentOverlay

  // Redraw canvas immediately when agent trail overlay toggles or updates
  useEffect(() => {
    networkRef.current?.redraw()
  }, [agentOverlay])

  // Subtle pulsing ring animation only when agent trails are active and an agent is live
  useEffect(() => {
    if (phase !== "ready" || !agentOverlay.enabled || agentOverlay.activeNodes.length === 0) {
      return
    }
    const timer = setInterval(() => {
      if (document.hidden) return
      networkRef.current?.redraw()
    }, 50)
    return () => clearInterval(timer)
  }, [phase, agentOverlay.enabled, agentOverlay.activeNodes.length])

  const pathIndex = useMemo(() => {
    const m = new Map<string, number>()
    for (let i = 0; i < snapshot.files.length; i++) m.set(snapshot.files[i].path, i)
    return m
  }, [snapshot.files])

  // Files the search matches, by the 3D buildings' rule (path, function or type
  // name). Non-matches are dimmed rather than removed: removing them would
  // rebuild the graph .
  const searchMatches = useMemo(() => {
    const q = searchQuery.toLowerCase()
    if (!q) return null
    const matches = new Set<string>()
    for (const f of snapshot.files) {
      if (
        f.path.toLowerCase().includes(q) ||
        f.functions.some((fn) => fn.name.toLowerCase().includes(q)) ||
        f.types.some((t) => t.name.toLowerCase().includes(q))
      ) {
        matches.add(f.path)
      }
    }
    return matches
  }, [searchQuery, snapshot.files])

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

    const landmarkIds = dataset.landmarks.map((l) => l.id)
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
      nodes: { shape: "dot", borderWidth: 1.5, font: { face: UI_FONT, strokeWidth: 3, strokeColor: palette.bgDeep } },
      edges: {
        arrows: { to: { scaleFactor: 0.45 } },
        smooth: isLarge ? false : { enabled: true, type: "continuous", roundness: 0.2 },
        selectionWidth: 3,
      },
    }

    const network = new Network(containerRef.current, data, options)
    networkRef.current = network

    const frame = requestAnimationFrame(() => {
      // Fit the graph into the area the insights panel leaves free, not under it
      const width = containerRef.current?.clientWidth ?? 0
      const reserved = panelOpenRef.current && width > PANEL_RESERVED_PX * 2 ? PANEL_RESERVED_PX : 0
      network.fit({ animation: false })
      if (reserved > 0) {
        network.moveTo({
          scale: network.getScale() * ((width - reserved) / width),
          position: network.getViewPosition(),
          offset: { x: -reserved / 2, y: 0 },
          animation: false,
        })
      }
      setPhase("ready")
      setProgress(100)
    })

    // Name tags for the landmark files, at a constant size on screen. Once the
    // view is zoomed in far enough for the built-in labels to read, those take over.
    // Also draws the chronological agent trail overlay when Agent Mode & trails are on.
    network.on("afterDrawing", (ctx: CanvasRenderingContext2D) => {
      const palette = paletteRef.current
      const scale = network.getScale()
      if (scale <= 0.85 && dataset.landmarks.length > 0) {
        const positions = network.getPositions(landmarkIds)
        const landmarkFontSize = 11.5 / scale
        const landmarkFontKey = landmarkFontSize.toFixed(2)
        ctx.save()
        ctx.font = `600 ${landmarkFontSize}px ${UI_FONT}`
        ctx.textAlign = "center"
        ctx.textBaseline = "top"
        ctx.lineJoin = "round"
        ctx.lineWidth = 3.5 / scale
        ctx.strokeStyle = palette.bgDeep
        ctx.fillStyle = palette.cream
        // Biggest hubs first; a tag that would cover one already drawn is left out
        const placed: { x0: number; x1: number; y0: number; y1: number }[] = []
        const lineHeight = 15 / scale
        ctx.save()
        const clusterFontSize = 15 / scale
        ctx.font = `600 ${clusterFontSize}px ${UI_FONT}`
        ctx.textBaseline = "bottom"
        for (const { label, x, y } of dataset.clusterLabels) {
          const half = measureTextCached(ctx, `cluster${clusterFontSize.toFixed(2)}`, label) / 2 + 6 / scale
          const bottom = y - 4 / scale
          const box = { x0: x - half, x1: x + half, y0: bottom - 18 / scale, y1: bottom }
          if (placed.some((b) => box.x0 < b.x1 && box.x1 > b.x0 && box.y0 < b.y1 && box.y1 > b.y0)) continue
          placed.push(box)
          ctx.strokeText(label, x, bottom)
          ctx.fillText(label, x, bottom)
        }
        ctx.restore()
        ctx.font = `500 ${landmarkFontSize}px ${UI_FONT}`
        ctx.fillStyle = palette.creamDark
        for (const landmark of dataset.landmarks) {
          const at = positions[landmark.id]
          if (!at) continue
          const half = measureTextCached(ctx, landmarkFontKey, landmark.label) / 2 + 4 / scale
          const y = at.y + landmark.size + 3 / scale
          const box = { x0: at.x - half, x1: at.x + half, y0: y, y1: y + lineHeight }
          if (placed.some((b) => box.x0 < b.x1 && box.x1 > b.x0 && box.y0 < b.y1 && box.y1 > b.y0)) continue
          placed.push(box)
          ctx.strokeText(landmark.label, at.x, y)
          ctx.fillText(landmark.label, at.x, y)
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
      if (badgeAnchors.length > 0) {
        const badgeFontSize = 10 * invScale
        const badgeFontKey = badgeFontSize.toFixed(2)
        ctx.font = `600 ${badgeFontSize}px ${UI_FONT}`
        ctx.textAlign = "center"
        ctx.textBaseline = "middle"
        const placedBadges: { x0: number; x1: number; y0: number; y1: number }[] = []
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
          if (
            placedBadges.some(
              (b) => box.x0 < b.x1 && box.x1 > b.x0 && box.y0 < b.y1 && box.y1 > b.y0,
            )
          ) {
            continue
          }
          placedBadges.push(box)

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

      // 3. Subtle pulsing ring around each active agent's currentFile node
      if (overlay.activeNodes.length > 0) {
        const pulse = (performance.now() % 1800) / 1800
        for (const active of overlay.activeNodes) {
          const pos = positions[active.path]
          if (!pos) continue
          const baseR = dataset.nodeSizeById.get(active.path) ?? 12

          ctx.save()
          ctx.setLineDash([])
          // Inner crisp focus ring
          ctx.beginPath()
          ctx.arc(pos.x, pos.y, baseR + 3.5 * invScale, 0, Math.PI * 2)
          ctx.strokeStyle = active.color
          ctx.lineWidth = 2 * invScale
          ctx.globalAlpha = 0.9
          ctx.stroke()

          // Expanding outer pulse ring
          ctx.beginPath()
          ctx.arc(pos.x, pos.y, baseR + (3.5 + pulse * 14) * invScale, 0, Math.PI * 2)
          ctx.strokeStyle = active.color
          ctx.lineWidth = 1.6 * invScale
          ctx.globalAlpha = (1 - pulse) * 0.65
          ctx.stroke()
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

  // Theme switch: recolour labels in place. Node and edge fills are repainted by
  // the paint effect below; neither touches positions or restarts the layout.
  useEffect(() => {
    const network = networkRef.current
    const nodes = nodesDsRef.current
    if (!network || !nodes) return
    network.setOptions({ nodes: { font: { strokeColor: palette.bgDeep } } })
    nodes.update(nodes.map((n) => ({ id: n.id, font: { ...n.font, color: palette.cream } })))
  }, [palette])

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
          edgeUpdates.push({ id: e.id, color: { color: ACCENT, opacity: 0.85 }, width: 1.4 })
        } else {
          edgeUpdates.push({ id: e.id, color: { color: e.baseColor, opacity: 0.04 }, width: 0.3 })
        }
      })
      if (edgeUpdates.length > 0) edges.update(edgeUpdates)
      paintedModeRef.current = { mode: "trace", palette, nodesDs: nodes }
      return
    }

    // No selection: paint everything at rest state, with search non-matches dimmed.
    if (!selectedFile) {
      const nextMode = searchMatches ? "search" : "rest"
      const prev = paintedModeRef.current
      if (nextMode === "rest" && prev.mode === "rest" && prev.palette === palette && prev.nodesDs === nodes) {
        return
      }
      const idToPath = dataset.nodeIdToPath
      const matches = (id: string) => !searchMatches || searchMatches.has(idToPath.get(id) ?? id)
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
        edgeRestore.push({ id: e.id, color: { color: e.baseColor, opacity: lit ? e.restOpacity : 0.04 }, width: lit ? 0.8 : 0.3 })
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
        edgeUpdates.push({ id: e.id, color: { color: OUTGOING_COLOR, opacity: 0.95 }, width: 1.6 })
      } else if (incoming.has(e.id)) {
        edgeUpdates.push({ id: e.id, color: { color: INCOMING_COLOR, opacity: 0.95 }, width: 1.6 })
      } else {
        edgeUpdates.push({ id: e.id, color: { color: e.baseColor, opacity: 0.04 }, width: 0.3 })
      }
    })
    if (edgeUpdates.length > 0) edges.update(edgeUpdates)
    paintedModeRef.current = { mode: "selection", palette, nodesDs: nodes }
  }, [selectedFile, traceFrom, traceSet, dataset.nodeIdToPath, searchMatches, palette, ACCENT])

  // Real clusters only: groups of one or two files are not worth a row
  const clusters = useMemo(() => dataset.communitySummaries.filter((c) => c.size >= MIN_COLOURED_COMMUNITY), [dataset.communitySummaries])

  const focusCommunity = (memberPaths: string[]) => {
    const network = networkRef.current
    if (!network || memberPaths.length === 0) return
    network.fit({ nodes: memberPaths, animation: { duration: 600, easingFunction: "easeInOutQuad" } })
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

      {networkLoading && (
        <div
          role="status"
          aria-live="polite"
          className="absolute inset-0 z-20 flex items-center justify-center bg-[color-mix(in_srgb,var(--bg-deep)_75%,transparent)]"
        >
          <span className="rounded-full bg-(--bg-card) px-4 py-2 text-[13px] text-(--cream) ring-1 ring-white/[0.08]">
            Loading network graph…
          </span>
        </div>
      )}

      {!networkLoading && networkError && (
        <div
          role="alert"
          className="absolute inset-0 z-20 flex items-center justify-center bg-[color-mix(in_srgb,var(--bg-deep)_85%,transparent)] p-6"
        >
          <div className="max-w-sm rounded-[12px] bg-(--bg-card) p-4 text-center ring-1 ring-white/[0.08]">
            <p className="text-[13px] font-medium text-(--cream)">Could not load network graph</p>
            <p className="mt-1 text-[12px] text-(--muted)">{networkError}</p>
          </div>
        </div>
      )}

      {phase === "ready" && dataset.communityCount > 0 && (
        <div className="pointer-events-none absolute bottom-4 left-4 rounded-full bg-[color-mix(in_srgb,var(--bg-deep)_80%,transparent)] px-3 py-1.5 ring-1 ring-white/[0.06]">
          <span className="flex items-center gap-3 text-[12px] text-(--cream-dark)">
            <span>{dataset.landmarkFileCount.toLocaleString()} files</span>
            <span>{dataset.edges.length.toLocaleString()} links</span>
            <span>{clusters.length} clusters</span>
          </span>
        </div>
      )}

      {phase === "ready" && traceFrom && (
        <div className="absolute top-16 left-1/2 -translate-x-1/2 z-10 flex items-center gap-3 rounded-full bg-(--bg-card) px-3.5 py-1.5 shadow-(--shadow-lg) ring-1 ring-[color-mix(in_srgb,var(--sev-low)_45%,transparent)]">
          <span className="size-1.5 rounded-full bg-(--sev-low)" />
          <span className="text-[12px] font-medium text-(--cream)">
            Tracing from <span className="text-(--sev-low)">{traceFrom.split("/").pop()}</span>
          </span>
          <span className="text-[11px] text-(--muted)">
            {traceSet ? `${traceSet.nodes.size - 1} reached` : ""}
          </span>
          <div className="ml-1 flex items-center gap-1 border-l border-(--border-pixel) pl-2">
            <span className="text-[11px] text-(--muted)">depth</span>
            {[1, 2, 3, Infinity].map((d) => (
              <Button
                key={String(d)}
                variant={traceDepth === d ? "primary" : "quiet"}
                size="xs"
                onClick={() => setTraceDepth(d)}
                className={cx(
                  "h-5 px-1.5 text-[11px]",
                  traceDepth === d && "bg-(--sev-low) text-(--bg)",
                )}
              >
                {d === Infinity ? "All" : d}
              </Button>
            ))}
          </div>
          <CloseButton
            size="sm"
            onClick={() => setTraceFrom(null)}
            className="ml-1"
            aria-label="Clear trace"
            title="Clear trace"
          />
        </div>
      )}

      {phase === "ready" && dataset.nodes.length > 0 && (
        <div
          className={`absolute right-3 top-16 flex max-h-[calc(100%-5rem)] w-[300px] flex-col overflow-hidden rounded-[16px] border border-(--border-pixel) bg-(--bg) shadow-(--shadow-lg) transition-transform ${panelOpen ? "translate-x-0" : "translate-x-[316px]"}`}
        >
          {/* Header: the panel's name, or the way back from a list */}
          <div className="flex h-10 shrink-0 items-center gap-1 pl-1.5 pr-1.5">
            {panelView ? (
              <Button
                variant="quiet"
                size="xs"
                leadingIcon={ChevronLeftIcon}
                onClick={() => setPanelView(null)}
                aria-label={`Back to insights from ${PANEL_VIEWS[panelView].title}`}
                className="h-7 min-w-0 px-1.5 text-[13.5px] font-medium text-(--cream)"
              >
                {PANEL_VIEWS[panelView].title}
              </Button>
            ) : (
              <span className="pl-2 text-[13.5px] font-medium text-(--cream)">Insights</span>
            )}
            <span className="flex-1" />
            <CloseButton size="sm" onClick={() => setPanelOpen(false)} aria-label="Hide insights" title="Hide" />
          </div>

          {!panelView ? (
            // The three lists you can go into
            <nav aria-label="Insights" className="px-2 pb-2">
              {(Object.keys(PANEL_VIEWS) as PanelView[]).map((key) => {
                const count = key === "entries" ? dataset.entryPoints.length : key === "hubs" ? dataset.hubs.length : clusters.length
                return (
                  <button
                    key={key}
                    type="button"
                    disabled={count === 0}
                    onClick={() => setPanelView(key)}
                    className="group flex w-full items-center gap-2.5 rounded-[8px] px-2.5 py-2 text-left transition-colors enabled:hover:bg-(--bg-raised) disabled:opacity-50"
                  >
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="text-[13.5px] text-(--cream)">{PANEL_VIEWS[key].title}</span>
                      <span className="truncate text-[11.5px] text-(--muted)">{PANEL_VIEWS[key].hint}</span>
                    </span>
                    <span className="shrink-0 text-[12px] tabular-nums text-(--muted)">{count}</span>
                    <AppIcon icon={ChevronRightIcon} className="size-3 shrink-0 text-(--dim) transition-colors group-hover:text-(--cream-dark)" />
                  </button>
                )
              })}
            </nav>
          ) : (
            <div key={panelView} className="cc-drill-in min-h-0 flex-1 overflow-y-auto px-2 pb-2 scroll-thin">
              {panelView === "entries" &&
                dataset.entryPoints.map((e) => {
                  const isActive = traceFrom === e.path
                  return (
                    <div key={e.path} className={`flex items-center gap-1 rounded-[8px] pr-1 transition-colors ${isActive ? "bg-(--bg-on)" : "hover:bg-(--bg-raised)"}`}>
                      <button type="button" onClick={() => focusFile(e.path)} title={e.path} className={`${panelRow} flex-1`}>
                        <FileIcon name={e.path.split("/").pop() ?? e.path} className="!size-3.5 shrink-0" />
                        <span className="min-w-0 flex-1 truncate">{e.label}</span>
                        <span className="shrink-0 text-[11.5px] tabular-nums text-(--muted)" title={`${e.reachable} files can be reached from here`}>{e.reachable}</span>
                      </button>
                      <Button
                        variant={isActive ? "primary" : "quiet"}
                        size="xs"
                        onClick={() => {
                          setTraceFrom(isActive ? null : e.path)
                          if (!isActive) networkRef.current?.fit({ nodes: [e.path], animation: { duration: 500, easingFunction: "easeInOutQuad" } })
                        }}
                        aria-pressed={isActive}
                        title="Highlight everything this file reaches"
                        className={cx(
                          "shrink-0 rounded-full",
                          isActive && "bg-(--cream) text-(--bg-deep)",
                        )}
                      >
                        {isActive ? "Tracing" : "Trace"}
                      </Button>
                    </div>
                  )
                })}

              {panelView === "hubs" &&
                dataset.hubs.map((h) => (
                  <button key={h.path} type="button" onClick={() => focusFile(h.path)} title={`${h.path}: imported by ${h.inDegree} files`} className={`${panelRow} w-full hover:bg-(--bg-raised) ${selectedFile === h.path ? "bg-(--bg-on)" : ""}`}>
                    <FileIcon name={h.path.split("/").pop() ?? h.path} className="!size-3.5 shrink-0" />
                    <span className="min-w-0 flex-1 truncate">{h.label}</span>
                    <span className="shrink-0 text-[11.5px] tabular-nums text-(--muted)">{h.inDegree}</span>
                  </button>
                ))}

              {panelView === "clusters" &&
                clusters.map((c, index) => {
                  const isExpanded = expandedCommunity === c.id
                  const members = isExpanded ? c.members : c.hubs
                  return (
                    <section key={c.id} className="pb-2">
                      <button type="button" onClick={() => focusCommunity(c.members.map((m) => m.path))} title="Zoom to this cluster" className={`${panelRow} w-full font-medium text-(--cream) hover:bg-(--bg-raised)`}>
                        <span className="size-2.5 shrink-0 rounded-[3px]" style={{ background: c.color }} />
                        <span className="min-w-0 flex-1 truncate">Cluster {index + 1}</span>
                        <span className="shrink-0 text-[11.5px] font-normal tabular-nums text-(--muted)">{c.size} files</span>
                      </button>
                      {members.map((m) => (
                        <button key={m.path} type="button" onClick={() => focusFile(m.path)} title={m.path} className={`${panelRow} w-full pl-7 hover:bg-(--bg-raised) ${selectedFile === m.path ? "bg-(--bg-on)" : ""}`}>
                          <span className="min-w-0 flex-1 truncate">{m.label}</span>
                          <span className="shrink-0 text-[11.5px] tabular-nums text-(--muted)">{m.degree}</span>
                        </button>
                      ))}
                      {c.size > 5 && (
                        <Button
                          variant="quiet"
                          size="xs"
                          onClick={() => setExpandedCommunity(isExpanded ? null : c.id)}
                          className="ml-7 mt-0.5 rounded-full"
                        >
                          {isExpanded ? "Show fewer" : `Show ${c.size - 5} more`}
                        </Button>
                      )}
                    </section>
                  )
                })}
            </div>
          )}
        </div>
      )}

      {phase === "ready" && !panelOpen && dataset.nodes.length > 0 && (
        <Button
          variant="secondary"
          size="small"
          onClick={() => setPanelOpen(true)}
          className="absolute right-3 top-16 rounded-full bg-(--bg-card) px-3.5 text-(--cream-dark) shadow-(--shadow-lg)"
        >
          Insights
        </Button>
      )}
    </div>
  )
}
