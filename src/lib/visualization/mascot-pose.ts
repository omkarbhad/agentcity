import { LANDING_SECONDS, READY_SECONDS, type AgentWalker } from "./agent-motion"
import type { WorkerAction } from "./agent-status"

/** How a face looks at one moment. Distances are in face units, up and right are positive. */
export interface MascotPose {
  /** Height above its place. */
  hop: number
  /** Lean in radians, to the right. */
  tilt: number
  /** Positive is flat and wide, negative tall and thin. */
  squash: number
  /** Turned to the side and up, in radians. */
  turn: number
  nod: number
  /** Where the eyes look. */
  lookX: number
  lookY: number
  /** 1 is open, 0 closed. */
  open: number
  /** 1 for laughing eyes. */
  happy: number
  /** 1 is the resting smile, 0 is none. */
  smile: number
}

const REST: MascotPose = {
  hop: 0,
  tilt: 0,
  squash: 0,
  turn: 0,
  nod: 0,
  lookX: 0,
  lookY: 0,
  open: 1,
  happy: 0,
  smile: 1,
}

const BLINK_EVERY = 3.7
const BLINK_SECONDS = 0.14
const wave = (t: number, perSecond: number, by = 1) => Math.sin(t * perSecond * Math.PI * 2) * by
/** 0 to 1 and back, sharp at the bottom like a bounce. */
const bounce = (t: number, perSecond: number) => Math.abs(Math.sin(t * perSecond * Math.PI))

/** A glance that rests in the middle, then left, then right. */
function glance(t: number): number {
  const at = (t % 5.2) / 5.2
  return at < 0.45 ? 0 : at < 0.68 ? -1 : at < 0.9 ? 1 : 0
}

/** Along a line of text and quickly back to the next one. */
function readAlong(t: number): number {
  const at = (t % 1.6) / 1.6
  return at < 0.82 ? (at / 0.82) * 2 - 1 : 1 - ((at - 0.82) / 0.18) * 2
}

/** The face for what an agent is doing, `t` seconds into its life. It floats, so it never stands quite still. */
export function mascotPose(action: WorkerAction, t: number): MascotPose {
  const pose = {
    ...REST,
    hop: 0.9 + wave(t, 0.4, 0.3),
    squash: wave(t, 0.4, 0.025),
    open: t % BLINK_EVERY > BLINK_EVERY - BLINK_SECONDS ? 0.05 : 1,
  }
  switch (action) {
    case "idle": {
      const aside = glance(t)
      return { ...pose, lookX: aside * 0.7, turn: aside * 0.3 }
    }
    case "think":
      return { ...pose, tilt: 0.09 + wave(t, 0.25, 0.05), turn: 0.32, nod: 0.12, lookX: 0.6, lookY: 0.9, smile: 0.4 }
    case "read": {
      const along = readAlong(t)
      return { ...pose, turn: along * 0.24, nod: -0.1, lookX: along * 0.9, lookY: -0.35, smile: 0.6 }
    }
    case "edit":
      return {
        ...pose,
        hop: 0.7 + bounce(t, 2.6) * 0.35,
        squash: 0.04 * (1 - bounce(t, 2.6)),
        tilt: wave(t, 1.3, 0.05),
        nod: -0.16,
        lookX: wave(t, 1.3, 0.6),
        lookY: -0.7,
        open: pose.open * 0.8,
      }
    case "command":
      return { ...pose, hop: 0.7 + bounce(t, 4) * 0.3, squash: 0.035 * (1 - bounce(t, 4)), nod: -0.08, lookY: -0.3, open: pose.open * 0.9, smile: 0.6 }
    case "subagent":
      return { ...pose, turn: wave(t, 0.6, 0.5), tilt: wave(t, 0.6, -0.06), lookX: wave(t, 0.6, 0.9) }
    case "ask": {
      // Two hops to be seen, then it looks up and waits.
      const at = t % 2.6
      return { ...pose, hop: 0.9 + (at < 1 ? bounce(at, 2) * 2.2 : 0), tilt: wave(t, 0.4, 0.1), nod: 0.2, lookY: 0.5 }
    }
    case "celebrate": {
      const jump = bounce(t, 1.7)
      return {
        ...pose,
        hop: jump * 3.4,
        squash: jump < 0.25 ? 0.14 * (1 - jump * 4) : -0.05,
        tilt: wave(t, 0.85, 0.14),
        nod: 0.12,
        open: 1,
        happy: 1,
        smile: 1.4,
      }
    }
    case "error":
      return { ...pose, tilt: wave(t, 5, 0.05), turn: wave(t, 2.5, 0.35), lookX: wave(t, 2.5, 0.6), nod: -0.1, open: pose.open * 1.15, smile: 0 }
    case "move":
      return { ...pose, nod: 0.08 }
  }
}

