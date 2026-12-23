import { MarkerType, type Edge } from "@xyflow/react"
import type { AgentSession } from "@/lib/tauri"
import {
  buildAgentHops,
  buildAgentTrailKey,
  DEFAULT_MAX_AGENT_HOPS,
  isEditEventKind,
  type AgentTrailHop,
} from "@/lib/visualization/agent-hops"

export { buildAgentHops, buildAgentTrailKey, DEFAULT_MAX_AGENT_HOPS }

export interface TrailSegment {
  id: string
  sessionId: string
  agentId: string
  fromPath: string
  toPath: string
  stepIndices: number[]
  label: string
  color: string
  isEdit: boolean
  isSubagentSpawn: boolean
  alpha: number
  hasReverse: boolean
}

export interface NodeAgentBadge {
  color: string
  name: string
  active: boolean
  edited: boolean
  uncommitted: boolean
}

const EDIT_STROKE_WIDTH = 2.6
const READ_STROKE_WIDTH = 1.8

/**
 * Filters hops to visible paths and merges same-session, same-direction revisits
 * into a single segment with combined step labels (`#1, #3`) so revisits
 * `A -> B -> A -> B` are preserved without stacking duplicate overlapping lines.
 */
export function groupTrailHops(
  hops: readonly AgentTrailHop[],
  visiblePathSet: { has(path: string): boolean },
  colorForAgent: (agentId: string) => string,
): TrailSegment[] {
  interface DraftGroup {
    sessionId: string
    agentId: string
    fromPath: string
    toPath: string
    stepIndices: number[]
    isEdit: boolean
    isSubagentSpawn: boolean
    alpha: number
  }

  const groups = new Map<string, DraftGroup>()
  const directedPairs = new Set<string>()

  for (const hop of hops) {
    if (hop.fromPath === hop.toPath) continue
    if (!visiblePathSet.has(hop.fromPath) || !visiblePathSet.has(hop.toPath)) continue

    directedPairs.add(`${hop.fromPath}\0${hop.toPath}`)
    const key = `${hop.sessionId}\0${hop.fromPath}\0${hop.toPath}`
    const existing = groups.get(key)
    if (existing) {
      existing.stepIndices.push(hop.stepIndex)
      existing.isEdit = existing.isEdit || hop.isEdit
      existing.isSubagentSpawn = existing.isSubagentSpawn || hop.isSubagentSpawn
      existing.alpha = Math.max(existing.alpha, hop.alpha)
    } else {
      groups.set(key, {
        sessionId: hop.sessionId,
        agentId: hop.agentId,
        fromPath: hop.fromPath,
        toPath: hop.toPath,
        stepIndices: [hop.stepIndex],
        isEdit: hop.isEdit,
        isSubagentSpawn: hop.isSubagentSpawn,
        alpha: hop.alpha,
      })
    }
  }

  const segments: TrailSegment[] = []
  for (const g of groups.values()) {
    const id =
      g.stepIndices.length === 1
        ? `agent:${g.sessionId}:${g.stepIndices[0]}`
        : `agent:${g.sessionId}:${g.fromPath}->${g.toPath}:${g.stepIndices.join(",")}`
    const label = g.stepIndices.map((s) => `#${s}`).join(", ")
    const hasReverse = directedPairs.has(`${g.toPath}\0${g.fromPath}`)

    segments.push({
      id,
      sessionId: g.sessionId,
      agentId: g.agentId,
      fromPath: g.fromPath,
      toPath: g.toPath,
      stepIndices: g.stepIndices,
      label,
      color: colorForAgent(g.agentId),
      isEdit: g.isEdit,
      isSubagentSpawn: g.isSubagentSpawn,
      alpha: g.alpha,
      hasReverse,
    })
  }

  return segments
}

/**
 * Converts visible chronological `AgentTrailHop[]` into ReactFlow `Edge[]`
 * with deterministic IDs, revisit merging, edit vs. read-only styling, and
 * step-number pill labels when `numbered`.
 */
