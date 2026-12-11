"use client"

import { Suspense, useEffect, useMemo, useRef, useState } from "react"
import { Canvas, useFrame } from "@react-three/fiber"
import { ContactShadows, Grid, OrbitControls } from "@react-three/drei"
import * as THREE from "three"
import {
  AgentWorkerCharacter,
  headgearForAgent,
  type WorkerAction,
  type WorkerSite,
} from "@/components/city/agent-workers"
import { useResolvedTheme } from "@/lib/settings"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/base/segmented-control/segmented-control"
import { Button } from "@/components/base/buttons/button"
import { ThemeToggle } from "@/components/window-frame"

interface ShowcaseAgent {
  id: string
  name: string
  color: string
  tagline: string
}

const SHOWCASE_AGENTS: ShowcaseAgent[] = [
  { id: "claude", name: "Claude", color: "#e0875f", tagline: "Ribbed hard hat · amber headlamp" },
  { id: "codex", name: "Codex", color: "#4fc3a1", tagline: "Cyber-helmet · emerald HUD visor" },
  { id: "antigravity", name: "Antigravity", color: "#818cf8", tagline: "Aerospace helm · dual gyro-halo" },
  { id: "cursor", name: "Cursor", color: "#38bdf8", tagline: "Studio cap · cyan AR monocle" },
  { id: "opencode", name: "OpenCode", color: "#f59e0b", tagline: "Tactical helm · amber crest ridge" },
  { id: "gemini-cli", name: "Gemini CLI", color: "#60a5fa", tagline: "Twin-fin helm · star-gem crest" },
  { id: "copilot", name: "Copilot", color: "#a78bfa", tagline: "Aviator visor · boom mic" },
  { id: "aider", name: "Aider", color: "#34d399", tagline: "Cream hard hat · mint headlamp" },
]

const ACTIONS: { key: WorkerAction; label: string; desc: string }[] = [
  { key: "idle", label: "Idle", desc: "Breathing stance + periodic wave" },
  { key: "think", label: "Think", desc: "Chin rest + orbiting thought orbs" },
  { key: "read", label: "Read", desc: "Holographic tablet + spinning data crystal" },
  { key: "edit", label: "Edit", desc: "Power-hammer swings + weld sparks" },
  { key: "command", label: "Cmd", desc: "Floating holo-terminal + rapid typing" },
  { key: "subagent", label: "Subagent", desc: "Radio beacon + twin orbiting relay drones" },
  { key: "celebrate", label: "Celebrate", desc: "Joyful double-fist hops + rising gold stars" },
  { key: "error", label: "Error", desc: "Recoil shake + flashing warning beacon" },
]

type ViewMode = "spotlight" | "lineup"

