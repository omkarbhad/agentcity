import type { AgentEvent, AgentEventKind, AgentSession } from "@/lib/tauri"

export const DEFAULT_MAX_AGENT_HOPS = 150
const MIN_HOP_ALPHA = 0.25

const EDIT_EVENT_KINDS: ReadonlySet<AgentEventKind> = new Set([
  "edit",
  "create",
  "delete",
])

export function isEditEventKind(kind: AgentEventKind): boolean {
  return EDIT_EVENT_KINDS.has(kind)
}

export interface AgentTrailHop {
  fromPath: string
  toPath: string
  /** 1-based chronological step index across the filtered trail. */
  stepIndex: number
  agentId: string
  sessionId: string
  kind: AgentEventKind
  isEdit: boolean
  isSubagentSpawn: boolean
  /** Age decay opacity in [0.25, 1.0], newest hop = 1.0. */
  alpha: number
  /** Original event sequence number on the target event. */
  seq: number
  /** Timestamp (ms) of the target event. */
  tsMs: number
}

export interface AgentTrailWaypoint {
  path: string
  /** Most recent 1-based step index that touched this file. */
  stepIndex: number
  /** All 1-based step indices that touched this file. */
  stepIndices: number[]
  /** Total touches on this file (including collapsed consecutive self-loops). */
  touchCount: number
  agentId: string
  sessionId: string
  kind: AgentEventKind
  isEdit: boolean
  /** Age decay opacity in [0.25, 1.0], newest waypoint = 1.0. */
  alpha: number
}

export interface BuildAgentHopsOptions {
  selectedSessionId?: string | null
  hiddenAgentIds?: ReadonlySet<string>
  includeReads?: boolean
  /**
   * 1-based replay cursor. When null/undefined, renders up to live head.
   * When a number N >= 0, slices chronological file steps to the first N steps.
   */
  cursor?: number | null
  /** Maximum number of hops to retain (newest hops kept). Default 150. */
  maxHops?: number
}

/**
 * A replay and a chosen session show their whole trail, with step numbers.
 * Otherwise the map only shows where each agent works now.
 */
export function showsStepNumbers({
  cursor,
  selectedSessionId,
}: Pick<BuildAgentHopsOptions, "cursor" | "selectedSessionId">): boolean {
  return (cursor ?? null) !== null || (selectedSessionId ?? null) !== null
}

export interface AgentTrailResult {
  hops: AgentTrailHop[]
  waypoints: AgentTrailWaypoint[]
  /** Total file-touch steps across visible sessions before cursor slicing. */
  totalSteps: number
}

export interface OrderedStep {
  session: AgentSession
  event: AgentEvent
  filePath: string
  stepIndex: number
}

export function visibleSessions(
  sessions: readonly AgentSession[],
  options: BuildAgentHopsOptions,
): AgentSession[] {
  const hidden = options.hiddenAgentIds
  const selectedId = options.selectedSessionId ?? null
  return sessions.filter((s) => {
    if (hidden?.has(s.agent)) return false
    if (
      selectedId !== null &&
      s.id !== selectedId &&
      s.parentSessionId !== selectedId
    ) {
      return false
    }
    return true
  })
}

function findParentSpawnFile(parent: AgentSession, spawnTsMs: number): string | null {
  let latestBefore: AgentEvent | null = null
  let firstWithFile: AgentEvent | null = null
  for (const ev of parent.events) {
    if (!ev.filePath) continue
    if (!firstWithFile) firstWithFile = ev
    if (ev.tsMs <= spawnTsMs) {
      if (!latestBefore || ev.tsMs > latestBefore.tsMs || (ev.tsMs === latestBefore.tsMs && ev.seq > latestBefore.seq)) {
        latestBefore = ev
      }
    }
  }
  if (latestBefore?.filePath) return latestBefore.filePath
  if (firstWithFile?.filePath) return firstWithFile.filePath
  return parent.currentFile ?? null
}

/**
 * Deterministic cache key for 3D trail geometry memoization.
 * Uses `session.id + ":" + lastSeq` (and filter options), deliberately ignoring
 * `idleSeconds` so 2.5s idle polls never dispose and rebuild GPU geometry.
 */