/**
 * The pose of an agent on the map: what it is doing, plus the crouch before a
 * flight, the stretch and lean on the way and the squash when it lands.
 * `heading` is where it is going on screen, -1 is left and 1 right.
 */
export function walkerPose(walker: AgentWalker, action: WorkerAction, t: number, heading: number): MascotPose {
  const pose = mascotPose(action, t)
  const { phase, elapsed, presence } = walker
  if (phase === "ready") {
    pose.squash += Math.min(1, elapsed / READY_SECONDS) * 0.2
    pose.lookX = Math.sign(heading)
  } else if (phase === "travel") {
    const arc = flightArc(walker)
    pose.squash -= arc * 0.08
    pose.tilt += heading * arc * 0.32
    pose.lookX = Math.sign(heading)
    pose.turn = heading * 0.6
  } else if (presence < 1) {
    pose.squash -= (1 - presence) * 0.1
  } else if (phase === "work" && elapsed < LANDING_SECONDS) {
    pose.squash += Math.sin((elapsed / LANDING_SECONDS) * Math.PI) * 0.24
  }
  return pose
}

/** How high it is on its way, 0 on a roof and 1 at the top of the arc. */
export const flightArc = (walker: AgentWalker) => Math.sin(walker.progress * Math.PI)

/** Moves `pose` towards `target`, so one action flows into the next. A blink does not wait. */
export function followPose(pose: MascotPose, target: MascotPose, dt: number): MascotPose {
  const part = 1 - Math.exp(-28 * dt)
  for (const key of Object.keys(target) as (keyof MascotPose)[]) pose[key] += (target[key] - pose[key]) * part
  pose.open = target.open
  return pose
}

/** A loose dot around a face: `x` from its middle, `y` up from its place. */
export interface Spark {
  x: number
  y: number
  size: number
  color: string
}

export const SPARK_COUNT = 8
const DUST = "#d5d9e2"
const CONFETTI = ["#ffd23f", "#ff6b6b", "#4dd6a8", "#6ea8fe"]
const sparks = (make: (i: number) => Spark) => Array.from({ length: SPARK_COUNT }, (_, i) => make(i))

/** The dust, specks and confetti around an agent at one moment. */
export function mascotSparks(
  walker: AgentWalker,
  action: WorkerAction,
  t: number,
  { width, height }: { width: number; height: number },
  color: string,
): Spark[] {
  const { phase, elapsed, presence, instant } = walker
  if (instant) return []
  if (presence < 1) {
    return sparks((i) => {
      const age = (t * 2.2 + i / SPARK_COUNT) % 1
      return {
        x: Math.sin(i * 2.4) * width * 0.22,
        y: -1 - age * 7,
        size: (1 - age) * 1.7,
        color: i % 2 ? color : "#ffffff",
      }
    })
  }
  if (action === "celebrate") {
    return sparks((i) => {
      const age = (t * 0.8 + i * 0.37) % 1
      return {
        x: (i / (SPARK_COUNT - 1) - 0.5) * (width + 6) + Math.sin(t * 5 + i) * 0.8,
        y: height + 5 - age * (height + 3),
        size: 1.1 * Math.sin(age * Math.PI),
        color: CONFETTI[i % CONFETTI.length],
      }
    })
  }
  if (phase !== "work") return []
  if (elapsed < LANDING_SECONDS) {
    const u = elapsed / LANDING_SECONDS
    return sparks((i) => {
      const side = i % 2 ? 1 : -1
      return {
        x: side * (width * 0.32 + u * (3 + i * 0.7)),
        y: Math.sin(u * Math.PI) * (0.6 + (i % 3) * 0.7),
        size: 1.5 * (1 - u),
        color: DUST,
      }
    })
  }
  if (action === "edit") {
    return sparks((i) => {
      const age = (t * 1.6 + i / SPARK_COUNT) % 1
      return {
        x: Math.cos(i * 2.1) * (2 + age * width * 0.45),
        y: 0.4 + age * 3.4 - age * age * 4,
        size: 0.9 * (1 - age),
        color: i % 2 ? color : "#ffffff",
      }
    })
  }
  return []
}
