"use client"

import { useEffect, useMemo, useRef } from "react"
import { useFrame } from "@react-three/fiber"
import { Html, RoundedBox } from "@react-three/drei"
import * as THREE from "three"
import type { CitySnapshot } from "@/lib/types/city"
import type { AgentEventKind, AgentProfile, AgentSession } from "@/lib/tauri"
import { getBuildingWidth, getRooftopY, ISLAND_PLAZA_Y } from "@/lib/visualization/building-dimensions"
import { useSettings } from "@/lib/settings"
import { THEME } from "@/lib/theme"
import { resolveAgentMeta } from "./use-agent-activity"
import { useCityStore } from "./use-city-store"

interface AgentWorkersProps {
  snapshot: CitySnapshot
  sessions: AgentSession[]
  uncommitted: Set<string>
  profiles?: AgentProfile[]
}

export interface WorkerSite {
  x: number
  z: number
  width: number
  baseY: number
  height: number
}

export type WorkerAction =
  | "idle"
  | "think"
  | "read"
  | "edit"
  | "command"
  | "subagent"
  | "celebrate"
  | "error"

type HeadgearStyle = "headlamp" | "visor" | "gyro-halo" | "ar-cap" | "ridge" | "twin-fin" | "aviator" | "antenna"

const SCAFFOLD_GAP = 0.14
const WORKER_SCALE = 2.05
const HAMMER_RATE = 5.4
const TROUSERS = "#232938"
const SHIRT_INNER = "#191e2a"
const BOOTS = "#141822"
const BOOT_SOLE = "#0b0d13"
const GLOVES = "#1d2230"
const HARD_HAT = "#f5f2eb"
const WALK_SPEED = 19
const SPARK_COUNT = 12
const TRAIL_ORB_COUNT = 6

const ACTION_LABEL: Record<WorkerAction, string> = {
  idle: "ready",
  think: "planning",
  read: "scanning",
  edit: "editing",
  command: "running",
  subagent: "coordinating",
  celebrate: "passed",
  error: "stuck",
}

function eventKindToAction(kind: AgentEventKind | undefined): WorkerAction {
  switch (kind) {
    case "read":
    case "search":
      return "read"
    case "command":
      return "command"
    case "subagent":
      return "subagent"
    case "error":
      return "error"
    case "edit":
    case "create":
    case "delete":
      return "edit"
    default:
      return "idle"
  }
}

export function headgearForAgent(agentId: string): {
  style: HeadgearStyle
  hatColor: string
  accent: string
  strapColor: string
  hairColor: string
} {
  switch (agentId) {
    case "claude":
      return { style: "headlamp", hatColor: HARD_HAT, accent: "#fbbf24", strapColor: "#9a4a2a", hairColor: "#4a3222" }
    case "codex":
      return { style: "visor", hatColor: "#18202c", accent: "#4fc3a1", strapColor: "#1f5f4d", hairColor: "#1f2937" }
    case "antigravity":
      return { style: "gyro-halo", hatColor: "#1e1b4b", accent: "#a5b4fc", strapColor: "#4338ca", hairColor: "#312e81" }
    case "cursor":
      return { style: "ar-cap", hatColor: "#f8fafc", accent: "#38bdf8", strapColor: "#0369a1", hairColor: "#334155" }
    case "opencode":
      return { style: "ridge", hatColor: "#1c1917", accent: "#f59e0b", strapColor: "#92400e", hairColor: "#292524" }
    case "gemini-cli":
      return { style: "twin-fin", hatColor: "#172554", accent: "#60a5fa", strapColor: "#1d4ed8", hairColor: "#1e3a5f" }
    case "copilot":
      return { style: "aviator", hatColor: "#111827", accent: "#a78bfa", strapColor: "#5b21b6", hairColor: "#2e2a3b" }
    case "aider":
      return { style: "headlamp", hatColor: "#fef3c7", accent: "#34d399", strapColor: "#065f46", hairColor: "#3f2e21" }
    case "cline":
    case "roo-code":
      return { style: "antenna", hatColor: "#27272a", accent: "#f472b6", strapColor: "#9d174d", hairColor: "#27272a" }
    case "windsurf":
      return { style: "ar-cap", hatColor: "#0f172a", accent: "#2dd4bf", strapColor: "#115e59", hairColor: "#1e293b" }
    case "goose":
    case "amp":
    case "zed":
      return { style: "ridge", hatColor: "#292524", accent: "#fb923c", strapColor: "#9a3412", hairColor: "#3c2a21" }
    default: {
      const styles: HeadgearStyle[] = ["headlamp", "visor", "gyro-halo", "ar-cap", "ridge", "twin-fin", "aviator", "antenna"]
      let h = 0
      for (let i = 0; i < agentId.length; i++) h = (h * 31 + agentId.charCodeAt(i)) | 0
      return {
        style: styles[Math.abs(h) % styles.length],
        hatColor: HARD_HAT,
        accent: "#e2e8f0",
        strapColor: "#334155",
        hairColor: "#3b2c20",
      }
    }
  }
}

function hashPhase(seed: string): number {
  let h = 0
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) | 0
  return ((Math.abs(h) % 1000) / 1000) * Math.PI * 2
}

function shortestAngleDelta(from: number, to: number): number {
  let d = (to - from) % (Math.PI * 2)
  if (d > Math.PI) d -= Math.PI * 2
  if (d < -Math.PI) d += Math.PI * 2
  return d
}

function damp(current: number, target: number, lambda: number, dt: number): number {
  return THREE.MathUtils.lerp(current, target, 1 - Math.exp(-lambda * dt))
}

/** The twelve edges of a box around a building, as line-segment vertices. */
function pushScaffold(out: number[], site: WorkerSite) {
  const h = site.width / 2 + SCAFFOLD_GAP
  const x0 = site.x - h, x1 = site.x + h, z0 = site.z - h, z1 = site.z + h
  const y0 = site.baseY + 0.02, y1 = site.height + SCAFFOLD_GAP
  const corners = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]]
  for (let i = 0; i < 4; i++) {
    const [ax, az] = corners[i]
    const [bx, bz] = corners[(i + 1) % 4]
    out.push(ax, y0, az, bx, y0, bz, ax, y1, az, bx, y1, bz, ax, y0, az, ax, y1, az)
    for (let y = site.baseY + 2.5; y < y1 - 1; y += 2.5) out.push(ax, y, az, bx, y, bz)
  }
}

function Scaffolds({ sites, color, pulse }: { sites: WorkerSite[]; color: string; pulse: boolean }) {
  const material = useRef<THREE.LineBasicMaterial>(null)
  const geometry = useMemo(() => {
    const points: number[] = []
    sites.forEach((site) => pushScaffold(points, site))
    const g = new THREE.BufferGeometry()
    g.setAttribute("position", new THREE.Float32BufferAttribute(points, 3))
    return g
  }, [sites])
  useEffect(() => () => geometry.dispose(), [geometry])

  useFrame(({ clock }) => {
    if (material.current) material.current.opacity = pulse ? 0.6 + 0.3 * Math.sin(clock.elapsedTime * 2.4) : 0.3
  })

  if (sites.length === 0) return null
  return (
    <lineSegments geometry={geometry} frustumCulled={false}>
      <lineBasicMaterial ref={material} color={color} transparent opacity={0.5} depthWrite={false} toneMapped={false} />
    </lineSegments>
  )
}

export interface AgentWorkerProps {
  agentId: string
  color: string
  name: string
  fileName: string
  action: WorkerAction
  site: WorkerSite
  slotIndex?: number
  slotCount?: number
  scale?: number
  showBadge?: boolean
  faceForward?: boolean
}

interface SmoothPose {
  bodyY: number
  bodyRotX: number
  bodyRotY: number
  bodyRotZ: number
  headRotX: number
  headRotY: number
  headRotZ: number
  armLX: number
  armLZ: number
  forearmLX: number
  armRX: number
  armRZ: number
  forearmRX: number
  legLX: number
  shinLX: number
  legRX: number
  shinRX: number
  wingFlare: number
  wrenchSwing: number
  eyeBlink: number
}

/**
 * Stylized, spring-damped 3D agent builder with RoundedBox sculpted armor & boots,
 * expressive face (blinking eyes, animated brows, mood mouth), hip tool secondary
 * motion, flaring jetpack winglets, and 8 smooth action animations.
 */