export function buildAgentTrailKey(
  sessions: readonly AgentSession[],
  options: BuildAgentHopsOptions = {},
): string {
  const includeReads = options.includeReads ?? true
  const selectedSessionId = options.selectedSessionId ?? null
  const cursor = options.cursor ?? null
  const maxHops = options.maxHops ?? DEFAULT_MAX_AGENT_HOPS
  const hiddenSorted = options.hiddenAgentIds
    ? [...options.hiddenAgentIds].sort().join(",")
    : ""

  const visible = visibleSessions(sessions, options)
  const sessionById = new Map<string, AgentSession>()
  for (const s of sessions) sessionById.set(s.id, s)

  const relevantIds = new Set<string>()
  const relevant: AgentSession[] = []
  for (const s of visible) {
    if (!relevantIds.has(s.id)) {
      relevantIds.add(s.id)
      relevant.push(s)
    }
    if (s.parentSessionId) {
      const parent = sessionById.get(s.parentSessionId)
      if (parent && !relevantIds.has(parent.id)) {
        relevantIds.add(parent.id)
        relevant.push(parent)
      }
    }
  }

  relevant.sort((a, b) => a.id.localeCompare(b.id))
  const sessionPart = relevant
    .map((s) => {
      const lastSeq = s.events.length > 0 ? s.events[s.events.length - 1].seq : 0
      return `${s.id}:${s.agent}:${s.active ? 1 : 0}:${s.parentSessionId ?? ""}:${s.events.length}:${lastSeq}`
    })
    .join(";")

  return `sel=${selectedSessionId ?? ""}|reads=${includeReads ? 1 : 0}|cur=${cursor === null ? "live" : cursor}|max=${maxHops}|hidden=${hiddenSorted}|s=${sessionPart}`
}

/**
 * Every file touched by the visible sessions, oldest first, up to the replay
 * cursor. The trails, the replay slider and the moving agents all count steps
 * with this, so "step 12" is the same moment in each of them.
 */
export function orderedAgentSteps(
  sessions: readonly AgentSession[],
  options: BuildAgentHopsOptions = {},
): { steps: OrderedStep[]; totalSteps: number } {
  const includeReads = options.includeReads ?? true
  const steps: OrderedStep[] = []
  for (const session of visibleSessions(sessions, options)) {
    for (const event of session.events) {
      if (!event.filePath) continue
      if (!includeReads && !isEditEventKind(event.kind)) continue
      steps.push({ session, event, filePath: event.filePath, stepIndex: 0 })
    }
  }
  steps.sort((a, b) => {
    if (a.event.tsMs !== b.event.tsMs) return a.event.tsMs - b.event.tsMs
    if (a.event.seq !== b.event.seq) return a.event.seq - b.event.seq
    return a.session.id.localeCompare(b.session.id)
  })
  steps.forEach((step, i) => {
    step.stepIndex = i + 1
  })
  const cursor = options.cursor ?? null
  return {
    steps: cursor === null ? steps : steps.slice(0, Math.max(0, Math.floor(cursor))),
    totalSteps: steps.length,
  }
}

/**
 * The files to light: the one each working agent is on, or the one a replay stands on.
 */
export function filesInWork(
  sessions: readonly AgentSession[],
  options: BuildAgentHopsOptions = {},
): Set<string> {
  const { steps } = orderedAgentSteps(sessions, options)
  if ((options.cursor ?? null) !== null) return new Set(steps.slice(-1).map((step) => step.filePath))
  const lastFile = new Map(steps.map((step) => [step.session.id, step.filePath]))
  return new Set(
    visibleSessions(sessions, options).flatMap((s) => (s.active ? (s.currentFile ?? lastFile.get(s.id) ?? []) : [])),
  )
}

/**
 * Pure hop & waypoint builder (no Three.js).
 * Turns ordered session events into rooftop-to-rooftop hops, subagent spawn arcs,
 * and deduplicated rooftop waypoints with step indices and age-decay alpha.
 * Live, that is only the last hop of each agent at work and the file it is on.
 */
