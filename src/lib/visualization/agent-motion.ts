import type { AgentEventKind, AgentSession } from "@/lib/tauri"
import { orderedAgentSteps, visibleSessions, type BuildAgentHopsOptions } from "./agent-hops"
import { agentStatus, stepAction, stopWords, type WorkerAction } from "./agent-status"

/** One file an agent worked on. */
export interface AgentStop {
  /** The event's number within its session. */
  seq: number
  path: string
  kind: AgentEventKind
}

export interface AgentRoute {
  key: string
  session: AgentSession
  /** Oldest first, never empty. */
  stops: AgentStop[]
}

/**
 * Where each agent has been, for the agents that belong on the map: the working
 * ones, or during a replay every one that has started by the chosen step. A working
 * agent that has not opened a file of the city yet waits at `home`.
 */
export function agentRoutes(
  sessions: readonly AgentSession[],
  { isKnown, home, ...options }: BuildAgentHopsOptions & { isKnown: (path: string) => boolean; home?: string },
): AgentRoute[] {
  const live = (options.cursor ?? null) === null
  const routes = new Map<string, AgentRoute>()
  for (const { session, event, filePath } of orderedAgentSteps(sessions, options).steps) {
    if ((live && !session.active) || !isKnown(filePath)) continue
    const key = `${session.agent}:${session.id}`
    let route = routes.get(key)
    if (!route) routes.set(key, (route = { key, session, stops: [] }))
    route.stops.push({ seq: event.seq, path: filePath, kind: event.kind })
  }
  if (live && home !== undefined) {
    for (const session of visibleSessions(sessions, options)) {
      const key = `${session.agent}:${session.id}`
      if (session.active && !routes.has(key)) routes.set(key, { key, session, stops: [{ seq: 0, path: home, kind: "command" }] })
    }
  }
  return [...routes.values()]
}

export type WalkerPhase = "arrive" | "work" | "ready" | "travel" | "leave" | "gone"

const ARRIVE_SECONDS = 0.7
/** The crouch and turn before a flight. */
export const READY_SECONDS = 0.18
/** The shortest stay on a building when more files are waiting. */
const DWELL_SECONDS = 0.35
/** How long the landing takes to settle. */
export const LANDING_SECONDS = 0.4
/** How long the trail of a flight takes to burn out after the landing. */
const TRAIL_SECONDS = 1.1
/** An agent that is done cheers for this long before it lifts off. */
const CHEER_SECONDS = 1.2
const MAX_QUEUE = 5

const easeInOut = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2)
const easeOut = (t: number) => 1 - (1 - t) ** 3

/** The part of a flight that still glows, from 0 at its start to 1 at its end. */
export interface FlightTrail {
  tail: number
  head: number
}

/**
 * Moves one agent from file to file. It knows nothing about the view: each view
 * turns `from`, `stop` and `progress` into a place on its own map.
 */
export class AgentWalker {
  phase: WalkerPhase = "arrive"
  /** The file it is on, or on its way to. */
  stop: AgentStop
  /** The file it is coming from while it is `ready` or on its way. */
  from: string
  /** Seconds since the phase began. */
  elapsed = 0
  /** Follow the agent without animation, for people who ask for less motion. */
  instant: boolean

  private queue: AgentStop[] = []
  private done = false
  private legSeconds = 1
  private flown = 0
  private burnt = 1

  constructor(stops: readonly AgentStop[], instant = false) {
    this.stop = stops[stops.length - 1]
    this.from = this.stop.path
    this.instant = instant
  }

  /** How much of the current flight is behind it, eased, 0 to 1. */
  get progress(): number {
    return this.phase === "ready" ? 0 : this.phase === "travel" ? easeInOut(this.flown) : 1
  }

  /** The trail it leaves from `from` to `stop`. It burns out from the start; at 1 nothing is left. */
  get trail(): FlightTrail {
    return { tail: easeInOut(this.burnt), head: this.progress }
  }

