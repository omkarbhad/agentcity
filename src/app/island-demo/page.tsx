"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { CitySnapshot } from "@/lib/types/city"
import type { AgentEvent, AgentEventKind, AgentProfile, AgentSession } from "@/lib/tauri"
import {
  ISLAND_LAYOUTS,
  TERRAIN_STYLES,
  useSettings,
  type IslandLayout,
  type TerrainStyle,
} from "@/lib/settings"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/base/segmented-control/segmented-control"
import { Button } from "@/components/base/buttons/button"
import { ThemeToggle } from "@/components/window-frame"
import { Loader } from "@/components/ui/loader"
import { CitySceneCanvas } from "@/components/city/city-scene"
import { useCityStore } from "@/components/city/use-city-store"

type DemoActionMode = "auto" | "think" | "edit" | "read" | "command" | "subagent" | "error"

interface DemoAgentSpec {
  id: string
  name: string
  color: string
  defaultOn: boolean
  cycle: AgentEventKind[]
}

const DEMO_AGENT_SPECS: DemoAgentSpec[] = [
  { id: "claude", name: "Claude", color: "#e0875f", defaultOn: true, cycle: ["read", "edit", "command", "edit"] },
  { id: "codex", name: "Codex", color: "#4fc3a1", defaultOn: true, cycle: ["command", "edit", "read", "edit"] },
  { id: "antigravity", name: "Antigravity", color: "#818cf8", defaultOn: true, cycle: ["subagent", "read", "edit", "command"] },
  { id: "cursor", name: "Cursor", color: "#38bdf8", defaultOn: true, cycle: ["read", "edit", "read", "edit"] },
  { id: "opencode", name: "OpenCode", color: "#f59e0b", defaultOn: false, cycle: ["edit", "command", "read", "edit"] },
  { id: "gemini-cli", name: "Gemini CLI", color: "#60a5fa", defaultOn: false, cycle: ["read", "subagent", "edit", "command"] },
  { id: "copilot", name: "Copilot", color: "#a78bfa", defaultOn: false, cycle: ["edit", "read", "error", "edit"] },
  { id: "aider", name: "Aider", color: "#34d399", defaultOn: false, cycle: ["edit", "command", "edit", "read"] },
]

const ACTION_MODES: { key: DemoActionMode; label: string }[] = [
  { key: "auto", label: "Auto" },
  { key: "think", label: "Think" },
  { key: "edit", label: "Edit" },
  { key: "read", label: "Read" },
  { key: "command", label: "Cmd" },
  { key: "subagent", label: "Subagent" },
  { key: "error", label: "Error" },
]

const DEMO_PROFILES: AgentProfile[] = DEMO_AGENT_SPECS.map((a) => ({
  id: a.id,
  name: a.name,
  color: a.color,
  icon: "robot",
  builtin: true,
  enabled: true,
  sourceKind: "builtin",
  config: {},
}))

function toolNameForKind(kind: AgentEventKind): string {
  switch (kind) {
    case "read":
    case "search":
      return "Read"
    case "command":
      return "Bash"
    case "subagent":
      return "Agent"
    case "error":
      return "Bash"
    default:
      return "Edit"
  }
}