export function build2DTrailEdges(
  hops: readonly AgentTrailHop[],
  visiblePathSet: { has(path: string): boolean },
  colorForAgent: (agentId: string) => string,
  numbered = true,
): Edge[] {
  const segments = groupTrailHops(hops, visiblePathSet, colorForAgent)

  return segments.map((seg) => {
    const opacity = seg.isEdit
      ? Number((0.45 + seg.alpha * 0.55).toFixed(3))
      : Number((0.2 + seg.alpha * 0.45).toFixed(3))

    const classParts = [
      "city2d-edge",
      "city2d-agent-edge",
      seg.isEdit ? "city2d-agent-edge-edit" : "city2d-agent-edge-read",
    ]
    if (seg.isSubagentSpawn) classParts.push("city2d-agent-edge-spawn")

    return {
      id: seg.id,
      source: seg.fromPath,
      target: seg.toPath,
      type: "hop",
      sourceHandle: "s",
      targetHandle: "t",
      animated: !seg.isEdit,
      className: classParts.join(" "),
      style: seg.isEdit
        ? {
            stroke: seg.color,
            strokeWidth: EDIT_STROKE_WIDTH,
            opacity,
          }
        : {
            stroke: seg.color,
            strokeWidth: READ_STROKE_WIDTH,
            strokeDasharray: "6 5",
            opacity,
          },
      markerEnd: {
        type: MarkerType.ArrowClosed,
        color: seg.color,
        width: seg.isEdit ? 15 : 13,
        height: seg.isEdit ? 15 : 13,
      },
      label: numbered ? seg.label : undefined,
      labelShowBg: true,
      labelBgPadding: [5, 2],
      labelBgBorderRadius: 999,
      labelStyle: {
        fill: "var(--cream)",
        fontSize: 10,
        fontWeight: 600,
        fontFamily: "var(--font-display)",
      },
      labelBgStyle: {
        fill: "var(--bg-card)",
        fillOpacity: 0.94,
        stroke: seg.color,
        strokeWidth: seg.isEdit ? 1.25 : 0.9,
      },
      zIndex: seg.isEdit ? 1010 : 1005,
    }
  })
}

/**
 * Builds per-file agent indicator badges for 2D `FileNode`s, merging multiple
 * sessions of the same agent on a file and respecting `hiddenAgentIds`.
 */
export function buildNodeAgentBadges(
  sessions: readonly AgentSession[],
  uncommitted: ReadonlySet<string> | readonly string[],
  hiddenAgentIds: ReadonlySet<string>,
  colorForAgent: (agentId: string) => string,
  nameForAgent?: (agentId: string) => string,
): Map<string, NodeAgentBadge[]> {
  const uncommittedSet =
    uncommitted instanceof Set ? uncommitted : new Set<string>(uncommitted)

  const perFile = new Map<string, Map<string, NodeAgentBadge>>()

  const upsert = (
    filePath: string,
    agentId: string,
    active: boolean,
    edited: boolean,
  ) => {
    let byAgent = perFile.get(filePath)
    if (!byAgent) {
      byAgent = new Map<string, NodeAgentBadge>()
      perFile.set(filePath, byAgent)
    }
    const existing = byAgent.get(agentId)
    if (existing) {
      existing.active = existing.active || active
      existing.edited = existing.edited || edited
    } else {
      byAgent.set(agentId, {
        color: colorForAgent(agentId),
        name: nameForAgent ? nameForAgent(agentId) : agentId,
        active,
        edited,
        uncommitted: uncommittedSet.has(filePath),
      })
    }
  }

  for (const session of sessions) {
    if (hiddenAgentIds.has(session.agent)) continue

    for (const file of session.files) {
      const isCurrentActive = session.active && session.currentFile === file.path
      upsert(file.path, session.agent, isCurrentActive, file.edited)
    }

    for (const ev of session.events) {
      if (!ev.filePath) continue
      const isCurrentActive = session.active && session.currentFile === ev.filePath
      upsert(ev.filePath, session.agent, isCurrentActive, isEditEventKind(ev.kind))
    }

    if (session.currentFile) {
      upsert(session.currentFile, session.agent, session.active, false)
    }
  }

  const result = new Map<string, NodeAgentBadge[]>()
  for (const [filePath, byAgent] of perFile) {
    const sorted = [...byAgent.entries()]
      .sort(([idA, a], [idB, b]) => {
        if (a.active !== b.active) return a.active ? -1 : 1
        if (a.edited !== b.edited) return a.edited ? -1 : 1
        return idA.localeCompare(idB)
      })
      .map(([, badge]) => badge)
    result.set(filePath, sorted)
  }

  return result
}

/**
 * Deterministic cache key for `buildNodeAgentBadges` that ignores `idleSeconds`
 * so periodic polls without status or file changes keep referentially stable node data.
 */
export function buildNodeBadgesKey(
  sessions: readonly AgentSession[],
  uncommitted: ReadonlySet<string> | readonly string[],
  hiddenAgentIds: ReadonlySet<string>,
): string {
  const hiddenSorted = [...hiddenAgentIds].sort().join(",")
  const uncommittedSorted = [...uncommitted].sort().join(",")
  const sessionPart = sessions
    .filter((s) => !hiddenAgentIds.has(s.agent))
    .slice()
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((s) => {
      const filesPart = s.files
        .map((f) => `${f.path}:${f.edited ? 1 : 0}`)
        .sort()
        .join(",")
      const lastSeq = s.events.length > 0 ? s.events[s.events.length - 1].seq : 0
      return `${s.id}:${s.agent}:${s.active ? 1 : 0}:${s.currentFile ?? ""}:${s.events.length}:${lastSeq}:${filesPart}`
    })
    .join(";")

  return `h=${hiddenSorted}|u=${uncommittedSorted}|s=${sessionPart}`
}