export function AgentWorkerCharacter({
  agentId,
  color,
  name,
  fileName,
  action,
  site,
  slotIndex = 0,
  slotCount = 1,
  scale = WORKER_SCALE,
  showBadge = true,
  faceForward = false,
}: AgentWorkerProps) {
  const group = useRef<THREE.Group>(null)
  const body = useRef<THREE.Group>(null)
  const head = useRef<THREE.Group>(null)
  const badgeDivRef = useRef<HTMLDivElement>(null)
  const eyesGroup = useRef<THREE.Group>(null)
  const browL = useRef<THREE.Mesh>(null)
  const browR = useRef<THREE.Mesh>(null)
  const armL = useRef<THREE.Group>(null)
  const forearmL = useRef<THREE.Group>(null)
  const armR = useRef<THREE.Group>(null)
  const forearmR = useRef<THREE.Group>(null)
  const legL = useRef<THREE.Group>(null)
  const shinL = useRef<THREE.Group>(null)
  const legR = useRef<THREE.Group>(null)
  const shinR = useRef<THREE.Group>(null)
  const wingL = useRef<THREE.Group>(null)
  const wingR = useRef<THREE.Group>(null)
  const hipWrench = useRef<THREE.Group>(null)

  // Effects & prop refs
  const ring = useRef<THREE.Mesh>(null)
  const ringMat = useRef<THREE.MeshBasicMaterial>(null)
  const ring2 = useRef<THREE.Mesh>(null)
  const ring2Mat = useRef<THREE.MeshBasicMaterial>(null)
  const flameL = useRef<THREE.Group>(null)
  const flameR = useRef<THREE.Group>(null)
  const landingRing = useRef<THREE.Mesh>(null)
  const landingRingMat = useRef<THREE.MeshBasicMaterial>(null)
  const haloOuter = useRef<THREE.Mesh>(null)
  const haloInner = useRef<THREE.Mesh>(null)
  const scanCone = useRef<THREE.Mesh>(null)
  const scanBar = useRef<THREE.Mesh>(null)
  const holoCube = useRef<THREE.Mesh>(null)
  const consoleBar1 = useRef<THREE.Mesh>(null)
  const consoleBar2 = useRef<THREE.Mesh>(null)
  const consoleBar3 = useRef<THREE.Mesh>(null)
  const consoleBar4 = useRef<THREE.Mesh>(null)
  const relayDrone1 = useRef<THREE.Group>(null)
  const relayDrone2 = useRef<THREE.Group>(null)
  const signalRing1 = useRef<THREE.Mesh>(null)
  const signalRing2 = useRef<THREE.Mesh>(null)
  const errorBeacon = useRef<THREE.Mesh>(null)
  const thinkOrb1 = useRef<THREE.Mesh>(null)
  const thinkOrb2 = useRef<THREE.Mesh>(null)
  const thinkOrb3 = useRef<THREE.Mesh>(null)
  const malletGlow = useRef<THREE.MeshBasicMaterial>(null)
  const chestCore = useRef<THREE.MeshBasicMaterial>(null)
  const sparkRefs = useRef<(THREE.Mesh | null)[]>([])
  const trailOrbRefs = useRef<(THREE.Mesh | null)[]>([])

  const headgear = useMemo(() => headgearForAgent(agentId), [agentId])
  const phaseOffset = useMemo(() => hashPhase(agentId), [agentId])
  const sparkAngles = useMemo(
    () => Array.from({ length: SPARK_COUNT }, (_, i) => (i / SPARK_COUNT) * Math.PI * 2 + 0.3),
    [],
  )

  const position = useRef<THREE.Vector3 | null>(null)
  const yawRef = useRef<number>(0)
  const chargeTimer = useRef<number>(0)
  const landingTimer = useRef<number>(0)
  const jump = useRef<{ from: THREE.Vector3; length: number } | null>(null)
  const pendingJump = useRef<{ from: THREE.Vector3; length: number } | null>(null)
  const step = useMemo(() => new THREE.Vector3(), [])

  const pose = useRef<SmoothPose>({
    bodyY: 0,
    bodyRotX: 0,
    bodyRotY: 0,
    bodyRotZ: 0,
    headRotX: 0,
    headRotY: 0,
    headRotZ: 0,
    armLX: -0.1,
    armLZ: -0.1,
    forearmLX: -0.25,
    armRX: -0.1,
    armRZ: 0.1,
    forearmRX: -0.25,
    legLX: 0,
    shinLX: 0,
    legRX: 0,
    shinRX: 0,
    wingFlare: 0,
    wrenchSwing: 0,
    eyeBlink: 1,
  })

  const stand = useMemo(() => {
    if (faceForward) {
      return new THREE.Vector3(site.x, site.height, site.z)
    }
    const radius = Math.min(0.45, Math.max(0.18, site.width * 0.25))
    const angle = slotCount <= 1 ? Math.PI * 0.25 : Math.PI * 0.25 + (slotIndex / slotCount) * Math.PI * 2
    return new THREE.Vector3(
      site.x + Math.cos(angle) * radius,
      site.height,
      site.z + Math.sin(angle) * radius,
    )
  }, [site, slotIndex, slotCount, faceForward])

  useEffect(() => {
    const p = position.current
    if (p && p.distanceTo(stand) > 0.05) {
      pendingJump.current = { from: p.clone(), length: Math.hypot(stand.x - p.x, stand.z - p.z) }
      chargeTimer.current = 0.14
    }
  }, [stand])

  useFrame(({ clock, camera }, rawDelta) => {
    const g = group.current
    if (!g) return
    if (badgeDivRef.current) {
      const camDist = camera.position.distanceTo(g.position)
      badgeDivRef.current.style.opacity = camDist > 78 ? "0" : "1"
    }
    const dt = Math.min(rawDelta, 0.05)
    if (!position.current) {
      position.current = stand.clone()
      yawRef.current = faceForward ? 0 : Math.atan2(site.x - stand.x, site.z - stand.z)
    }
    const p = position.current
    const t = clock.elapsedTime + phaseOffset

    // Anticipation crouch before launching a jump
    let charging = false
    if (chargeTimer.current > 0) {
      charging = true
      chargeTimer.current = Math.max(0, chargeTimer.current - dt)
      if (chargeTimer.current === 0 && pendingJump.current) {
        jump.current = pendingJump.current
        pendingJump.current = null
      }
    }

    const hop = jump.current
    let targetYaw = faceForward ? 0 : Math.atan2(site.x - p.x, site.z - p.z)
    let scaleY = 1
    let scaleXZ = 1

    // Target pose for smooth exponential damping
    let tBodyY = Math.sin(t * 2.2) * 0.018
    let tBodyRotX = 0
    let tBodyRotY = 0
    let tBodyRotZ = 0
    let tHeadRotX = 0
    let tHeadRotY = 0
    let tHeadRotZ = 0
    let tArmLX = -0.08
    let tArmLZ = -0.12
    let tForearmLX = -0.22
    let tArmRX = -0.08
    let tArmRZ = 0.12
    let tForearmRX = -0.22
    let tLegLX = 0.03
    let tShinLX = 0
    let tLegRX = -0.03
    let tShinRX = 0
    let tWingFlare = 0.05
    let tWrenchSwing = Math.sin(t * 2.2) * 0.06

    if (charging) {
      // Anticipation crouch + jetpack winglets flaring open
      const u = 1 - chargeTimer.current / 0.14
      scaleY = 1 - u * 0.16
      scaleXZ = 1 + u * 0.12
      tBodyY = -0.08
      tBodyRotX = 0.25
      tLegLX = -0.35
      tShinLX = 0.55
      tLegRX = -0.35
      tShinRX = 0.55
      tArmLX = 0.35
      tArmRX = 0.35
      tWingFlare = 0.85
    } else if (hop) {
      step.set(stand.x - p.x, 0, stand.z - p.z)
      const left = step.length()
      const speed = Math.max(WALK_SPEED, hop.length / 1.35)
      const move = Math.min(left, speed * dt)
      if (left > 1e-3) {
        targetYaw = Math.atan2(step.x, step.z)
        p.addScaledVector(step.normalize(), move)
      }
      const progress = hop.length > 1e-3 ? 1 - (left - move) / hop.length : 1
      const arc = Math.sin(progress * Math.PI)
      p.y = THREE.MathUtils.lerp(hop.from.y, stand.y, progress) + arc * Math.min(10, 1.45 + hop.length * 0.24)
      scaleY = 1 + arc * 0.15
      scaleXZ = 1 - arc * 0.075

      const kick = Math.sin(t * 14)
      tBodyRotX = 0.44 * arc
      tHeadRotX = -0.22 * arc
      tLegLX = -0.5 + kick * 0.22
      tShinLX = 0.82
      tLegRX = -0.5 - kick * 0.22
      tShinRX = 0.82
      tArmLX = 0.6 + kick * 0.18
      tArmLZ = -0.28
      tArmRX = 0.6 - kick * 0.18
      tArmRZ = 0.28
      tWingFlare = 1.0
      tWrenchSwing = 0.48

      trailOrbRefs.current.forEach((orb, i) => {
        if (!orb) return
        orb.visible = true
        const lag = (i + 1) * 0.18
        orb.position.set(Math.sin(t * 15 + i * 1.1) * 0.055, 0.34 - lag * 0.32, -0.34 - lag * 0.52)
        const s = Math.max(0.01, (1 - i / TRAIL_ORB_COUNT) * 0.92)
        orb.scale.setScalar(s)
      })

      if (progress >= 1) {
        p.copy(stand)
        jump.current = null
        landingTimer.current = 0.36
      }
    } else {
      p.copy(stand)
      for (const orb of trailOrbRefs.current) if (orb) orb.visible = false

      if (landingTimer.current > 0) {
        landingTimer.current = Math.max(0, landingTimer.current - dt)
        const u = landingTimer.current / 0.36
        const bounce = Math.sin(u * Math.PI)
        scaleY = 1 - bounce * 0.22
        scaleXZ = 1 + bounce * 0.15
        if (landingRing.current && landingRingMat.current) {
          landingRing.current.visible = true
          const spread = 1 - u
          landingRing.current.scale.setScalar(0.8 + spread * 2.6)
          landingRingMat.current.opacity = 0.72 * u
        }
      } else if (landingRing.current) {
        landingRing.current.visible = false
      }

      // 8 rich action animations
      if (action === "idle") {
        const sway = Math.sin(t * 1.3)
        tBodyY = Math.sin(t * 2.4) * 0.022
        tBodyRotZ = sway * 0.045
        tBodyRotY = sway * 0.08
        tHeadRotY = Math.sin(t * 0.9) * 0.32
        tHeadRotZ = Math.cos(t * 1.1) * 0.06
        // Friendly periodic wave every ~7 seconds
        const waveCycle = t % 7.2
        if (waveCycle > 5.4) {
          tArmRX = -2.35
          tArmRZ = 0.35
          tForearmRX = -0.35 + Math.sin(t * 14) * 0.32
        } else {
          tArmLX = -0.05 + sway * 0.08
          tArmRX = -0.05 - sway * 0.08
        }
        tWrenchSwing = sway * 0.14
      } else if (action === "think") {
        // Hand on chin, head tilted, orbiting thought nodes
        tBodyY = Math.sin(t * 1.9) * 0.018
        tBodyRotZ = -0.05
        tHeadRotZ = 0.16 + Math.sin(t * 1.3) * 0.04
        tHeadRotY = Math.sin(t * 0.8) * 0.18
        tHeadRotX = -0.06
        tArmRX = -1.15
        tArmRZ = -0.22
        tForearmRX = -1.25
        tArmLX = -0.2
        tArmLZ = -0.32
        tForearmLX = -0.85
      } else if (action === "read") {
        tBodyY = Math.sin(t * 2.4) * 0.025
        tHeadRotY = Math.sin(t * 1.6) * 0.42
        tHeadRotX = 0.18 + Math.sin(t * 2.9) * 0.05
        tArmLX = -0.78
        tArmLZ = 0.12
        tForearmLX = -0.68
        tArmRX = -0.75 + Math.sin(t * 2.4) * 0.07
        tArmRZ = -0.12
        tForearmRX = -0.7
      } else if (action === "edit") {
        const cycle = ((t * HAMMER_RATE) / (Math.PI * 2)) % 1
        const windup =
          cycle < 0.64
            ? Math.sin((cycle / 0.64) * (Math.PI / 2))
            : Math.cos(((cycle - 0.64) / 0.36) * (Math.PI / 2))
        const strike = 1 - windup
        tBodyY = windup * 0.04 - strike * 0.03
        tBodyRotX = 0.04 + strike * 0.22
        tBodyRotY = -0.14 + windup * 0.26
        tBodyRotZ = -0.05 + windup * 0.1
        tHeadRotX = 0.1 + strike * 0.15
        tArmRX = -0.35 - windup * 1.95
        tArmRZ = 0.16
        tForearmRX = -0.12 - windup * 0.9
        tArmLX = -0.38 + strike * 0.32
        tForearmLX = -0.5
        tLegLX = 0.08
        tLegRX = -0.08
        tWrenchSwing = -0.15 + strike * 0.35
      } else if (action === "command") {
        tBodyRotX = 0.15
        tBodyY = Math.sin(t * 5) * 0.015
        tHeadRotX = 0.22 + Math.sin(t * 3.5) * 0.04
        tHeadRotY = Math.sin(t * 1.8) * 0.2
        tArmLX = -0.7 + Math.sin(t * 24) * 0.07
        tArmLZ = 0.12
        tForearmLX = -0.8 + Math.sin(t * 24) * 0.18
        tArmRX = -0.7 - Math.sin(t * 24) * 0.07
        tArmRZ = -0.12
        tForearmRX = -0.8 - Math.sin(t * 24) * 0.18
      } else if (action === "subagent") {
        tBodyY = Math.sin(t * 2.8) * 0.028
        tBodyRotY = Math.sin(t * 1.2) * 0.14
        tHeadRotY = Math.sin(t * 1.5) * 0.28
        tArmRX = -2.18 + Math.sin(t * 3.5) * 0.08
        tArmRZ = 0.2
        tForearmRX = -0.32
        tArmLX = -0.35
        tForearmLX = -0.55
        tWingFlare = 0.35
      } else if (action === "celebrate") {
        const bounce = Math.abs(Math.sin(t * 6.2))
        tBodyY = bounce * 0.26
        tBodyRotY = Math.sin(t * 3.1) * 0.22
        tHeadRotX = -0.12
        tHeadRotZ = Math.sin(t * 6.2) * 0.1
        tArmLX = -2.45 + Math.sin(t * 12.4) * 0.25
        tArmLZ = -0.35
        tForearmLX = -0.25
        tArmRX = -2.45 - Math.sin(t * 12.4) * 0.25
        tArmRZ = 0.35
        tForearmRX = -0.25
        tLegLX = -bounce * 0.25
        tShinLX = bounce * 0.45
        tLegRX = -bounce * 0.25
        tShinRX = bounce * 0.45
        tWingFlare = 0.45 + bounce * 0.35
        tWrenchSwing = Math.sin(t * 6.2) * 0.3
      } else if (action === "error") {
        tBodyRotZ = Math.sin(t * 13) * 0.07
        tHeadRotY = Math.sin(t * 16) * 0.44
        tArmLX = -1.8 + Math.sin(t * 9) * 0.22
        tArmLZ = -0.28
        tForearmLX = -0.65
        tArmRX = -1.8 - Math.sin(t * 9) * 0.22
        tArmRZ = 0.28
        tForearmRX = -0.65
        tWrenchSwing = Math.sin(t * 13) * 0.28
      }
    }

    // Exponentially damp every joint for silky-smooth transitions!
    const ps = pose.current
    const speed = action === "edit" || action === "command" ? 22 : 13
    ps.bodyY = damp(ps.bodyY, tBodyY, speed, dt)
    ps.bodyRotX = damp(ps.bodyRotX, tBodyRotX, speed, dt)
    ps.bodyRotY = damp(ps.bodyRotY, tBodyRotY, 10, dt)
    ps.bodyRotZ = damp(ps.bodyRotZ, tBodyRotZ, 12, dt)
    ps.headRotX = damp(ps.headRotX, tHeadRotX, 14, dt)
    ps.headRotY = damp(ps.headRotY, tHeadRotY, 14, dt)
    ps.headRotZ = damp(ps.headRotZ, tHeadRotZ, 14, dt)
    ps.armLX = damp(ps.armLX, tArmLX, speed, dt)
    ps.armLZ = damp(ps.armLZ, tArmLZ, 12, dt)
    ps.forearmLX = damp(ps.forearmLX, tForearmLX, speed, dt)
    ps.armRX = damp(ps.armRX, tArmRX, speed, dt)
    ps.armRZ = damp(ps.armRZ, tArmRZ, 12, dt)
    ps.forearmRX = damp(ps.forearmRX, tForearmRX, speed, dt)
    ps.legLX = damp(ps.legLX, tLegLX, 14, dt)
    ps.shinLX = damp(ps.shinLX, tShinLX, 14, dt)
    ps.legRX = damp(ps.legRX, tLegRX, 14, dt)
    ps.shinRX = damp(ps.shinRX, tShinRX, 14, dt)
    ps.wingFlare = damp(ps.wingFlare, tWingFlare, 12, dt)
    ps.wrenchSwing = damp(ps.wrenchSwing, tWrenchSwing, 9, dt)

    const blinkCycle = t % 3.9
    const targetBlink = blinkCycle > 3.74 ? 0.08 : 1
    ps.eyeBlink = damp(ps.eyeBlink, targetBlink, 35, dt)

    // Apply smoothed transforms
    yawRef.current += shortestAngleDelta(yawRef.current, targetYaw) * Math.min(1, dt * 12)
    g.position.copy(p)
    g.rotation.y = yawRef.current
    g.scale.set(scale * scaleXZ, scale * scaleY, scale * scaleXZ)

    if (body.current) {
      body.current.position.y = ps.bodyY
      body.current.rotation.set(ps.bodyRotX, ps.bodyRotY, ps.bodyRotZ)
    }
    if (head.current) head.current.rotation.set(ps.headRotX, ps.headRotY, ps.headRotZ)
    if (eyesGroup.current) eyesGroup.current.scale.y = ps.eyeBlink
    if (armL.current) armL.current.rotation.set(ps.armLX, 0, ps.armLZ)
    if (forearmL.current) forearmL.current.rotation.x = ps.forearmLX
    if (armR.current) armR.current.rotation.set(ps.armRX, 0, ps.armRZ)
    if (forearmR.current) forearmR.current.rotation.x = ps.forearmRX
    if (legL.current) legL.current.rotation.x = ps.legLX
    if (shinL.current) shinL.current.rotation.x = ps.shinLX
    if (legR.current) legR.current.rotation.x = ps.legRX
    if (shinR.current) shinR.current.rotation.x = ps.shinRX
    if (wingL.current) wingL.current.rotation.y = 0.25 + ps.wingFlare * 0.7
    if (wingR.current) wingR.current.rotation.y = -0.25 - ps.wingFlare * 0.7
    if (hipWrench.current) hipWrench.current.rotation.x = ps.wrenchSwing

    // Twin jetpack flames
    const showJet = Boolean(hop)
    if (flameL.current && flameR.current) {
      flameL.current.visible = showJet
      flameR.current.visible = showJet
      if (showJet) {
        flameL.current.scale.set(1, 0.82 + 0.45 * Math.sin(t * 42), 1)
        flameR.current.scale.set(1, 0.82 + 0.45 * Math.cos(t * 38), 1)
      }
    }

    if (chestCore.current) chestCore.current.opacity = 0.75 + 0.25 * Math.sin(t * 4.2)

    // Expressive eyebrows
    if (browL.current && browR.current) {
      if (action === "edit" || action === "command") {
        browL.current.rotation.z = -0.2
        browR.current.rotation.z = 0.2
        browL.current.position.y = 0.068
        browR.current.position.y = 0.068
      } else if (action === "error") {
        browL.current.rotation.z = 0.3
        browR.current.rotation.z = -0.3
        browL.current.position.y = 0.078
        browR.current.position.y = 0.078
      } else if (action === "celebrate") {
        browL.current.rotation.z = 0.14
        browR.current.rotation.z = -0.14
        browL.current.position.y = 0.084
        browR.current.position.y = 0.084
      } else {
        browL.current.rotation.z = 0.06
        browR.current.rotation.z = -0.06
        browL.current.position.y = 0.076 + Math.sin(t * 2) * 0.004
        browR.current.position.y = 0.076 + Math.sin(t * 2) * 0.004
      }
    }

    // Gyro-halo rotation
    if (haloOuter.current) {
      haloOuter.current.rotation.z = t * 2.4
      haloOuter.current.rotation.x = Math.PI / 2 + Math.sin(t * 1.8) * 0.18
    }
    if (haloInner.current) {
      haloInner.current.rotation.z = -t * 3.6
      haloInner.current.rotation.y = Math.cos(t * 2.1) * 0.25
    }

    // Action-specific prop & particle updates (only when grounded)
    if (!hop && action === "edit") {
      const cycle = ((t * HAMMER_RATE) / (Math.PI * 2)) % 1
      const sinceBlow = (cycle + 0.02) % 1
      if (malletGlow.current) {
        malletGlow.current.opacity = 0.55 + (sinceBlow < 0.25 ? (1 - sinceBlow / 0.25) * 0.45 : 0)
      }
      if (ring.current && ringMat.current) {
        ring.current.visible = sinceBlow < 0.7
        const u = Math.min(1, sinceBlow / 0.7)
        ring.current.scale.setScalar(0.8 + u * 2.9)
        ringMat.current.opacity = 0.85 * (1 - u)
      }
      if (ring2.current && ring2Mat.current) {
        const u2 = Math.max(0, Math.min(1, (sinceBlow - 0.1) / 0.7))
        ring2.current.visible = sinceBlow > 0.1 && sinceBlow < 0.8
        ring2.current.scale.setScalar(0.6 + u2 * 2.3)
        ring2Mat.current.opacity = 0.6 * (1 - u2)
      }
      const strikeNum = Math.floor((t * HAMMER_RATE) / (Math.PI * 2))
      sparkRefs.current.forEach((mesh, i) => {
        if (!mesh) return
        const active = sinceBlow < 0.55
        mesh.visible = active
        if (active) {
          const u = sinceBlow / 0.55
          const ang = sparkAngles[i] + strikeNum * 0.9
          const speedMul = 0.7 + (i % 3) * 0.3
          const r = 0.06 + u * 0.55 * speedMul
          const y = 0.08 + Math.sin(u * Math.PI) * (0.36 + (i % 2) * 0.18)
          mesh.position.set(Math.cos(ang) * r, y, 0.44 + Math.sin(ang) * r)
          mesh.scale.setScalar(Math.max(0.01, (1 - u) * 0.95))
          mesh.rotation.set(u * 6, u * 5, u * 3)
        }
      })
    } else if (!hop && action === "celebrate") {
      // Rising celebratory gold/accent star sparks
      sparkRefs.current.forEach((mesh, i) => {
        if (!mesh) return
        mesh.visible = true
        const u = (t * 0.85 + i / SPARK_COUNT) % 1
        const ang = sparkAngles[i] + t * 0.6
        const r = 0.25 + u * 0.45
        mesh.position.set(Math.cos(ang) * r, 0.8 + u * 1.45, Math.sin(ang) * r)
        mesh.scale.setScalar(Math.sin(u * Math.PI) * 0.9)
        mesh.rotation.set(t * 4 + i, t * 3, 0)
      })
      if (ring.current && ringMat.current) {
        const u = (t * 1.2) % 1
        ring.current.visible = true
        ring.current.scale.setScalar(0.8 + u * 2.4)
        ringMat.current.opacity = 0.65 * (1 - u)
      }
      if (ring2.current) ring2.current.visible = false
    } else {
      for (const s of sparkRefs.current) if (s) s.visible = false
      if (ring2.current) ring2.current.visible = false
      if (!hop && action === "read") {
        if (scanCone.current) scanCone.current.rotation.z = Math.sin(t * 2.2) * 0.38
        if (scanBar.current) scanBar.current.position.y = Math.sin(t * 4.5) * 0.07
        if (holoCube.current) {
          holoCube.current.rotation.x = t * 1.4
          holoCube.current.rotation.y = t * 2.1
          holoCube.current.position.y = 0.96 + Math.sin(t * 3.2) * 0.04
        }
        if (ring.current && ringMat.current) {
          const pulse = (t * 0.65) % 1
          ring.current.visible = true
          ring.current.scale.setScalar(0.85 + pulse * 1.9)
          ringMat.current.opacity = 0.45 * (1 - pulse)
        }
      } else if (!hop && action === "error") {
        if (errorBeacon.current) {
          errorBeacon.current.rotation.y = t * 4.5
          errorBeacon.current.scale.setScalar(0.9 + 0.3 * Math.sin(t * 10))
        }
        if (ring.current && ringMat.current) {
          const pulse = (t * 1.6) % 1
          ring.current.visible = true
          ring.current.scale.setScalar(1 + pulse * 2.4)
          ringMat.current.opacity = 0.8 * (1 - pulse)
        }
      } else if (ring.current) {
        ring.current.visible = false
      }
    }

    if (!hop && action === "command") {
      if (consoleBar1.current) consoleBar1.current.scale.x = 0.45 + 0.5 * Math.abs(Math.sin(t * 5.2))
      if (consoleBar2.current) consoleBar2.current.scale.x = 0.35 + 0.6 * Math.abs(Math.sin(t * 6.7 + 1.1))
      if (consoleBar3.current) consoleBar3.current.scale.x = 0.4 + 0.55 * Math.abs(Math.sin(t * 4.3 + 2.3))
      if (consoleBar4.current) consoleBar4.current.scale.x = 0.3 + 0.65 * Math.abs(Math.sin(t * 7.1 + 0.6))
    }

    if (!hop && action === "subagent") {
      if (relayDrone1.current) {
        const orbit = t * 2.3
        relayDrone1.current.position.set(Math.cos(orbit) * 0.58, 1.58 + Math.sin(t * 4.2) * 0.08, Math.sin(orbit) * 0.58)
        relayDrone1.current.rotation.y = -orbit
      }
      if (relayDrone2.current) {
        const orbit2 = -t * 1.8 + 1.5
        relayDrone2.current.position.set(Math.cos(orbit2) * 0.46, 1.85 + Math.cos(t * 3.6) * 0.06, Math.sin(orbit2) * 0.46)
        relayDrone2.current.rotation.y = -orbit2
      }
      if (signalRing1.current) {
        const u = (t * 0.9) % 1
        signalRing1.current.position.y = 1.52 + u * 0.98
        signalRing1.current.scale.setScalar(0.55 + u * 2.4)
        ;(signalRing1.current.material as THREE.MeshBasicMaterial).opacity = 0.85 * (1 - u)
      }
      if (signalRing2.current) {
        const u = (t * 0.9 + 0.5) % 1
        signalRing2.current.position.y = 1.52 + u * 0.98
        signalRing2.current.scale.setScalar(0.55 + u * 2.4)
        ;(signalRing2.current.material as THREE.MeshBasicMaterial).opacity = 0.85 * (1 - u)
      }
    }

    if (!hop && action === "think") {
      if (thinkOrb1.current) thinkOrb1.current.position.y = 1.52 + Math.sin(t * 3.2) * 0.035
      if (thinkOrb2.current) thinkOrb2.current.position.y = 1.66 + Math.sin(t * 3.2 + 0.9) * 0.045
      if (thinkOrb3.current) thinkOrb3.current.position.y = 1.84 + Math.sin(t * 3.2 + 1.8) * 0.055
    }
  })

  const badgeBg = action === "error" ? "#ef4444" : action === "celebrate" ? "#10b981" : color
  const badgeText = action === "error" || action === "celebrate" ? "#ffffff" : "#14130f"

  return (
    <group ref={group} scale={scale}>
      {/* Grounded contact shadow disc */}
      <mesh position={[0, 0.012, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <circleGeometry args={[0.32, 28]} />
        <meshBasicMaterial color="#07090e" transparent opacity={0.38} depthWrite={false} />
      </mesh>

      {/* Landing burst ring */}
      <mesh ref={landingRing} position={[0, 0.025, 0]} rotation={[-Math.PI / 2, 0, 0]} visible={false}>
        <ringGeometry args={[0.18, 0.28, 28]} />
        <meshBasicMaterial ref={landingRingMat} color={headgear.accent} transparent opacity={0} depthWrite={false} toneMapped={false} side={THREE.DoubleSide} />
      </mesh>

      {/* Midair plasma trail orbs */}
      {Array.from({ length: TRAIL_ORB_COUNT }, (_, i) => (
        <mesh
          key={i}
          ref={(el) => {
            trailOrbRefs.current[i] = el
          }}
          visible={false}
        >
          <sphereGeometry args={[0.052, 10, 10]} />
          <meshBasicMaterial color={i % 2 === 0 ? headgear.accent : color} transparent opacity={0.8 - i * 0.11} depthWrite={false} toneMapped={false} />
        </mesh>
      ))}

      {/* Articulated Legs with RoundedBox Boots, Knee Pads, Lug Soles & Heel Glow */}
      {([-1, 1] as const).map((side) => {
        const isLeft = side < 0
        return (
          <group key={side} ref={isLeft ? legL : legR} position={[side * 0.098, 0.43, 0]}>
            <mesh position={[0, -0.09, 0]}>
              <capsuleGeometry args={[0.068, 0.1, 6, 14]} />
              <meshStandardMaterial color={TROUSERS} roughness={0.8} />
            </mesh>
            <group ref={isLeft ? shinL : shinR} position={[0, -0.18, 0]}>
              <RoundedBox args={[0.105, 0.088, 0.045]} radius={0.018} smoothness={2} position={[0, 0, 0.062]}>
                <meshStandardMaterial color={headgear.hatColor} roughness={0.4} metalness={0.22} />
              </RoundedBox>
              <mesh position={[0, -0.085, 0]}>
                <capsuleGeometry args={[0.06, 0.09, 6, 14]} />
                <meshStandardMaterial color={TROUSERS} roughness={0.8} />
              </mesh>
              <RoundedBox args={[0.14, 0.115, 0.22]} radius={0.032} smoothness={2} position={[0, -0.18, 0.036]}>
                <meshStandardMaterial color={BOOTS} roughness={0.5} metalness={0.28} />
              </RoundedBox>
              <RoundedBox args={[0.15, 0.036, 0.236]} radius={0.012} smoothness={2} position={[0, -0.238, 0.038]}>
                <meshStandardMaterial color={BOOT_SOLE} roughness={0.9} />
              </RoundedBox>
              <RoundedBox args={[0.125, 0.072, 0.055]} radius={0.022} smoothness={2} position={[0, -0.184, 0.136]}>
                <meshStandardMaterial color="#94a3b8" roughness={0.25} metalness={0.85} />
              </RoundedBox>
              <mesh position={[0, -0.19, -0.076]}>
                <boxGeometry args={[0.082, 0.024, 0.01]} />
                <meshBasicMaterial color={headgear.accent} toneMapped={false} />
              </mesh>
            </group>
          </group>
        )
      })}

      {/* Upper Body */}
      <group ref={body}>
        {/* Inner shirt + layered sculpted overalls */}
        <mesh position={[0, 0.73, 0]} castShadow>
          <capsuleGeometry args={[0.205, 0.24, 8, 20]} />
          <meshStandardMaterial color={SHIRT_INNER} roughness={0.72} />
        </mesh>
        <mesh position={[0, 0.65, 0]}>
          <capsuleGeometry args={[0.22, 0.22, 8, 20]} />
          <meshStandardMaterial color={color} roughness={0.4} metalness={0.1} />
        </mesh>

        {/* Overall straps + brass clasps */}
        {[-0.105, 0.105].map((x) => (
          <group key={x}>
            <RoundedBox args={[0.058, 0.2, 0.032]} radius={0.01} smoothness={2} position={[x, 0.84, 0.135]} rotation={[0.3, 0, 0]}>
              <meshStandardMaterial color={headgear.strapColor} roughness={0.55} />
            </RoundedBox>
            <RoundedBox args={[0.05, 0.036, 0.028]} radius={0.008} smoothness={2} position={[x, 0.77, 0.186]}>
              <meshStandardMaterial color="#e5bd52" roughness={0.24} metalness={0.84} />
            </RoundedBox>
          </group>
        ))}

        {/* Clipped shoulder walkie-talkie */}
        <group position={[-0.145, 0.86, 0.168]}>
          <RoundedBox args={[0.058, 0.095, 0.044]} radius={0.012} smoothness={2}>
            <meshStandardMaterial color="#181d27" roughness={0.38} metalness={0.45} />
          </RoundedBox>
          <mesh position={[0.016, 0.068, 0]}>
            <cylinderGeometry args={[0.006, 0.006, 0.065, 8]} />
            <meshStandardMaterial color="#64748b" metalness={0.75} roughness={0.3} />
          </mesh>
          <mesh position={[0, 0.022, 0.024]}>
            <boxGeometry args={[0.024, 0.014, 0.006]} />
            <meshBasicMaterial color="#22c55e" toneMapped={false} />
          </mesh>
        </group>

        {/* Neck collar + glowing tech ring */}
        <mesh position={[0, 0.92, 0]}>
          <cylinderGeometry args={[0.135, 0.168, 0.068, 20]} />
          <meshStandardMaterial color="#1b202b" roughness={0.62} metalness={0.22} />
        </mesh>
        <mesh position={[0, 0.948, 0]} rotation={[Math.PI / 2, 0, 0]}>
          <torusGeometry args={[0.14, 0.014, 10, 24]} />
          <meshBasicMaterial color={headgear.accent} toneMapped={false} />
        </mesh>

        {/* Recessed RoundedBox chest reactor plate */}
        <RoundedBox args={[0.165, 0.112, 0.045]} radius={0.018} smoothness={2} position={[0, 0.71, 0.2]}>
          <meshStandardMaterial color="#12161f" roughness={0.28} metalness={0.6} />
        </RoundedBox>
        <RoundedBox args={[0.108, 0.052, 0.014]} radius={0.008} smoothness={2} position={[0, 0.71, 0.224]}>
          <meshBasicMaterial ref={chestCore} color={headgear.accent} transparent opacity={0.9} toneMapped={false} />
        </RoundedBox>

        {/* Layered shoulder pauldrons */}
        {[-0.255, 0.255].map((x) => (
          <group key={x} position={[x, 0.87, 0]}>
            <mesh>
              <sphereGeometry args={[0.105, 16, 14]} />
              <meshStandardMaterial color={headgear.hatColor} roughness={0.34} metalness={0.24} />
            </mesh>
            <mesh position={[x > 0 ? 0.058 : -0.058, 0, 0]} rotation={[0, 0, Math.PI / 2]}>
              <cylinderGeometry args={[0.052, 0.052, 0.032, 14]} />
              <meshBasicMaterial color={headgear.accent} toneMapped={false} />
            </mesh>
          </group>
        ))}

        {/* Utility belt + RoundedBox pouches + hanging swinging hip wrench */}
        <mesh position={[0, 0.48, 0]}>
          <cylinderGeometry args={[0.23, 0.23, 0.082, 20]} />
          <meshStandardMaterial color="#362b22" roughness={0.76} />
        </mesh>
        <RoundedBox args={[0.11, 0.09, 0.046]} radius={0.014} smoothness={2} position={[0, 0.48, 0.222]}>
          <meshStandardMaterial color="#e5bd52" roughness={0.24} metalness={0.85} />
        </RoundedBox>
        <RoundedBox args={[0.056, 0.044, 0.014]} radius={0.008} smoothness={2} position={[0, 0.48, 0.245]}>
          <meshStandardMaterial color="#1e2430" roughness={0.4} metalness={0.5} />
        </RoundedBox>
        {[-0.225, 0.225].map((x) => (
          <group key={x} position={[x, 0.465, 0.02]}>
            <RoundedBox args={[0.072, 0.125, 0.125]} radius={0.016} smoothness={2}>
              <meshStandardMaterial color="#4a392c" roughness={0.8} />
            </RoundedBox>
            <mesh position={[0, 0.036, 0.064]}>
              <boxGeometry args={[0.03, 0.02, 0.01]} />
              <meshStandardMaterial color="#e5bd52" metalness={0.85} roughness={0.25} />
            </mesh>
          </group>
        ))}
        {/* Secondary-motion hanging wrench on left hip */}
        <group ref={hipWrench} position={[-0.24, 0.44, -0.06]}>
          <mesh position={[0, -0.09, 0]}>
            <cylinderGeometry args={[0.014, 0.016, 0.16, 8]} />
            <meshStandardMaterial color="#94a3b8" metalness={0.85} roughness={0.25} />
          </mesh>
          <mesh position={[0, -0.18, 0]} rotation={[0, Math.PI / 2, 0]}>
            <torusGeometry args={[0.032, 0.011, 8, 14, Math.PI * 1.45]} />
            <meshStandardMaterial color="#cbd5e1" metalness={0.85} roughness={0.25} />
          </mesh>
        </group>

        {/* Chamfered Twin-Thruster Jetpack with Flaring Winglets */}
        <group position={[0, 0.72, -0.235]}>
          <RoundedBox args={[0.31, 0.35, 0.135]} radius={0.03} smoothness={2} castShadow>
            <meshStandardMaterial color="#1b212e" roughness={0.34} metalness={0.65} />
          </RoundedBox>
          {/* Side fuel canisters */}
          {[-0.17, 0.17].map((x) => (
            <mesh key={x} position={[x, -0.02, 0]}>
              <capsuleGeometry args={[0.038, 0.16, 6, 12]} />
              <meshStandardMaterial color="#334155" metalness={0.72} roughness={0.3} />
            </mesh>
          ))}
          {/* Flaring winglets */}
          <group ref={wingL} position={[-0.15, 0.08, -0.02]}>
            <RoundedBox args={[0.16, 0.12, 0.02]} radius={0.008} smoothness={2} position={[-0.08, 0, 0]} rotation={[0, 0, 0.25]}>
              <meshStandardMaterial color={color} roughness={0.38} metalness={0.35} />
            </RoundedBox>
          </group>
          <group ref={wingR} position={[0.15, 0.08, -0.02]}>
            <RoundedBox args={[0.16, 0.12, 0.02]} radius={0.008} smoothness={2} position={[0.08, 0, 0]} rotation={[0, 0, -0.25]}>
              <meshStandardMaterial color={color} roughness={0.38} metalness={0.35} />
            </RoundedBox>
          </group>
          {/* Vertical glowing power gauge */}
          <RoundedBox args={[0.072, 0.19, 0.026]} radius={0.01} smoothness={2} position={[0, 0.02, -0.07]}>
            <meshBasicMaterial color={headgear.accent} toneMapped={false} />
          </RoundedBox>
          {/* Dual thruster bells + dual-layer plasma flames */}
          {[-0.09, 0.09].map((x, idx) => (
            <group key={x} position={[x, -0.175, -0.01]}>
              <mesh>
                <cylinderGeometry args={[0.048, 0.07, 0.105, 16]} />
                <meshStandardMaterial color="#64748b" roughness={0.25} metalness={0.88} />
              </mesh>
              <group ref={idx === 0 ? flameL : flameR} position={[0, -0.17, 0]} visible={false}>
                <mesh rotation={[Math.PI, 0, 0]}>
                  <coneGeometry args={[0.065, 0.32, 12]} />
                  <meshBasicMaterial color={headgear.accent} transparent opacity={0.85} toneMapped={false} />
                </mesh>
                <mesh position={[0, 0.04, 0]} rotation={[Math.PI, 0, 0]}>
                  <coneGeometry args={[0.034, 0.19, 10]} />
                  <meshBasicMaterial color="#ffffff" toneMapped={false} />
                </mesh>
              </group>
            </group>
          ))}
        </group>

        {/* Expressive Sculpted Head */}
        <group ref={head} position={[0, 1.14, 0]}>
          <mesh castShadow>
            <sphereGeometry args={[0.212, 28, 24]} />
            <meshStandardMaterial color="#f5dfc6" roughness={0.68} />
          </mesh>
          {/* Subtle hair sideburns & back tuft peeking under helmet */}
          {[-0.175, 0.175].map((x) => (
            <mesh key={x} position={[x, 0.02, 0.06]}>
              <boxGeometry args={[0.045, 0.09, 0.08]} />
              <meshStandardMaterial color={headgear.hairColor} roughness={0.85} />
            </mesh>
          ))}
          <mesh position={[0, -0.012, 0.208]}>
            <sphereGeometry args={[0.024, 12, 10]} />
            <meshStandardMaterial color="#ecc7a4" roughness={0.75} />
          </mesh>
          {[-0.115, 0.115].map((x) => (
            <mesh key={x} position={[x, -0.038, 0.168]}>
              <sphereGeometry args={[0.028, 10, 10]} />
              <meshStandardMaterial color="#f2a28e" transparent opacity={0.4} roughness={0.85} />
            </mesh>
          ))}

          {/* Mood-reactive mouth */}
          {action === "error" ? (
            <mesh position={[0, -0.078, 0.192]}>
              <torusGeometry args={[0.026, 0.008, 8, 16]} />
              <meshStandardMaterial color="#3b2420" roughness={0.7} />
            </mesh>
          ) : action === "celebrate" || action === "idle" || action === "subagent" ? (
            <mesh position={[0, -0.068, 0.192]} rotation={[0, 0, Math.PI]}>
              <torusGeometry args={[0.036, 0.008, 8, 16, Math.PI]} />
              <meshStandardMaterial color="#3b2420" roughness={0.7} />
            </mesh>
          ) : (
            <mesh position={[0, -0.076, 0.195]}>
              <boxGeometry args={[0.056, 0.012, 0.01]} />
              <meshStandardMaterial color="#3b2420" roughness={0.7} />
            </mesh>
          )}

          {/* Blinking glossy eyes with sclera rim + dual catchlights */}
          <group ref={eyesGroup} position={[0, 0.02, 0.184]}>
            {[-0.072, 0.072].map((x) => (
              <group key={x} position={[x, 0, 0]}>
                <mesh position={[0, 0, -0.006]}>
                  <sphereGeometry args={[0.042, 14, 12]} />
                  <meshStandardMaterial color="#ffffff" roughness={0.25} />
                </mesh>
                <mesh position={[0, 0, 0.005]}>
                  <sphereGeometry args={[0.035, 14, 12]} />
                  <meshStandardMaterial color="#12151e" roughness={0.12} metalness={0.12} />
                </mesh>
                <mesh position={[0.012, 0.014, 0.035]}>
                  <sphereGeometry args={[0.011, 8, 8]} />
                  <meshBasicMaterial color="#ffffff" />
                </mesh>
                <mesh position={[-0.01, -0.01, 0.035]}>
                  <sphereGeometry args={[0.005, 6, 6]} />
                  <meshBasicMaterial color="#ffffff" />
                </mesh>
              </group>
            ))}
          </group>

          {/* Animated eyebrows */}
          <RoundedBox ref={browL} args={[0.07, 0.019, 0.02]} radius={0.006} smoothness={2} position={[-0.072, 0.074, 0.19]}>
            <meshStandardMaterial color={headgear.hairColor} roughness={0.78} />
          </RoundedBox>
          <RoundedBox ref={browR} args={[0.07, 0.019, 0.02]} radius={0.006} smoothness={2} position={[0.072, 0.074, 0.19]}>
            <meshStandardMaterial color={headgear.hairColor} roughness={0.78} />
          </RoundedBox>

          {/* Padded ear-cup comms + glowing LED */}
          {[-0.214, 0.214].map((x) => (
            <group key={x} position={[x, 0.01, 0]}>
              <mesh rotation={[0, 0, Math.PI / 2]}>
                <cylinderGeometry args={[0.068, 0.068, 0.044, 16]} />
                <meshStandardMaterial color="#1a202c" roughness={0.36} metalness={0.58} />
              </mesh>
              <mesh position={[x > 0 ? 0.024 : -0.024, 0, 0]} rotation={[0, 0, Math.PI / 2]}>
                <cylinderGeometry args={[0.026, 0.026, 0.008, 14]} />
                <meshBasicMaterial color={headgear.accent} toneMapped={false} />
              </mesh>
            </group>
          ))}

          {/* Base helmet dome & brim */}
          <mesh position={[0, 0.062, 0]} castShadow>
            <sphereGeometry args={[0.23, 28, 16, 0, Math.PI * 2, 0, Math.PI / 2]} />
            <meshStandardMaterial color={headgear.hatColor} roughness={0.3} metalness={0.22} />
          </mesh>
          <mesh position={[0, 0.068, 0.045]}>
            <cylinderGeometry args={[0.285, 0.285, 0.028, 28]} />
            <meshStandardMaterial color={headgear.hatColor} roughness={0.3} metalness={0.22} />
          </mesh>

          {/* 8 signature detailed headgear styles */}
          {headgear.style === "headlamp" && (
            <group>
              {[-0.075, 0, 0.075].map((x) => (
                <RoundedBox key={x} args={[0.026, 0.05, 0.33]} radius={0.009} smoothness={2} position={[x, 0.228, -0.01]}>
                  <meshStandardMaterial color={headgear.hatColor} roughness={0.3} metalness={0.2} />
                </RoundedBox>
              ))}
              <group position={[0, 0.145, 0.218]}>
                <mesh rotation={[Math.PI / 2, 0, 0]}>
                  <cylinderGeometry args={[0.062, 0.068, 0.062, 18]} />
                  <meshStandardMaterial color="#334155" metalness={0.75} roughness={0.28} />
                </mesh>
                <mesh position={[0, 0, 0.034]} rotation={[Math.PI / 2, 0, 0]}>
                  <cylinderGeometry args={[0.048, 0.048, 0.012, 18]} />
                  <meshBasicMaterial color={headgear.accent} toneMapped={false} />
                </mesh>
                <mesh position={[0, -0.04, 0.22]} rotation={[Math.PI / 2 + 0.18, 0, 0]}>
                  <coneGeometry args={[0.16, 0.36, 18, 1, true]} />
                  <meshBasicMaterial color={headgear.accent} transparent opacity={0.12} depthWrite={false} toneMapped={false} side={THREE.DoubleSide} />
                </mesh>
              </group>
            </group>
          )}
          {headgear.style === "visor" && (
            <group>
              <RoundedBox args={[0.31, 0.095, 0.125]} radius={0.032} smoothness={2} position={[0, 0.028, 0.16]}>
                <meshStandardMaterial color="#0f172a" roughness={0.12} metalness={0.88} transparent opacity={0.88} />
              </RoundedBox>
              <mesh position={[0, 0.028, 0.224]}>
                <boxGeometry args={[0.25, 0.022, 0.008]} />
                <meshBasicMaterial color={headgear.accent} toneMapped={false} />
              </mesh>
            </group>
          )}
          {headgear.style === "gyro-halo" && (
            <group>
              <mesh position={[0, 0.14, 0.222]}>
                <octahedronGeometry args={[0.042, 0]} />
                <meshBasicMaterial color={headgear.accent} toneMapped={false} />
              </mesh>
              <group position={[0, 0.36, 0]}>
                <mesh ref={haloOuter} rotation={[Math.PI / 2, 0, 0]}>
                  <torusGeometry args={[0.245, 0.022, 10, 32]} />
                  <meshBasicMaterial color={headgear.accent} toneMapped={false} />
                </mesh>
                <mesh ref={haloInner} rotation={[Math.PI / 2.6, 0, 0]}>
                  <torusGeometry args={[0.16, 0.015, 8, 26]} />
                  <meshBasicMaterial color="#ffffff" transparent opacity={0.9} toneMapped={false} />
                </mesh>
              </group>
            </group>
          )}
          {headgear.style === "ar-cap" && (
            <group>
              <RoundedBox args={[0.3, 0.032, 0.185]} radius={0.012} smoothness={2} position={[0, 0.072, 0.182]}>
                <meshStandardMaterial color={headgear.accent} roughness={0.3} />
              </RoundedBox>
              <mesh position={[0, 0.288, 0]}>
                <sphereGeometry args={[0.032, 12, 10]} />
                <meshStandardMaterial color={headgear.accent} roughness={0.3} />
              </mesh>
              <mesh position={[0.14, 0.02, 0.14]} rotation={[0, 0.45, 0]}>
                <boxGeometry args={[0.14, 0.016, 0.016]} />
                <meshStandardMaterial color="#475569" metalness={0.75} roughness={0.28} />
              </mesh>
              <RoundedBox args={[0.115, 0.072, 0.016]} radius={0.012} smoothness={2} position={[0.085, 0.02, 0.224]}>
                <meshBasicMaterial color={headgear.accent} transparent opacity={0.8} toneMapped={false} />
              </RoundedBox>
            </group>
          )}
          {headgear.style === "ridge" && (
            <group>
              <RoundedBox args={[0.072, 0.145, 0.41]} radius={0.018} smoothness={2} position={[0, 0.18, 0]}>
                <meshStandardMaterial color="#18181b" roughness={0.28} metalness={0.65} />
              </RoundedBox>
              <RoundedBox args={[0.036, 0.082, 0.36]} radius={0.01} smoothness={2} position={[0, 0.222, 0]}>
                <meshBasicMaterial color={headgear.accent} toneMapped={false} />
              </RoundedBox>
            </group>
          )}
          {headgear.style === "twin-fin" && (
            <group>
              {[-0.15, 0.15].map((x) => (
                <RoundedBox key={x} args={[0.034, 0.21, 0.135]} radius={0.01} smoothness={2} position={[x, 0.23, -0.02]} rotation={[0, 0, x < 0 ? 0.34 : -0.34]}>
                  <meshBasicMaterial color={headgear.accent} toneMapped={false} />
                </RoundedBox>
              ))}
              <mesh position={[0, 0.18, 0.2]}>
                <octahedronGeometry args={[0.054, 0]} />
                <meshBasicMaterial color="#ffffff" toneMapped={false} />
              </mesh>
            </group>
          )}
          {headgear.style === "aviator" && (
            <group>
              <mesh position={[0, 0.03, 0.168]}>
                <cylinderGeometry args={[0.192, 0.192, 0.092, 22, 1, false, -Math.PI * 0.42, Math.PI * 0.84]} />
                <meshBasicMaterial color={headgear.accent} transparent opacity={0.82} toneMapped={false} side={THREE.DoubleSide} />
              </mesh>
              <mesh position={[0.16, -0.05, 0.17]} rotation={[0, 0.45, Math.PI / 2]}>
                <cylinderGeometry args={[0.01, 0.01, 0.16, 8]} />
                <meshStandardMaterial color="#94a3b8" metalness={0.78} roughness={0.26} />
              </mesh>
              <mesh position={[0.08, -0.065, 0.22]}>
                <sphereGeometry args={[0.024, 10, 10]} />
                <meshStandardMaterial color="#1e293b" roughness={0.6} />
              </mesh>
            </group>
          )}
          {headgear.style === "antenna" && (
            <group position={[0.16, 0.24, -0.02]}>
              <mesh>
                <cylinderGeometry args={[0.012, 0.016, 0.28, 10]} />
                <meshStandardMaterial color="#94a3b8" metalness={0.78} roughness={0.28} />
              </mesh>
              <mesh position={[0, 0.16, 0]}>
                <sphereGeometry args={[0.052, 14, 12]} />
                <meshBasicMaterial color={headgear.accent} toneMapped={false} />
              </mesh>
            </group>
          )}

          {action === "error" && (
            <mesh ref={errorBeacon} position={[0, 0.48, 0]}>
              <octahedronGeometry args={[0.13, 0]} />
              <meshBasicMaterial color="#ef4444" toneMapped={false} />
            </mesh>
          )}
        </group>

        {/* Left articulated arm + cuffed glove */}
        <group ref={armL} position={[-0.278, 0.84, 0]}>
          <mesh position={[0, -0.1, 0]}>
            <capsuleGeometry args={[0.058, 0.13, 6, 14]} />
            <meshStandardMaterial color={color} roughness={0.44} />
          </mesh>
          <group ref={forearmL} position={[0, -0.2, 0]}>
            <mesh position={[0, 0, -0.045]}>
              <sphereGeometry args={[0.05, 10, 10]} />
              <meshStandardMaterial color="#1e2430" roughness={0.48} />
            </mesh>
            <mesh position={[0, -0.09, 0]}>
              <capsuleGeometry args={[0.052, 0.12, 6, 14]} />
              <meshStandardMaterial color={color} roughness={0.44} />
            </mesh>
            <mesh position={[0, -0.16, 0]}>
              <cylinderGeometry args={[0.06, 0.058, 0.042, 14]} />
              <meshStandardMaterial color={headgear.hatColor} roughness={0.38} />
            </mesh>
            <mesh position={[0, -0.21, 0.01]}>
              <sphereGeometry args={[0.066, 14, 12]} />
              <meshStandardMaterial color={GLOVES} roughness={0.48} />
            </mesh>
            <mesh position={[0.05, -0.2, 0.045]}>
              <sphereGeometry args={[0.028, 10, 8]} />
              <meshStandardMaterial color={GLOVES} roughness={0.48} />
            </mesh>
          </group>
        </group>

        {/* Right articulated arm + cuffed glove + action prop */}
        <group ref={armR} position={[0.278, 0.84, 0]}>
          <mesh position={[0, -0.1, 0]}>
            <capsuleGeometry args={[0.058, 0.13, 6, 14]} />
            <meshStandardMaterial color={color} roughness={0.44} />
          </mesh>
          <group ref={forearmR} position={[0, -0.2, 0]}>
            <mesh position={[0, 0, -0.045]}>
              <sphereGeometry args={[0.05, 10, 10]} />
              <meshStandardMaterial color="#1e2430" roughness={0.48} />
            </mesh>
            <mesh position={[0, -0.09, 0]}>
              <capsuleGeometry args={[0.052, 0.12, 6, 14]} />
              <meshStandardMaterial color={color} roughness={0.44} />
            </mesh>
            <mesh position={[0, -0.16, 0]}>
              <cylinderGeometry args={[0.06, 0.058, 0.042, 14]} />
              <meshStandardMaterial color={headgear.hatColor} roughness={0.38} />
            </mesh>
            <mesh position={[0, -0.21, 0.01]}>
              <sphereGeometry args={[0.066, 14, 12]} />
              <meshStandardMaterial color={GLOVES} roughness={0.48} />
            </mesh>
            <mesh position={[-0.05, -0.2, 0.045]}>
              <sphereGeometry args={[0.028, 10, 8]} />
              <meshStandardMaterial color={GLOVES} roughness={0.48} />
            </mesh>

            {/* Detailed RoundedBox Plasma-Mallet (Edit) */}
            {action === "edit" && (
              <group position={[0, -0.21, 0.05]}>
                <mesh position={[0, 0, 0.16]} rotation={[Math.PI / 2, 0, 0]}>
                  <cylinderGeometry args={[0.025, 0.032, 0.42, 14]} />
                  <meshStandardMaterial color="#334155" roughness={0.3} metalness={0.78} />
                </mesh>
                <mesh position={[0, 0, 0.27]} rotation={[Math.PI / 2, 0, 0]}>
                  <cylinderGeometry args={[0.048, 0.048, 0.042, 14]} />
                  <meshStandardMaterial color="#e5bd52" roughness={0.25} metalness={0.85} />
                </mesh>
                <RoundedBox args={[0.155, 0.25, 0.145]} radius={0.026} smoothness={2} position={[0, 0, 0.36]}>
                  <meshStandardMaterial color="#cbd5e1" roughness={0.2} metalness={0.88} />
                </RoundedBox>
                <RoundedBox args={[0.162, 0.115, 0.072]} radius={0.014} smoothness={2} position={[0, 0, 0.36]}>
                  <meshBasicMaterial ref={malletGlow} color={headgear.accent} transparent opacity={0.85} toneMapped={false} />
                </RoundedBox>
              </group>
            )}

            {/* Relay baton (Subagent) */}
            {action === "subagent" && (
              <group position={[0, -0.21, 0.04]}>
                <mesh>
                  <cylinderGeometry args={[0.022, 0.028, 0.3, 12]} />
                  <meshStandardMaterial color="#cbd5e1" metalness={0.78} roughness={0.25} />
                </mesh>
                <mesh position={[0, -0.17, 0]}>
                  <octahedronGeometry args={[0.078, 0]} />
                  <meshBasicMaterial color={headgear.accent} toneMapped={false} />
                </mesh>
              </group>
            )}
          </group>
        </group>

        {/* Holographic Blueprint Scanner + floating wireframe cube (Read) */}
        {action === "read" && (
          <group>
            <group position={[0, 0.69, 0.44]} rotation={[-0.3, 0, 0]}>
              <RoundedBox args={[0.44, 0.28, 0.032]} radius={0.018} smoothness={2}>
                <meshStandardMaterial color="#0f172a" roughness={0.25} metalness={0.6} />
              </RoundedBox>
              <mesh position={[0, 0, 0.019]}>
                <planeGeometry args={[0.38, 0.22]} />
                <meshBasicMaterial color={color} transparent opacity={0.34} toneMapped={false} />
              </mesh>
              <mesh ref={scanBar} position={[0, 0, 0.024]}>
                <planeGeometry args={[0.36, 0.022]} />
                <meshBasicMaterial color="#ffffff" toneMapped={false} />
              </mesh>
            </group>
            <mesh ref={holoCube} position={[0, 0.96, 0.46]}>
              <octahedronGeometry args={[0.11, 0]} />
              <meshBasicMaterial color={headgear.accent} wireframe toneMapped={false} />
            </mesh>
            <mesh ref={scanCone} position={[0, 0.5, 0.68]} rotation={[0.45, 0, 0]}>
              <planeGeometry args={[0.56, 0.6]} />
              <meshBasicMaterial color={color} transparent opacity={0.22} depthWrite={false} toneMapped={false} side={THREE.DoubleSide} />
            </mesh>
          </group>
        )}

        {/* Dual-pane Floating Holo-Console (Command) */}
        {action === "command" && (
          <group position={[0, 0.72, 0.48]} rotation={[-0.2, 0, 0]}>
            <RoundedBox args={[0.58, 0.34, 0.028]} radius={0.018} smoothness={2}>
              <meshStandardMaterial color="#090d16" roughness={0.24} metalness={0.65} />
            </RoundedBox>
            <mesh position={[0, 0, 0.017]}>
              <planeGeometry args={[0.52, 0.28]} />
              <meshBasicMaterial color="#064e3b" transparent opacity={0.92} toneMapped={false} />
            </mesh>
            <mesh ref={consoleBar1} position={[-0.05, 0.088, 0.022]}>
              <planeGeometry args={[0.34, 0.026]} />
              <meshBasicMaterial color="#34d399" toneMapped={false} />
            </mesh>
            <mesh ref={consoleBar2} position={[-0.07, 0.032, 0.022]}>
              <planeGeometry args={[0.3, 0.026]} />
              <meshBasicMaterial color="#6ee7b7" toneMapped={false} />
            </mesh>
            <mesh ref={consoleBar3} position={[-0.04, -0.024, 0.022]}>
              <planeGeometry args={[0.32, 0.026]} />
              <meshBasicMaterial color={headgear.accent} toneMapped={false} />
            </mesh>
            <mesh ref={consoleBar4} position={[-0.08, -0.08, 0.022]}>
              <planeGeometry args={[0.26, 0.026]} />
              <meshBasicMaterial color="#38bdf8" toneMapped={false} />
            </mesh>
          </group>
        )}
      </group>

      {/* Floating Thought Orbs (Think) */}
      {action === "think" && (
        <group>
          <mesh ref={thinkOrb1} position={[0.24, 1.52, 0.06]}>
            <sphereGeometry args={[0.04, 12, 10]} />
            <meshBasicMaterial color={headgear.accent} transparent opacity={0.85} toneMapped={false} />
          </mesh>
          <mesh ref={thinkOrb2} position={[0.34, 1.66, 0.04]}>
            <sphereGeometry args={[0.06, 14, 12]} />
            <meshBasicMaterial color={color} transparent opacity={0.88} toneMapped={false} />
          </mesh>
          <mesh ref={thinkOrb3} position={[0.42, 1.84, 0]}>
            <sphereGeometry args={[0.09, 16, 14]} />
            <meshBasicMaterial color="#ffffff" transparent opacity={0.9} toneMapped={false} />
          </mesh>
        </group>
      )}

      {/* Dual Orbiting Relay Drones + Rising Signal Rings (Subagent) */}
      {action === "subagent" && (
        <>
          <group ref={relayDrone1} position={[0.58, 1.58, 0]}>
            <mesh>
              <octahedronGeometry args={[0.09, 0]} />
              <meshBasicMaterial color={headgear.accent} toneMapped={false} />
            </mesh>
            <mesh rotation={[Math.PI / 2, 0, 0]}>
              <torusGeometry args={[0.14, 0.014, 8, 22]} />
              <meshBasicMaterial color={color} toneMapped={false} />
            </mesh>
          </group>
          <group ref={relayDrone2} position={[-0.46, 1.85, 0]}>
            <mesh>
              <octahedronGeometry args={[0.065, 0]} />
              <meshBasicMaterial color="#ffffff" toneMapped={false} />
            </mesh>
            <mesh rotation={[Math.PI / 2.3, 0, 0]}>
              <torusGeometry args={[0.105, 0.011, 8, 18]} />
              <meshBasicMaterial color={headgear.accent} toneMapped={false} />
            </mesh>
          </group>
          <mesh ref={signalRing1} position={[0, 1.52, 0]} rotation={[-Math.PI / 2, 0, 0]}>
            <ringGeometry args={[0.18, 0.23, 28]} />
            <meshBasicMaterial color={color} transparent opacity={0.7} depthWrite={false} toneMapped={false} side={THREE.DoubleSide} />
          </mesh>
          <mesh ref={signalRing2} position={[0, 1.92, 0]} rotation={[-Math.PI / 2, 0, 0]}>
            <ringGeometry args={[0.18, 0.23, 28]} />
            <meshBasicMaterial color={headgear.accent} transparent opacity={0.5} depthWrite={false} toneMapped={false} side={THREE.DoubleSide} />
          </mesh>
        </>
      )}

      {/* 12-Spark Burst (Edit & Celebrate) */}
      {sparkAngles.map((_, i) => (
        <mesh
          key={i}
          ref={(el) => {
            sparkRefs.current[i] = el
          }}
          visible={false}
        >
          <octahedronGeometry args={[0.042, 0]} />
          <meshBasicMaterial color={i % 2 === 0 ? "#fde047" : headgear.accent} toneMapped={false} />
        </mesh>
      ))}

      {/* Double shockwave rooftop impact rings */}
      <mesh ref={ring} position={[0, 0.03, 0.44]} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[0.2, 0.26, 28]} />
        <meshBasicMaterial
          ref={ringMat}
          color={action === "error" ? "#ef4444" : action === "celebrate" ? "#10b981" : color}
          transparent
          opacity={0}
          depthWrite={false}
          toneMapped={false}
          side={THREE.DoubleSide}
        />
      </mesh>
      <mesh ref={ring2} position={[0, 0.035, 0.44]} rotation={[-Math.PI / 2, 0, 0]} visible={false}>
        <ringGeometry args={[0.16, 0.21, 24]} />
        <meshBasicMaterial
          ref={ring2Mat}
          color={headgear.accent}
          transparent
          opacity={0}
          depthWrite={false}
          toneMapped={false}
          side={THREE.DoubleSide}
        />
      </mesh>

      <Html
        position={[0, 2.08, 0]}
        zIndexRange={[14, 14]}
        style={{ pointerEvents: "none", visibility: showBadge ? "visible" : "hidden" }}
      >
        <div
          ref={badgeDivRef}
          className="flex w-max -translate-x-1/2 -translate-y-full items-center gap-1 whitespace-nowrap rounded-full py-0.5 pl-1.5 pr-2 text-[10px] font-medium leading-none shadow-[0_2px_8px_rgba(0,0,0,0.4)] transition-opacity duration-200"
          style={{ backgroundColor: badgeBg, color: badgeText }}
        >
          <span className="size-1.5 rounded-full" style={{ backgroundColor: badgeText }} />
          <span>{name}</span>
          <span className="font-normal opacity-75">· {ACTION_LABEL[action]}</span>
        </div>
      </Html>
    </group>
  )
}

/**
 * Agent mode in the city: scaffolding around every building an agent edited
 * (pulsing while the edit is uncommitted), an outline on other uncommitted
 * files, and one articulated builder per working agent on the roof of its file.
 */
export function AgentWorkers({ snapshot, sessions, uncommitted, profiles = [] }: AgentWorkersProps) {
  const terrainStyle = useSettings((s) => s.terrainStyle)
  const hiddenAgentIds = useCityStore((s) => s.hiddenAgentIds)
  const showBuildingLabels = useCityStore((s) => s.showBuildingLabels)
  const baseY = terrainStyle === "plain" ? 0 : ISLAND_PLAZA_Y

  const sites = useMemo(() => {
    const map = new Map<string, WorkerSite>()
    for (const file of snapshot.files) {
      map.set(file.path, {
        x: file.position.x,
        z: file.position.z,
        width: getBuildingWidth(file),
        baseY,
        height: getRooftopY(file, terrainStyle),
      })
    }
    return map
  }, [snapshot.files, baseY, terrainStyle])

  const visibleSessions = useMemo(
    () => sessions.filter((s) => !hiddenAgentIds.has(s.agent)),
    [sessions, hiddenAgentIds],
  )

  const { perAgent, other } = useMemo(() => {
    const edited = new Set<string>()
    const agentIds = Array.from(
      new Set([
        ...profiles.map((p) => p.id),
        ...visibleSessions.map((s) => s.agent),
      ]),
    )
    const perAgent = agentIds
      .map((agent) => {
        const open: WorkerSite[] = []
        const done: WorkerSite[] = []
        const seen = new Set<string>()
        for (const session of visibleSessions) {
          if (session.agent !== agent) continue
          for (const file of session.files) {
            const site = sites.get(file.path)
            if (!file.edited || !site || seen.has(file.path)) continue
            seen.add(file.path)
            edited.add(file.path)
            ;(uncommitted.has(file.path) ? open : done).push(site)
          }
        }
        return { agent, meta: resolveAgentMeta(agent, profiles), open, done }
      })
      .filter((entry) => entry.open.length > 0 || entry.done.length > 0)

    const other: WorkerSite[] = []
    uncommitted.forEach((path) => {
      const site = sites.get(path)
      if (site && !edited.has(path)) other.push(site)
    })
    return { perAgent, other }
  }, [visibleSessions, profiles, sites, uncommitted])

  const activeWorkers = useMemo(() => {
    const raw = visibleSessions
      .map((session) => {
        const site = session.active && session.currentFile ? sites.get(session.currentFile) : undefined
        if (!site || !session.currentFile) return null
        const lastEvent = session.events[session.events.length - 1]
        const baseAction = eventKindToAction(lastEvent?.kind)
        const action: WorkerAction =
          baseAction !== "error" && session.idleSeconds >= 12 && session.idleSeconds < 90
            ? "think"
            : baseAction
        return {
          session,
          site,
          filePath: session.currentFile,
          action,
          meta: resolveAgentMeta(session.agent, profiles),
        }
      })
      .filter((w): w is NonNullable<typeof w> => w !== null)

    const counts = new Map<string, number>()
    for (const w of raw) counts.set(w.filePath, (counts.get(w.filePath) ?? 0) + 1)
    const seen = new Map<string, number>()

    return raw.map((w) => {
      const slotIndex = seen.get(w.filePath) ?? 0
      seen.set(w.filePath, slotIndex + 1)
      return { ...w, slotIndex, slotCount: counts.get(w.filePath) ?? 1 }
    })
  }, [visibleSessions, sites, profiles])

  return (
    <group>
      {perAgent.map(({ agent, meta, open, done }) => (
        <group key={agent}>
          <Scaffolds sites={open} color={meta.color} pulse />
          <Scaffolds sites={done} color={meta.color} pulse={false} />
        </group>
      ))}
      <Scaffolds sites={other} color={THEME.sevMed} pulse={false} />

      {activeWorkers.map(({ session, site, filePath, action, meta, slotIndex, slotCount }) => (
        <AgentWorkerCharacter
          key={`${session.agent}-${session.id}`}
          agentId={session.agent}
          color={meta.color}
          name={meta.name}
          fileName={filePath.split("/").pop() ?? filePath}
          action={action}
          site={site}
          slotIndex={slotIndex}
          slotCount={slotCount}
          showBadge={showBuildingLabels}
        />
      ))}
    </group>
  )
}