export default function IslandDemoPage() {
  const [snapshot, setSnapshot] = useState<CitySnapshot | null>(null)
  const [error, setError] = useState<string | null>(null)

  const terrainStyle = useSettings((s) => s.terrainStyle)
  const setTerrainStyle = useSettings((s) => s.setTerrainStyle)
  const islandLayout = useSettings((s) => s.islandLayout)
  const setIslandLayout = useSettings((s) => s.setIslandLayout)
  const showTrees = useSettings((s) => s.showTrees)
  const setShowTrees = useSettings((s) => s.setShowTrees)
  const showBuildingLabels = useCityStore((s) => s.showBuildingLabels)
  const toggleBuildingLabels = useCityStore((s) => s.toggleBuildingLabels)
  const showAgentTrails = useCityStore((s) => s.showAgentTrails)
  const setShowAgentTrails = useCityStore((s) => s.setShowAgentTrails)

  // Live multi-agent demo state
  const [agentsEnabled, setAgentsEnabled] = useState(true)
  const [autoHop, setAutoHop] = useState(true)
  const [actionMode, setActionMode] = useState<DemoActionMode>("auto")
  const [enabledIds, setEnabledIds] = useState<Set<string>>(
    () => new Set(DEMO_AGENT_SPECS.filter((a) => a.defaultOn).map((a) => a.id)),
  )
  const [sessions, setSessions] = useState<AgentSession[]>([])
  const tickRef = useRef(0)

  useEffect(() => {
    let cancelled = false
    fetch("/dev-island-demo-city.json")
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        return res.json() as Promise<CitySnapshot>
      })
      .then((data) => {
        if (!cancelled) setSnapshot(data)
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err))
      })
    return () => {
      cancelled = true
    }
  }, [])

  // Pick a spread of visually prominent buildings from the demo city
  const demoTargets = useMemo(() => {
    if (!snapshot || snapshot.files.length === 0) return []
    const sorted = [...snapshot.files].sort((a, b) => b.lines - a.lines)
    const pool = sorted.slice(0, Math.min(48, sorted.length))
    return pool.map((f) => f.path)
  }, [snapshot])

  // Seed initial multi-step sessions once targets load
  useEffect(() => {
    if (demoTargets.length < 4) return
    const now = Date.now()
    const seeded: AgentSession[] = DEMO_AGENT_SPECS.map((spec, idx) => {
      const start = (idx * 5) % demoTargets.length
      const p0 = demoTargets[start]
      const p1 = demoTargets[(start + 2) % demoTargets.length]
      const p2 = demoTargets[(start + 4) % demoTargets.length]
      const k0 = spec.cycle[0]
      const k1 = spec.cycle[1]
      const k2 = spec.cycle[2]
      const events: AgentEvent[] = [
        { seq: 1, tsMs: now - 18_000, at: new Date(now - 18_000).toISOString(), kind: k0, filePath: p0, toolName: toolNameForKind(k0) },
        { seq: 2, tsMs: now - 9_000, at: new Date(now - 9_000).toISOString(), kind: k1, filePath: p1, toolName: toolNameForKind(k1) },
        { seq: 3, tsMs: now - 2_000, at: new Date(now - 2_000).toISOString(), kind: k2, filePath: p2, toolName: toolNameForKind(k2) },
      ]
      return {
        agent: spec.id,
        id: `demo-${spec.id}`,
        active: true,
        idleSeconds: 2,
        currentFile: p2,
        files: [
          { path: p2, edited: k2 === "edit", edits: k2 === "edit" ? 2 : 0, at: events[2].at },
          { path: p1, edited: k1 === "edit", edits: k1 === "edit" ? 1 : 0, at: events[1].at },
          { path: p0, edited: k0 === "edit", edits: k0 === "edit" ? 1 : 0, at: events[0].at },
        ],
        events,
      }
    })
    setSessions(seeded)
  }, [demoTargets])

  const triggerHop = useCallback(
    (hopAll: boolean) => {
      if (demoTargets.length < 2) return
      const step = ++tickRef.current
      const now = Date.now()
      const iso = new Date(now).toISOString()

      setSessions((prev) =>
        prev.map((session, idx) => {
          if (!enabledIds.has(session.agent)) return session
          if (!hopAll && step % Math.max(1, enabledIds.size) !== idx % Math.max(1, enabledIds.size)) {
            return session
          }
          const spec = DEMO_AGENT_SPECS.find((s) => s.id === session.agent)
          const nextIdx = (idx * 5 + step * 3 + session.events.length) % demoTargets.length
          const nextPath = demoTargets[nextIdx]
          const nextKind: AgentEventKind =
            actionMode === "auto" || actionMode === "think"
              ? spec?.cycle[(session.events.length) % (spec.cycle.length)] ?? "edit"
              : actionMode
          const nextSeq = (session.events[session.events.length - 1]?.seq ?? 0) + 1
          const nextEvent: AgentEvent = {
            seq: nextSeq,
            tsMs: now,
            at: iso,
            kind: nextKind,
            filePath: nextPath,
            toolName: toolNameForKind(nextKind),
          }
          const trimmedEvents = [...session.events, nextEvent].slice(-18)
          const existing = session.files.find((f) => f.path === nextPath)
          const isEdit = nextKind === "edit" || nextKind === "create" || nextKind === "delete"
          const nextFiles = [
            {
              path: nextPath,
              edited: Boolean(existing?.edited) || isEdit,
              edits: (existing?.edits ?? 0) + (isEdit ? 1 : 0),
              at: iso,
            },
            ...session.files.filter((f) => f.path !== nextPath),
          ].slice(0, 12)
          const isThinkingPause =
            actionMode === "think" || (actionMode === "auto" && (session.events.length + idx) % 4 === 0)
          return {
            ...session,
            idleSeconds: isThinkingPause ? 20 : 0,
            currentFile: nextPath,
            files: nextFiles,
            events: trimmedEvents,
          }
        }),
      )
    },
    [demoTargets, enabledIds, actionMode],
  )

  useEffect(() => {
    if (!agentsEnabled || !autoHop || demoTargets.length < 2) return
    const timer = window.setInterval(() => triggerHop(false), 3000)
    return () => window.clearInterval(timer)
  }, [agentsEnabled, autoHop, demoTargets.length, triggerHop])

  // Apply live actionMode override immediately so switching Auto -> Read/Cmd/Error updates animations on the spot
  const demoAgents = useMemo(() => {
    if (!agentsEnabled) return null
    const filtered = sessions
      .filter((s) => enabledIds.has(s.agent))
      .map((s) => {
        if (actionMode === "auto" || s.events.length === 0) return s
        if (actionMode === "think") {
          return { ...s, idleSeconds: 20 }
        }
        const last = s.events[s.events.length - 1]
        if (last.kind === actionMode && s.idleSeconds < 12) return s
        return {
          ...s,
          idleSeconds: 0,
          events: [
            ...s.events.slice(0, -1),
            { ...last, kind: actionMode, toolName: toolNameForKind(actionMode) },
          ],
        }
      })
    const uncommitted = new Set<string>()
    for (const s of filtered) {
      for (const f of s.files) {
        if (f.edited) uncommitted.add(f.path)
      }
    }
    return { sessions: filtered, uncommitted, profiles: DEMO_PROFILES }
  }, [agentsEnabled, sessions, enabledIds, actionMode])

  const toggleAgent = (id: string) => {
    setEnabledIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-background-primary">
      <div className="pointer-events-none absolute inset-x-0 top-3 z-20 flex flex-col items-center gap-2 px-4">
        {/* Row 1: Terrain & Theme */}
        <div className="pointer-events-auto flex flex-wrap items-center gap-2 rounded-xl border border-border-default bg-background-primary/85 px-2.5 py-1.5 shadow-md backdrop-blur-md">
          <SegmentedControl
            aria-label="Terrain style"
            selectedKeys={[terrainStyle]}
            onSelectionChange={(keys) => {
              const first = Array.from(keys)[0] as TerrainStyle | undefined
              if (first) setTerrainStyle(first)
            }}
          >
            {TERRAIN_STYLES.map((item) => (
              <SegmentedControlItem key={item.key} id={item.key}>
                {item.label}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>

          {terrainStyle !== "plain" && (
            <SegmentedControl
              aria-label="Island layout"
              selectedKeys={[islandLayout]}
              onSelectionChange={(keys) => {
                const first = Array.from(keys)[0] as IslandLayout | undefined
                if (first) setIslandLayout(first)
              }}
            >
              {ISLAND_LAYOUTS.map((item) => (
                <SegmentedControlItem key={item.key} id={item.key}>
                  {item.label}
                </SegmentedControlItem>
              ))}
            </SegmentedControl>
          )}

          {terrainStyle !== "plain" && (
            <button
              type="button"
              onClick={() => setShowTrees(!showTrees)}
              aria-pressed={showTrees}
              className="rounded-lg border border-border-default bg-background-secondary px-2.5 py-1 text-xs font-medium text-text-primary transition-colors hover:bg-background-tertiary"
            >
              Trees: {showTrees ? "On" : "Off"}
            </button>
          )}

          <button
            type="button"
            onClick={toggleBuildingLabels}
            aria-pressed={showBuildingLabels}
            className="rounded-lg border border-border-default bg-background-secondary px-2.5 py-1 text-xs font-medium text-text-primary transition-colors hover:bg-background-tertiary"
          >
            Labels: {showBuildingLabels ? "On" : "Off"}
          </button>

          {agentsEnabled && (
            <button
              type="button"
              onClick={() => setShowAgentTrails(!showAgentTrails)}
              aria-pressed={showAgentTrails}
              className="rounded-lg border border-border-default bg-background-secondary px-2.5 py-1 text-xs font-medium text-text-primary transition-colors hover:bg-background-tertiary"
            >
              Trails: {showAgentTrails ? "On" : "Off"}
            </button>
          )}

          <button
            type="button"
            onClick={() => setAgentsEnabled((v) => !v)}
            aria-pressed={agentsEnabled}
            className="rounded-lg border border-border-default bg-background-secondary px-2.5 py-1 text-xs font-medium text-text-primary transition-colors hover:bg-background-tertiary"
          >
            Agents: {agentsEnabled ? "On" : "Off"}
          </button>

          <ThemeToggle />
        </div>

        {/* Row 2: Live Multi-Agent & Animation Playground */}
        {agentsEnabled && (
          <div className="pointer-events-auto flex max-w-[96vw] flex-wrap items-center justify-center gap-2 rounded-xl border border-border-default bg-background-primary/85 px-2.5 py-1.5 shadow-md backdrop-blur-md">
            <div className="flex flex-wrap items-center gap-1">
              {DEMO_AGENT_SPECS.map((spec) => {
                const on = enabledIds.has(spec.id)
                return (
                  <button
                    key={spec.id}
                    type="button"
                    onClick={() => toggleAgent(spec.id)}
                    aria-pressed={on}
                    className={`flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11.5px] font-medium transition-opacity ${
                      on
                        ? "border-border-default bg-background-secondary text-text-primary opacity-100"
                        : "border-transparent bg-transparent text-text-tertiary opacity-50 hover:opacity-80"
                    }`}
                  >
                    <span className="size-2 rounded-full" style={{ backgroundColor: spec.color }} />
                    {spec.name}
                  </button>
                )
              })}
            </div>

            <SegmentedControl
              aria-label="Animation action"
              selectedKeys={[actionMode]}
              onSelectionChange={(keys) => {
                const first = Array.from(keys)[0] as DemoActionMode | undefined
                if (first) setActionMode(first)
              }}
            >
              {ACTION_MODES.map((m) => (
                <SegmentedControlItem key={m.key} id={m.key} className="h-6 px-2 text-[11px]">
                  {m.label}
                </SegmentedControlItem>
              ))}
            </SegmentedControl>

            <Button variant="secondary" size="xs" onClick={() => triggerHop(true)}>
              Hop All
            </Button>

            <button
              type="button"
              onClick={() => setAutoHop((v) => !v)}
              aria-pressed={autoHop}
              className="rounded-lg border border-border-default bg-background-secondary px-2 py-1 text-[11.5px] font-medium text-text-primary transition-colors hover:bg-background-tertiary"
            >
              Auto-Hop: {autoHop ? "On" : "Off"}
            </button>
          </div>
        )}
      </div>

      {error ? (
        <div className="flex h-full w-full items-center justify-center text-sm text-text-secondary">
          Failed to load demo city: {error}
        </div>
      ) : !snapshot ? (
        <div className="flex h-full w-full items-center justify-center">
          <Loader />
        </div>
      ) : (
        <CitySceneCanvas snapshot={snapshot} demoAgents={demoAgents} />
      )}
    </div>
  )
}