function Pedestal({ x, z, accent, radius = 1.1 }: { x: number; z: number; accent: string; radius?: number }) {
  return (
    <group position={[x, 0, z]}>
      <mesh position={[0, 0.08, 0]} receiveShadow castShadow>
        <cylinderGeometry args={[radius, radius * 1.08, 0.16, 36]} />
        <meshStandardMaterial color="#181c26" roughness={0.45} metalness={0.45} />
      </mesh>
      <mesh position={[0, 0.165, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[radius * 0.88, radius * 0.96, 40]} />
        <meshBasicMaterial color={accent} transparent opacity={0.85} toneMapped={false} side={THREE.DoubleSide} />
      </mesh>
    </group>
  )
}

function Turntable({ enabled, children }: { enabled: boolean; children: React.ReactNode }) {
  const ref = useRef<THREE.Group>(null)
  useFrame((_, delta) => {
    if (enabled && ref.current) {
      ref.current.rotation.y += Math.min(delta, 0.05) * 0.45
    }
  })
  return <group ref={ref}>{children}</group>
}

export default function WorkersDemoPage() {
  const isLight = useResolvedTheme() === "light"
  const [viewMode, setViewMode] = useState<ViewMode>("spotlight")
  const [selectedId, setSelectedId] = useState<string>("claude")
  const [action, setAction] = useState<WorkerAction>("edit")
  const [autoCycle, setAutoCycle] = useState(false)
  const [turntable, setTurntable] = useState(false)
  const [showBadges, setShowBadges] = useState(true)
  const [jumpToggle, setJumpToggle] = useState(false)

  useEffect(() => {
    if (!autoCycle) return
    const timer = window.setInterval(() => {
      setAction((prev) => {
        const idx = ACTIONS.findIndex((a) => a.key === prev)
        return ACTIONS[(idx + 1) % ACTIONS.length].key
      })
    }, 3500)
    return () => window.clearInterval(timer)
  }, [autoCycle])

  const currentActionMeta = useMemo(
    () => ACTIONS.find((a) => a.key === action) ?? ACTIONS[0],
    [action],
  )

  const selectedAgent = useMemo(
    () => SHOWCASE_AGENTS.find((a) => a.id === selectedId) ?? SHOWCASE_AGENTS[0],
    [selectedId],
  )
  const selectedHeadgear = useMemo(() => headgearForAgent(selectedAgent.id), [selectedAgent.id])

  const spotlightSite: WorkerSite = useMemo(
    () => ({
      x: jumpToggle ? 2.4 : -0.8,
      z: jumpToggle ? -0.4 : 0.4,
      width: 2.2,
      baseY: 0,
      height: 0.16,
    }),
    [jumpToggle],
  )

  const lineupSites = useMemo(() => {
    const spacing = 2.65
    const startX = -((SHOWCASE_AGENTS.length - 1) * spacing) / 2
    return SHOWCASE_AGENTS.map((_, idx) => ({
      x: startX + idx * spacing,
      z: jumpToggle ? (idx % 2 === 0 ? -1.4 : 1.4) : 0,
      width: 2,
      baseY: 0,
      height: 0.16,
    }))
  }, [jumpToggle])

  const bg = isLight ? "#eef1f6" : "#0b0e14"

  return (
    <div className="relative h-screen w-screen overflow-hidden" style={{ backgroundColor: bg }}>
      {/* Floating BoardUI Studio Controls */}
      <div className="pointer-events-none absolute inset-x-0 top-3 z-20 flex flex-col items-center gap-2 px-4">
        <div className="pointer-events-auto flex flex-wrap items-center justify-center gap-2 rounded-xl border border-border-default bg-background-primary/90 px-2.5 py-1.5 shadow-md backdrop-blur-md">
          <SegmentedControl
            aria-label="Showcase view"
            selectedKeys={[viewMode]}
            onSelectionChange={(keys) => {
              const first = Array.from(keys)[0] as ViewMode | undefined
              if (first) setViewMode(first)
            }}
          >
            <SegmentedControlItem id="spotlight" className="h-6 px-2.5 text-[11.5px]">
              Spotlight
            </SegmentedControlItem>
            <SegmentedControlItem id="lineup" className="h-6 px-2.5 text-[11.5px]">
              All 8 Agents
            </SegmentedControlItem>
          </SegmentedControl>

          <SegmentedControl
            aria-label="Animation action"
            selectedKeys={[action]}
            onSelectionChange={(keys) => {
              const first = Array.from(keys)[0] as WorkerAction | undefined
              if (first) {
                setAutoCycle(false)
                setAction(first)
              }
            }}
          >
            {ACTIONS.map((a) => (
              <SegmentedControlItem key={a.key} id={a.key} className="h-6 px-2.5 text-[11.5px]">
                {a.label}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>

          <Button variant="secondary" size="xs" onClick={() => setJumpToggle((v) => !v)}>
            Jump / Leap
          </Button>

          <button
            type="button"
            onClick={() => setAutoCycle((v) => !v)}
            aria-pressed={autoCycle}
            className={`rounded-lg border px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
              autoCycle
                ? "border-border-brand bg-background-secondary text-text-primary"
                : "border-border-default bg-background-secondary text-text-primary hover:bg-background-tertiary"
            }`}
          >
            Auto-Cycle: {autoCycle ? "On" : "Off"}
          </button>

          <button
            type="button"
            onClick={() => setTurntable((v) => !v)}
            aria-pressed={turntable}
            className="rounded-lg border border-border-default bg-background-secondary px-2.5 py-1 text-[11.5px] font-medium text-text-primary transition-colors hover:bg-background-tertiary"
          >
            Spin: {turntable ? "On" : "Off"}
          </button>

          <button
            type="button"
            onClick={() => setShowBadges((v) => !v)}
            aria-pressed={showBadges}
            className="rounded-lg border border-border-default bg-background-secondary px-2.5 py-1 text-[11.5px] font-medium text-text-primary transition-colors hover:bg-background-tertiary"
          >
            Badges: {showBadges ? "On" : "Off"}
          </button>

          <ThemeToggle />
        </div>

        {/* Agent Selector Row (Spotlight mode) */}
        {viewMode === "spotlight" && (
          <div className="pointer-events-auto flex max-w-[96vw] flex-wrap items-center justify-center gap-1 rounded-xl border border-border-default bg-background-primary/90 px-2.5 py-1.5 shadow-md backdrop-blur-md">
            {SHOWCASE_AGENTS.map((agent) => {
              const active = agent.id === selectedId
              return (
                <button
                  key={agent.id}
                  type="button"
                  onClick={() => setSelectedId(agent.id)}
                  aria-pressed={active}
                  className={`flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11.5px] font-medium transition-colors ${
                    active
                      ? "border-border-default bg-background-secondary text-text-primary"
                      : "border-transparent text-text-tertiary hover:text-text-primary"
                  }`}
                >
                  <span className="size-2 rounded-full" style={{ backgroundColor: agent.color }} />
                  {agent.name}
                </button>
              )
            })}
          </div>
        )}
      </div>

      {/* Bottom caption pill */}
      <div className="pointer-events-none absolute inset-x-0 bottom-4 z-20 flex justify-center px-4">
        <div className="rounded-full border border-border-default bg-background-primary/85 px-3.5 py-1.5 text-[12px] text-text-secondary shadow-sm backdrop-blur-md">
          {viewMode === "spotlight" ? (
            <>
              <span className="font-medium text-text-primary">{selectedAgent.name}</span>
              {" · "}
              {selectedAgent.tagline}
              {" · "}
              <span className="font-medium text-text-primary">{currentActionMeta.label}:</span>{" "}
              {currentActionMeta.desc}
            </>
          ) : (
            <>
              <span className="font-medium text-text-primary">All 8 Agent Builders</span>
              {" · "}
              <span className="font-medium text-text-primary">{currentActionMeta.label}:</span>{" "}
              {currentActionMeta.desc}
              {" · Click Jump / Leap to test jetpack arcs"}
            </>
          )}
        </div>
      </div>

      <Canvas
        key={viewMode}
        shadows
        dpr={[1, 2]}
        camera={{
          position: viewMode === "spotlight" ? [0.8, 3.2, 6.2] : [0, 5.5, 16.5],
          fov: 40,
          near: 0.1,
          far: 200,
        }}
        gl={{
          antialias: true,
          toneMapping: THREE.NeutralToneMapping,
          toneMappingExposure: 1.05,
        }}
      >
        <color attach="background" args={[bg]} />
        <fog attach="fog" args={[bg, 22, 65]} />

        {/* 3-Point Studio Lighting */}
        <ambientLight intensity={isLight ? 0.85 : 0.55} />
        <hemisphereLight args={[isLight ? "#ffffff" : "#93c5fd", isLight ? "#cbd5e1" : "#1e1b2e", 0.65]} />
        <directionalLight
          position={[6, 11, 7]}
          intensity={isLight ? 1.65 : 1.9}
          castShadow
          shadow-mapSize={[2048, 2048]}
          shadow-camera-left={-14}
          shadow-camera-right={14}
          shadow-camera-top={14}
          shadow-camera-bottom={-14}
        />
        <directionalLight position={[-7, 6, -6]} intensity={0.85} color="#7dd3fc" />
        <directionalLight position={[4, 4, -8]} intensity={0.6} color="#fbbf24" />

        <Suspense fallback={null}>
          <Turntable enabled={turntable}>
            {viewMode === "spotlight" ? (
              <>
                <Pedestal x={-0.8} z={0.4} accent={selectedHeadgear.accent} radius={1.25} />
                <Pedestal x={2.4} z={-0.4} accent={selectedAgent.color} radius={1.1} />
                <AgentWorkerCharacter
                  agentId={selectedAgent.id}
                  color={selectedAgent.color}
                  name={selectedAgent.name}
                  fileName=""
                  action={action}
                  site={spotlightSite}
                  scale={1.8}
                  showBadge={showBadges}
                  faceForward
                />
              </>
            ) : (
              SHOWCASE_AGENTS.map((agent, idx) => {
                const hg = headgearForAgent(agent.id)
                const site = lineupSites[idx]
                return (
                  <group key={agent.id}>
                    <Pedestal x={site.x} z={0} accent={hg.accent} radius={0.95} />
                    <AgentWorkerCharacter
                      agentId={agent.id}
                      color={agent.color}
                      name={agent.name}
                      fileName=""
                      action={action}
                      site={site}
                      scale={1.5}
                      showBadge={showBadges}
                      faceForward
                    />
                  </group>
                )
              })
            )}
          </Turntable>

          <ContactShadows position={[0, 0.01, 0]} opacity={isLight ? 0.35 : 0.6} scale={32} blur={2.2} far={8} />
          <Grid
            position={[0, 0, 0]}
            args={[40, 40]}
            cellSize={1}
            cellThickness={0.5}
            cellColor={isLight ? "#cbd5e1" : "#1e293b"}
            sectionSize={4}
            sectionThickness={1}
            sectionColor={isLight ? "#94a3b8" : "#334155"}
            fadeDistance={36}
            fadeStrength={1.5}
            infiniteGrid
          />
        </Suspense>

        <OrbitControls
          makeDefault
          target={viewMode === "spotlight" ? [0.4, 1.45, 0] : [0, 1.35, 0]}
          minDistance={2.4}
          maxDistance={32}
          maxPolarAngle={Math.PI / 2 - 0.04}
          enableDamping
          dampingFactor={0.08}
        />
      </Canvas>
    </div>
  )
}