export function buildAgentHops(
  sessions: readonly AgentSession[],
  options: BuildAgentHopsOptions = {},
): AgentTrailResult {
  const maxHops = Math.max(0, options.maxHops ?? DEFAULT_MAX_AGENT_HOPS)

  const sessionById = new Map<string, AgentSession>()
  for (const s of sessions) sessionById.set(s.id, s)

  const { steps, totalSteps } = orderedAgentSteps(sessions, options)

  // Build intra-session hops, subagent origin arcs, and deduplicated rooftop waypoints
  const prevPathBySession = new Map<string, string>()
  const allHops: AgentTrailHop[] = []
  const waypointMap = new Map<string, AgentTrailWaypoint>()

  for (const step of steps) {
    const { session, event, filePath, stepIndex } = step
    const isEdit = isEditEventKind(event.kind)
    const prevPath = prevPathBySession.get(session.id)

    if (prevPath === undefined) {
      // First file touch of this session: check for subagent spawn origin arc
      if (session.parentSessionId) {
        const parent = sessionById.get(session.parentSessionId)
        if (parent) {
          const parentFile = findParentSpawnFile(parent, event.tsMs)
          if (parentFile && parentFile !== filePath) {
            allHops.push({
              fromPath: parentFile,
              toPath: filePath,
              stepIndex,
              agentId: session.agent,
              sessionId: session.id,
              kind: "subagent",
              isEdit,
              isSubagentSpawn: true,
              alpha: 1,
              seq: event.seq,
              tsMs: event.tsMs,
            })
          }
        }
      }
    } else if (prevPath !== filePath) {
      allHops.push({
        fromPath: prevPath,
        toPath: filePath,
        stepIndex,
        agentId: session.agent,
        sessionId: session.id,
        kind: event.kind,
        isEdit,
        isSubagentSpawn: false,
        alpha: 1,
        seq: event.seq,
        tsMs: event.tsMs,
      })
    }

    prevPathBySession.set(session.id, filePath)

    // Accumulate deduplicated rooftop waypoint (including self-loop touch counts)
    const existing = waypointMap.get(filePath)
    if (existing) {
      existing.stepIndex = stepIndex
      existing.stepIndices.push(stepIndex)
      existing.touchCount += 1
      existing.agentId = session.agent
      existing.sessionId = session.id
      existing.kind = event.kind
      existing.isEdit = existing.isEdit || isEdit
    } else {
      waypointMap.set(filePath, {
        path: filePath,
        stepIndex,
        stepIndices: [stepIndex],
        touchCount: 1,
        agentId: session.agent,
        sessionId: session.id,
        kind: event.kind,
        isEdit,
        alpha: 1,
      })
    }
  }

  if (!showsStepNumbers(options)) {
    const working = new Set(sessions.filter((s) => s.active).map((s) => s.id))
    const lastHop = new Map(allHops.filter((h) => working.has(h.sessionId)).map((h) => [h.sessionId, h]))
    const at = new Set([...prevPathBySession].flatMap(([id, path]) => (working.has(id) ? [path] : [])))
    return { hops: [...lastHop.values()], waypoints: [...waypointMap.values()].filter((w) => at.has(w.path)), totalSteps }
  }

  // Cap hops to newest maxHops and compute age-decay alpha [0.25 .. 1.0]
  const wasCapped = allHops.length > maxHops
  const hops = wasCapped ? allHops.slice(allHops.length - maxHops) : allHops
  const hopCount = hops.length
  for (let i = 0; i < hopCount; i++) {
    hops[i].alpha =
      hopCount <= 1 ? 1.0 : MIN_HOP_ALPHA + (1.0 - MIN_HOP_ALPHA) * (i / (hopCount - 1))
  }

  // Filter & compute alpha for waypoints
  let activePaths: Set<string> | null = null
  if (wasCapped) {
    activePaths = new Set<string>()
    for (const h of hops) {
      activePaths.add(h.fromPath)
      activePaths.add(h.toPath)
    }
  }

  const waypoints = [...waypointMap.values()]
    .filter((w) => !activePaths || activePaths.has(w.path))
    .sort((a, b) => a.stepIndex - b.stepIndex)

  const wpCount = waypoints.length
  for (let i = 0; i < wpCount; i++) {
    waypoints[i].alpha =
      wpCount <= 1 ? 1.0 : MIN_HOP_ALPHA + (1.0 - MIN_HOP_ALPHA) * (i / (wpCount - 1))
  }

  return { hops, waypoints, totalSteps }
}