  /** How far it has landed when it arrives or leaves: 0 is away, 1 is on the roof. */
  get presence(): number {
    if (this.phase === "arrive") return easeOut(Math.min(1, this.elapsed / ARRIVE_SECONDS))
    if (this.phase === "leave") {
      const lifted = Math.min(1, Math.max(0, this.elapsed - CHEER_SECONDS) / ARRIVE_SECONDS)
      return 1 - lifted ** 3
    }
    return this.phase === "gone" ? 0 : 1
  }

  /** It is somewhere else, or about to be, in the next frame. */
  get moving(): boolean {
    if (this.phase === "gone") return false
    return this.phase !== "work" || this.queue.length > 0 || this.done || this.elapsed < LANDING_SECONDS
  }

  /** Takes the session's stops so far; new ones are visited in order. */
  follow(stops: readonly AgentStop[]) {
    this.done = false
    if (this.phase === "leave") {
      const onRoof = this.elapsed < CHEER_SECONDS
      this.elapsed = onRoof ? LANDING_SECONDS : ARRIVE_SECONDS * this.presence
      this.phase = onRoof ? "work" : "arrive"
    }
    const newest = (this.queue.at(-1) ?? this.stop).seq
    const last = stops[stops.length - 1]
    if (last.seq < newest) {
      // A replay moved back, or the log started over.
      this.queue = []
      this.add(last)
      return
    }
    for (const stop of stops) if (stop.seq > newest) this.add(stop)
    this.queue = this.queue.slice(-MAX_QUEUE)
  }

  /** Finishes what is waiting, cheers and goes. */
  leave() {
    this.done = true
  }

  /** `depart` is asked once per flight how many seconds it should take. */
  step(dt: number, depart: (from: string, to: string) => number) {
    if (this.instant) {
      this.burnt = 1
      this.stop = this.queue.pop() ?? this.stop
      this.queue = []
      this.enter(this.done ? "gone" : "work", LANDING_SECONDS)
      return
    }
    // The more files are waiting, the faster it goes.
    const speed = 1 + 0.8 * this.queue.length
    this.elapsed += dt
    this.burnt = Math.min(1, this.burnt + dt / TRAIL_SECONDS)
    switch (this.phase) {
      case "arrive":
        if (this.elapsed >= ARRIVE_SECONDS) this.enter("work")
        break
      case "work": {
        const next = this.elapsed * speed >= DWELL_SECONDS ? this.queue.shift() : undefined
        if (next) {
          this.from = this.stop.path
          this.stop = next
          this.legSeconds = depart(this.from, next.path)
          this.flown = 0
          this.burnt = 1
          this.enter("ready")
        } else if (this.done && this.queue.length === 0 && this.elapsed >= DWELL_SECONDS) {
          this.enter("leave")
        }
        break
      }
      case "ready":
        if (this.elapsed * speed >= READY_SECONDS) this.enter("travel")
        break
      case "travel":
        this.burnt = 0
        this.flown = Math.min(1, this.flown + (dt * speed) / this.legSeconds)
        if (this.flown >= 1) this.enter("work")
        break
      case "leave":
        if (this.elapsed >= CHEER_SECONDS + ARRIVE_SECONDS) this.enter("gone")
        break
    }
  }

  private enter(phase: WalkerPhase, elapsed = 0) {
    this.phase = phase
    this.elapsed = elapsed
  }

  private add(stop: AgentStop) {
    const last = this.queue.at(-1) ?? this.stop
    if (last.path !== stop.path) this.queue.push(stop)
    else if (this.queue.length > 0) this.queue[this.queue.length - 1] = stop
    else this.stop = stop
  }
}

export interface CrewMember {
  key: string
  session: AgentSession
  /** Lowest free number, kept for life: agents on the same roof stand apart. */
  slot: number
  walker: AgentWalker
}

/** Matches the agents on the map to the current routes. Agents without one leave. */
export function updateCrew(
  crew: readonly CrewMember[],
  routes: readonly AgentRoute[],
  instant = false,
): CrewMember[] {
  const byKey = new Map(routes.map((route) => [route.key, route]))
  const next: CrewMember[] = []
  for (const member of crew) {
    if (member.walker.phase === "gone") continue
    member.walker.instant = instant
    const route = byKey.get(member.key)
    if (route) member.walker.follow(route.stops)
    else member.walker.leave()
    byKey.delete(member.key)
    next.push(route ? { ...member, session: route.session } : member)
  }
  for (const { key, session, stops } of byKey.values()) {
    let slot = 0
    while (next.some((member) => member.slot === slot)) slot += 1
    next.push({ key, session, slot, walker: new AgentWalker(stops, instant) })
  }
  return next
}

/** What to show an agent doing. `live` is false during a replay. */
export function crewAction({ session, walker }: CrewMember, live: boolean): WorkerAction {
  if (walker.phase === "arrive") return "idle"
  if (walker.phase === "leave" || walker.phase === "gone") return "celebrate"
  if (walker.phase !== "work") return "move"
  // Commands and errors often name no file, so the session says more than the last stop.
  return live && !walker.moving ? agentStatus(session).action : stepAction(walker.stop.kind)
}

/** The same in words, for the name an agent wears. */
export function crewText({ session, walker }: CrewMember, live: boolean): string {
  if (!live) return stopWords(walker.stop.kind, walker.stop.path)
  return walker.phase === "leave" || walker.phase === "gone" ? "Done" : agentStatus(session).text
}

/**
 * How far to step to the side so that agents on or near the same file do not
 * cover each other. `others` are the places already taken.
 */
export function sidestep(
  at: { x: number; y: number },
  others: readonly { x: number; y: number }[],
  gap: { x: number; y: number },
): number {
  let x = at.x
  let side = 0
  for (;;) {
    const taken = others.find((other) => Math.abs(other.x - x) < gap.x - 0.01 && Math.abs(other.y - at.y) < gap.y)
    if (!taken) return x - at.x
    side ||= x < taken.x ? -1 : 1
    x = taken.x + side * gap.x
  }
}

/** A name on screen: the middle of its lower edge, with `y` counted upwards. */
export interface NamePlace {
  x: number
  y: number
  width: number
}

/** The height of a name with the gap above it, in pixels. */
export const NAME_ROW = 23

/** How far a name must rise so that it covers none of the names already placed. */
export function nameRise(name: NamePlace, others: readonly NamePlace[], row = NAME_ROW): number {
  let y = name.y
  for (;;) {
    const covered = others.find(
      (other) => Math.abs(other.x - name.x) < (other.width + name.width) / 2 && Math.abs(other.y - y) < row - 0.01,
    )
    if (!covered) return y - name.y
    y = covered.y + row
  }
}

interface Roof {
  x: number
  z: number
  width: number
  /** Height of the roof. */
  height: number
}

/** Room for the agent's body above a roof it flies over. */
const CLEARANCE = 1.5

/** How far a flight must rise above the straight line between two roofs to clear what stands between them. */
export function flightLift(from: Roof, to: Roof, buildings: Iterable<Roof>): number {
  const dx = to.x - from.x
  const dz = to.z - from.z
  const length = Math.hypot(dx, dz)
  let lift = Math.min(10, 1.45 + length * 0.24)
  if (length === 0) return lift
  for (const b of buildings) {
    const p = ((b.x - from.x) * dx + (b.z - from.z) * dz) / (length * length)
    // The first and last stretch are over the two roofs themselves.
    if (p < 0.1 || p > 0.9) continue
    if (Math.hypot(b.x - from.x - dx * p, b.z - from.z - dz * p) > b.width / 2 + 0.6) continue
    const line = from.height + (to.height - from.height) * p
    lift = Math.max(lift, (b.height + CLEARANCE - line) / Math.sin(p * Math.PI))
  }
  return lift
}
