"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { Pause, Play } from "@phosphor-icons/react"
import type { CitySnapshot } from "@/lib/types/city"
import type { AgentEvent, AgentEventKind, AgentSession } from "@/lib/tauri"
import { Switch } from "@/components/base/switch/switch"
import { Counter } from "@/components/base/badges/counter"
import { StatusDot } from "@/components/base/badges/status-dot"
import { Chip, type ChipColor } from "@/components/base/badges/chip"
import { Button } from "@/components/base/buttons/button"
import { CloseButton } from "@/components/base/buttons/close-button"
import { SpinnerGlyph } from "@/components/base/spinner/spinner"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/base/segmented-control/segmented-control"
import { AppIcon } from "@/components/ui/app-icon"
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  EyeIcon,
  EyeOffIcon,
  HistoryIcon,
  PinIcon,
  PlusIcon,
  RefreshCwIcon,
  RobotIcon,
  SearchIcon,
  SettingsIcon,
  TerminalIcon,
  WaypointsIcon,
} from "@/components/ui/icons"
import { cx } from "@/utils/cx"
import { useCityStore } from "./use-city-store"
import {
  idleLabel,
  resolveAgentMeta,
  useAgentActivity,
  useAgentHistory,
} from "./use-agent-activity"
import { FileIcon } from "./file-icons"

type ViewTab = "trail" | "files" | "uncommitted"

const VIEW_TABS: { key: ViewTab; label: string }[] = [
  { key: "trail", label: "Trail" },
  { key: "files", label: "Files" },
  { key: "uncommitted", label: "Uncommitted" },
]

const KIND_CHIP: Record<AgentEventKind, { label: string; color: ChipColor }> = {
  read: { label: "Read", color: "cyan" },
  edit: { label: "Edit", color: "orange" },
  create: { label: "Create", color: "lime" },
  delete: { label: "Delete", color: "rose" },
  search: { label: "Search", color: "blue" },
  command: { label: "Cmd", color: "purple" },
  subagent: { label: "Agent", color: "yellow" },
  error: { label: "Error", color: "rose" },
}

const EDIT_KINDS = new Set<AgentEventKind>(["edit", "create", "delete"])

function isEditKind(kind: AgentEventKind): boolean {
  return EDIT_KINDS.has(kind)
}

function formatEventTime(tsMs: number, isoAt: string): string {
  const ms = tsMs > 0 ? tsMs : Date.parse(isoAt)
  if (!Number.isFinite(ms)) return ""
  const diffSec = Math.max(0, Math.round((Date.now() - ms) / 1000))
  if (diffSec < 60) return `${diffSec}s`
  const diffMin = Math.round(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m`
  const diffHr = Math.round(diffMin / 60)
  if (diffHr < 24) return `${diffHr}h`
  return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
}

function filterSessionEvents(events: AgentEvent[], includeReads: boolean): AgentEvent[] {
  if (includeReads) return events
  return events.filter((e) => isEditKind(e.kind))
}

interface SessionNode {
  session: AgentSession
  children: AgentSession[]
}

function groupSessionsByParent(sessions: AgentSession[]): SessionNode[] {
  const byId = new Map<string, AgentSession>()
  for (const s of sessions) byId.set(s.id, s)

  const childrenMap = new Map<string, AgentSession[]>()
  const roots: AgentSession[] = []

  for (const s of sessions) {
    if (s.parentSessionId && byId.has(s.parentSessionId)) {
      const list = childrenMap.get(s.parentSessionId) ?? []
      list.push(s)
      childrenMap.set(s.parentSessionId, list)
    } else {
      roots.push(s)
    }
  }

  return roots.map((session) => ({
    session,
    children: childrenMap.get(session.id) ?? [],
  }))
}

/**
 * The Agents right-hand panel: turn Agent mode on, inspect chronological trails
 * across local coding agents, filter by agent, scrub/replay hops, or review
 * touched and uncommitted files.
 */
export function AgentsPanel({
  snapshot,
  onClose,
}: {
  snapshot: CitySnapshot
  onClose?: () => void
}) {
  const agentMode = useCityStore((s) => s.agentMode)
  const setAgentMode = useCityStore((s) => s.setAgentMode)
  const selectFile = useCityStore((s) => s.selectFile)
  const selectedFile = useCityStore((s) => s.selectedFile)
  const showAgentTrails = useCityStore((s) => s.showAgentTrails)
  const setShowAgentTrails = useCityStore((s) => s.setShowAgentTrails)
  const showBuildingLabels = useCityStore((s) => s.showBuildingLabels)
  const toggleBuildingLabels = useCityStore((s) => s.toggleBuildingLabels)
  const agentTrailIncludeReads = useCityStore((s) => s.agentTrailIncludeReads)
  const setAgentTrailIncludeReads = useCityStore((s) => s.setAgentTrailIncludeReads)
  const selectedAgentSessionId = useCityStore((s) => s.selectedAgentSessionId)
  const setSelectedAgentSessionId = useCityStore((s) => s.setSelectedAgentSessionId)
  const hiddenAgentIds = useCityStore((s) => s.hiddenAgentIds)
  const toggleHiddenAgentId = useCityStore((s) => s.toggleHiddenAgentId)
  const agentTrailCursor = useCityStore((s) => s.agentTrailCursor)
  const setAgentTrailCursor = useCityStore((s) => s.setAgentTrailCursor)

  const queryClient = useQueryClient()
  const { sessions: liveSessions, uncommitted, profiles, error, isLoading } = useAgentActivity()
  const [showHistory, setShowHistory] = useState(false)
  const [scanning, setScanning] = useState(false)
  const { sessions: historySessions, isLoading: historyLoading } = useAgentHistory(
    agentMode && showHistory
  )

  const [viewTab, setViewTab] = useState<ViewTab>("trail")
  const [playing, setPlaying] = useState(false)

  // Merge live sessions with optional persisted history (deduplicated by session id).
  const allSessions = useMemo(() => {
    if (!showHistory || historySessions.length === 0) return liveSessions
    const seen = new Set(liveSessions.map((s) => s.id))
    const older = historySessions.filter((s) => !seen.has(s.id))
    return [...liveSessions, ...older]
  }, [liveSessions, historySessions, showHistory])

  const indexByPath = useMemo(
    () => new Map(snapshot.files.map((f, i) => [f.path, i])),
    [snapshot.files]
  )

  // Unique agent IDs present across sessions for filter chips.
  const agentChipItems = useMemo(() => {
    const counts = new Map<string, number>()
    for (const s of allSessions) {
      counts.set(s.agent, (counts.get(s.agent) ?? 0) + 1)
    }
    return [...counts.entries()].map(([agentId, count]) => ({
      id: agentId,
      count,
      meta: resolveAgentMeta(agentId, profiles),
    }))
  }, [allSessions, profiles])

  const visibleSessions = useMemo(() => {
    return allSessions.filter((s) => {
      if (hiddenAgentIds.has(s.agent)) return false
      if (
        selectedAgentSessionId &&
        s.id !== selectedAgentSessionId &&
        s.parentSessionId !== selectedAgentSessionId
      ) {
        return false
      }
      return true
    })
  }, [allSessions, hiddenAgentIds, selectedAgentSessionId])

  const sessionTree = useMemo(
    () => groupSessionsByParent(visibleSessions),
    [visibleSessions]
  )

  // Global 1-based file-anchored step index matching buildAgentHops() so 3D badges (#1, #2…)
  // and the playback scrubber stay 1:1 with Trail rows.
  const { globalSteps, stepIndexByEventKey } = useMemo(() => {
    const raw: { session: AgentSession; event: AgentEvent; filePath: string; key: string }[] = []
    for (const session of visibleSessions) {
      for (const event of session.events ?? []) {
        if (!event.filePath) continue
        if (!agentTrailIncludeReads && !isEditKind(event.kind)) continue
        raw.push({
          session,
          event,
          filePath: event.filePath,
          key: `${session.id}:${event.seq}`,
        })
      }
    }
    raw.sort((a, b) => {
      if (a.event.tsMs !== b.event.tsMs) return a.event.tsMs - b.event.tsMs
      if (a.event.seq !== b.event.seq) return a.event.seq - b.event.seq
      return a.session.id.localeCompare(b.session.id)
    })
    const map = new Map<string, number>()
    raw.forEach((item, idx) => {
      map.set(item.key, idx + 1)
    })
    return { globalSteps: raw, stepIndexByEventKey: map }
  }, [visibleSessions, agentTrailIncludeReads])

  const maxStep = globalSteps.length
  const safeMaxStep = Number.isFinite(maxStep) && maxStep > 0 ? maxStep : 0
  const safeCursor =
    agentTrailCursor == null || !Number.isFinite(agentTrailCursor)
      ? safeMaxStep
      : Math.min(Math.max(agentTrailCursor, 0), safeMaxStep)
  const effectiveCursor = safeCursor

  // Focus the building at a given 1-based global step index during playback/stepping.
  const focusStepFile = useCallback(
    (step: number) => {
      if (step <= 0 || step > globalSteps.length) return
      const item = globalSteps[step - 1]
      if (item?.filePath) {
        const idx = indexByPath.get(item.filePath)
        if (idx !== undefined) selectFile(item.filePath, idx)
      }
    },
    [globalSteps, indexByPath, selectFile]
  )

  // Playback timer advancing agentTrailCursor step by step.
  useEffect(() => {
    if (!playing || !agentMode || maxStep === 0) return
    const timer = window.setInterval(() => {
      const current = useCityStore.getState().agentTrailCursor
      const next = current === null || current >= maxStep ? 1 : current + 1
      setAgentTrailCursor(next)
      focusStepFile(next)
      if (next >= maxStep) {
        setPlaying(false)
      }
    }, 850)
    return () => window.clearInterval(timer)
  }, [playing, agentMode, maxStep, setAgentTrailCursor, focusStepFile])

  useEffect(() => {
    if (!agentMode || maxStep === 0) {
      setPlaying(false)
    }
  }, [agentMode, maxStep])

  // Uncommitted files no agent edit accounts for: yours, or an agent's shell command.
  const otherUncommitted = useMemo(() => {
    const edited = new Set(
      allSessions.flatMap((s) => s.files.filter((f) => f.edited).map((f) => f.path))
    )
    return [...uncommitted].filter((path) => !edited.has(path)).sort()
  }, [allSessions, uncommitted])

  const openAgentSettings = useCallback(() => {
    window.dispatchEvent(new CustomEvent("codecity:open-settings", { detail: "agents" }))
  }, [])

  const handleScanPc = useCallback(() => {
    setScanning(true)
    void Promise.all([
      queryClient.invalidateQueries({ queryKey: ["agents-discover"] }),
      queryClient.invalidateQueries({ queryKey: ["agent-profiles"] }),
      queryClient.invalidateQueries({ queryKey: ["agent-activity"] }),
    ]).finally(() => {
      window.setTimeout(() => setScanning(false), 350)
    })
  }, [queryClient])

  const handleTogglePlay = useCallback(() => {
    if (maxStep === 0) return
    if (playing) {
      setPlaying(false)
      return
    }
    if (agentTrailCursor === null || agentTrailCursor >= maxStep) {
      setAgentTrailCursor(1)
      focusStepFile(1)
    }
    setPlaying(true)
  }, [maxStep, playing, agentTrailCursor, setAgentTrailCursor, focusStepFile])

  const handleStepBack = useCallback(() => {
    if (maxStep === 0) return
    setPlaying(false)
    const next = Math.max(1, (agentTrailCursor ?? maxStep) - 1)
    setAgentTrailCursor(next)
    focusStepFile(next)
  }, [maxStep, agentTrailCursor, setAgentTrailCursor, focusStepFile])

  const handleStepForward = useCallback(() => {
    if (maxStep === 0) return
    setPlaying(false)
    const base = agentTrailCursor ?? maxStep
    if (base >= maxStep) {
      setAgentTrailCursor(null)
    } else {
      const next = base + 1
      setAgentTrailCursor(next)
      focusStepFile(next)
    }
  }, [maxStep, agentTrailCursor, setAgentTrailCursor, focusStepFile])

  const handleGoLive = useCallback(() => {
    setPlaying(false)
    setAgentTrailCursor(null)
  }, [setAgentTrailCursor])

  const renderFileRow = (path: string, trailing: React.ReactNode) => {
    const name = path.split("/").pop() ?? path
    const index = indexByPath.get(path)
    return (
      <button
        key={path}
        type="button"
        disabled={index === undefined}
        onClick={() => selectFile(path, index)}
        title={index === undefined ? `${path} is not in the city` : path}
        className={cx(
          "flex h-8 w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 text-left text-body-2-regular transition-colors disabled:cursor-not-allowed disabled:opacity-50",
          selectedFile === path
            ? "bg-background-tertiary-default text-text-primary"
            : "text-text-secondary enabled:hover:bg-background-primary-hover enabled:hover:text-text-primary"
        )}
      >
        <FileIcon name={name} className="!size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{name}</span>
        {trailing}
      </button>
    )
  }

  const uncommittedDot = (
    <span className="size-1.5 shrink-0 rounded-full bg-status-orange-text" title="Not committed" />
  )

  const renderTrailSession = (session: AgentSession, isChild = false) => {
    const meta = resolveAgentMeta(session.agent, profiles)
    const events = filterSessionEvents(session.events ?? [], agentTrailIncludeReads)
    const current = session.currentFile?.split("/").pop()
    const isFocused = selectedAgentSessionId === session.id

    return (
      <section
        key={session.id}
        className={cx(
          "mb-2 rounded-xl border border-(--border-pixel) bg-(--bg-card) p-1",
          isChild && "ml-3"
        )}
      >
        <div className="flex items-center gap-1.5 px-2 pb-1 pt-1.5">
          <StatusDot color={session.active ? "green" : "yellow"} halo={session.active} />
          <span
            aria-hidden="true"
            className="size-2 shrink-0 rounded-full"
            style={{ backgroundColor: meta.color }}
          />
          <span className="truncate text-body-2-medium text-text-primary">
            {meta.name}
          </span>
          {isChild && (
            <Chip variant="caption" color="neutral" className="!py-px">
              sub
            </Chip>
          )}
          <span className="min-w-0 flex-1 truncate text-caption-1-regular text-text-tertiary">
            {session.active
              ? current
                ? `on ${current}`
                : "working"
              : idleLabel(session.idleSeconds)}
          </span>
          <Button
            variant="quiet"
            size="xs"
            iconOnly
            leadingIcon={PinIcon}
            aria-label={isFocused ? "Show all sessions" : "Focus this session"}
            aria-pressed={isFocused}
            title={isFocused ? "Showing only this session (click to show all)" : "Focus this session trail"}
            onClick={() => setSelectedAgentSessionId(isFocused ? null : session.id)}
            className={cx(
              "size-5 rounded-md",
              isFocused && "bg-primary/15 text-primary"
            )}
          />
          <Counter color={isFocused ? "primary" : "neutral"}>{events.length}</Counter>
        </div>

        {events.length === 0 ? (
          <p className="px-2.5 py-1 text-caption-1-regular text-text-tertiary">
            {agentTrailIncludeReads
              ? "No recorded trail steps yet."
              : "Only read/search steps so far."}
          </p>
        ) : (
          <div className="space-y-0.5">
            {(() => {
              let lastFileStep = 0
              return events.map((ev, idx) => {
                const fileStepNum = stepIndexByEventKey.get(`${session.id}:${ev.seq}`)
                if (fileStepNum !== undefined) lastFileStep = fileStepNum
                const cursorTarget = fileStepNum ?? lastFileStep
                const chip = KIND_CHIP[ev.kind] ?? { label: ev.toolName, color: "neutral" as ChipColor }
                const fileName = ev.filePath ? ev.filePath.split("/").pop() ?? ev.filePath : null
                const fileIndex = ev.filePath ? indexByPath.get(ev.filePath) : undefined
                const isFuture =
                  agentTrailCursor !== null &&
                  fileStepNum !== undefined &&
                  fileStepNum > agentTrailCursor
                const isCursorStep =
                  agentTrailCursor !== null &&
                  fileStepNum !== undefined &&
                  fileStepNum === agentTrailCursor
                const isSelected = Boolean(ev.filePath && selectedFile === ev.filePath && isCursorStep)

                return (
                  <button
                    key={`${session.id}-${ev.seq}-${idx}`}
                    type="button"
                    onClick={() => {
                      setPlaying(false)
                      if (cursorTarget > 0) {
                        setAgentTrailCursor(cursorTarget)
                      }
                      if (ev.filePath && fileIndex !== undefined) {
                        selectFile(ev.filePath, fileIndex)
                      }
                    }}
                    title={ev.filePath ?? ev.summary ?? ev.toolName}
                    className={cx(
                      "flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-md px-2 text-left text-body-2-regular transition-colors",
                      isSelected || isCursorStep
                        ? "bg-background-tertiary-default text-text-primary"
                        : "text-text-secondary hover:bg-background-primary-hover hover:text-text-primary",
                      isFuture && "opacity-40"
                    )}
                  >
                    <span className="w-6 shrink-0 font-mono text-caption-1-regular tabular-nums text-text-tertiary">
                      {fileStepNum !== undefined ? `#${fileStepNum}` : "·"}
                    </span>
                    <Chip
                      variant="caption"
                      color={chip.color}
                      className="shrink-0 !py-px"
                    >
                      {chip.label}
                    </Chip>
                    {fileName ? (
                      <>
                        <FileIcon name={fileName} className="!size-3.5 shrink-0" />
                        <span className="min-w-0 flex-1 truncate">{fileName}</span>
                      </>
                    ) : (
                      <>
                        <AppIcon
                          icon={
                            ev.kind === "command"
                              ? TerminalIcon
                              : ev.kind === "search"
                                ? SearchIcon
                                : ev.kind === "error"
                                  ? CircleAlertIcon
                                  : WaypointsIcon
                          }
                          className="size-3.5 shrink-0 text-text-tertiary"
                        />
                        <span className="min-w-0 flex-1 truncate text-text-tertiary">
                          {ev.summary || ev.toolName}
                        </span>
                      </>
                    )}
                    <span className="shrink-0 font-mono text-caption-1-regular tabular-nums text-text-tertiary">
                      {formatEventTime(ev.tsMs, ev.at)}
                    </span>
                  </button>
                )
              })
            })()}
          </div>
        )}
      </section>
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-transparent">
      {/* Panel header matching unified workspace capsule */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-(--border-pixel) bg-(--bg) px-3">
        <span className="flex min-w-0 items-center gap-1.5 truncate text-body-2-medium text-text-primary">
          <AppIcon icon={RobotIcon} className="size-3.5 shrink-0 text-primary" />
          Agents
          {agentMode && liveSessions.some((s) => s.active) && (
            <StatusDot color="green" halo={false} />
          )}
        </span>
        <div className="flex shrink-0 items-center gap-1">
          {agentMode && (
            <Button
              variant="quiet"
              size="xs"
              iconOnly
              leadingIcon={HistoryIcon}
              aria-label={showHistory ? "Hide persisted history" : "Show persisted history"}
              aria-pressed={showHistory}
              title={showHistory ? "Showing persisted history" : "Load persisted session history"}
              onClick={() => setShowHistory((v) => !v)}
              className={cx("rounded-full", showHistory && "bg-primary/12 text-primary")}
            />
          )}
          {onClose && (
            <CloseButton
              size="sm"
              onClick={onClose}
              aria-label="Close agents panel"
              title="Close"
            />
          )}
        </div>
      </div>

      {/* Header card: Agent Mode switch + Scan PC / + Add Agent shortcuts */}
      <div className="mx-2.5 mt-2.5 mb-2 shrink-0 rounded-xl border border-(--border-pixel) bg-(--bg-card) px-3 py-2.5">
        <div className="flex items-center justify-between gap-2.5">
          <div id="cc-agent-mode-label" className="flex min-w-0 flex-col">
            <span className="text-body-2-medium text-text-primary">Agent mode</span>
            <span className="text-caption-1-regular text-text-tertiary">
              Live trails from local coding agents
            </span>
          </div>
          <Switch
            id="cc-agent-mode"
            aria-labelledby="cc-agent-mode-label"
            size="sm"
            isSelected={agentMode}
            onChange={setAgentMode}
          />
        </div>
        <div className="mt-2 flex items-center gap-1.5 border-t border-separator-border pt-2">
          <Button
            variant="secondary"
            size="xs"
            disabled={scanning}
            onClick={handleScanPc}
            aria-label="Scan PC for agents"
            title="Rescan PC agents and refresh live activity"
            className="gap-1"
          >
            {scanning ? (
              <SpinnerGlyph size="xs" />
            ) : (
              <AppIcon icon={RefreshCwIcon} className="size-3.5" />
            )}
            <span>Scan PC</span>
          </Button>
          <Button
            variant="secondary"
            size="xs"
            leadingIcon={PlusIcon}
            onClick={openAgentSettings}
            aria-label="Add agent"
            title="Add custom agent or configure hooks in Settings"
          >
            Add Agent
          </Button>
          <span className="flex-1" />
          <Button
            variant="quiet"
            size="xs"
            iconOnly
            leadingIcon={SettingsIcon}
            aria-label="Configure agents"
            title="Configure agents in Settings"
            onClick={openAgentSettings}
          />
        </div>
      </div>

      {!agentMode ? (
        <div className="space-y-2.5 px-3.5 pt-1 text-caption-1-regular text-text-tertiary">
          <p>
            Reads local session logs from Claude Code, Codex, Cursor, OpenCode, Antigravity, Gemini
            CLI, custom agent profiles, and local hooks/OTLP to map chronological file trails and
            uncommitted edits directly on the city. Nothing leaves this computer.
          </p>
        </div>
      ) : error ? (
        <p className="px-3.5 pt-1 text-caption-1-regular text-text-tertiary">
          Agent mode works in the desktop app, on projects opened from a local folder.
        </p>
      ) : (
        <>
          {/* View mode SegmentedControl */}
          <div className="shrink-0 px-2.5 pb-2">
            <SegmentedControl
              aria-label="Agent view"
              variant="solid"
              selectedKeys={new Set([viewTab])}
              onSelectionChange={(keys) => {
                const first = [...keys][0]
                if (first === "trail" || first === "files" || first === "uncommitted") {
                  setViewTab(first)
                }
              }}
              className="w-full"
            >
              {VIEW_TABS.map((t) => (
                <SegmentedControlItem
                  key={t.key}
                  id={t.key}
                  className="h-7 flex-1 justify-center text-body-2-regular"
                >
                  {t.label}
                </SegmentedControlItem>
              ))}
            </SegmentedControl>
          </div>

          {/* Agent filter chips */}
          {agentChipItems.length > 0 && (
            <div className="flex shrink-0 flex-wrap items-center gap-1 px-2.5 pb-2">
              {agentChipItems.map(({ id, count, meta }) => {
                const hidden = hiddenAgentIds.has(id)
                return (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={!hidden}
                    onClick={() => toggleHiddenAgentId(id)}
                    title={hidden ? `Show ${meta.name}` : `Hide ${meta.name}`}
                    className="cursor-pointer outline-none"
                  >
                    <Chip
                      variant="caption"
                      color={hidden ? "soft" : "gray"}
                      className={cx(
                        "gap-1.5 border px-2 py-0.5 text-caption-1-regular transition-opacity",
                        hidden
                          ? "border-transparent opacity-45"
                          : "border-separator-border opacity-100"
                      )}
                    >
                      <span
                        aria-hidden="true"
                        className="size-2 shrink-0 rounded-full"
                        style={{ backgroundColor: meta.color }}
                      />
                      <span>{meta.name}</span>
                      <span className="tabular-nums text-text-tertiary">{count}</span>
                    </Chip>
                  </button>
                )
              })}
              {selectedAgentSessionId && (
                <button
                  type="button"
                  onClick={() => setSelectedAgentSessionId(null)}
                  className="cursor-pointer outline-none"
                  title="Clear focused session"
                >
                  <Chip variant="caption" color="blue" className="gap-1 px-2 py-0.5 text-caption-1-regular">
                    Focused · Reset
                  </Chip>
                </button>
              )}
            </div>
          )}

          {/* Main scrollable body */}
          <div className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-3 scroll-thin">
            {visibleSessions.length === 0 && (
              <p className="px-1.5 py-2 text-caption-1-regular text-text-tertiary">
                {isLoading || historyLoading
                  ? "Looking for agent sessions…"
                  : allSessions.length > 0
                    ? "All active agents are filtered out."
                    : "No agent has worked in this project in the last 12 hours."}
              </p>
            )}

            {viewTab === "trail" &&
              sessionTree.map(({ session, children }) => (
                <div key={session.id}>
                  {renderTrailSession(session, false)}
                  {children.map((child) => renderTrailSession(child, true))}
                </div>
              ))}

            {viewTab !== "trail" &&
              visibleSessions.map((session) => {
                const meta = resolveAgentMeta(session.agent, profiles)
                const files = session.files.filter((f) =>
                  viewTab === "files" ? true : f.edited && uncommitted.has(f.path)
                )
                const current = session.currentFile?.split("/").pop()
                return (
                  <section key={session.id} className="mb-2 rounded-xl border border-(--border-pixel) bg-(--bg-card) p-1">
                    <div className="flex items-center gap-1.5 px-2 pb-1 pt-1.5">
                      <StatusDot color={session.active ? "green" : "yellow"} halo={session.active} />
                      <span
                        aria-hidden="true"
                        className="size-2 shrink-0 rounded-full"
                        style={{ backgroundColor: meta.color }}
                      />
                      <span className="truncate text-body-2-medium text-text-primary">
                        {meta.name}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-caption-1-regular text-text-tertiary">
                        {session.active
                          ? current
                            ? `on ${current}`
                            : "working"
                          : idleLabel(session.idleSeconds)}
                      </span>
                      <Counter color="neutral">{files.length}</Counter>
                    </div>
                    {files.length === 0 ? (
                      <p className="px-2.5 text-caption-1-regular text-text-tertiary">
                        {viewTab === "uncommitted"
                          ? "Everything it edited is committed."
                          : "No files recorded yet."}
                      </p>
                    ) : (
                      files.map((f) =>
                        renderFileRow(
                          f.path,
                          <>
                            {!f.edited && (
                              <span className="shrink-0 text-caption-1-regular text-text-tertiary">read</span>
                            )}
                            {f.edited && f.edits > 1 && (
                              <span className="shrink-0 text-caption-1-regular tabular-nums text-text-tertiary">
                                {f.edits} edits
                              </span>
                            )}
                            {f.edited && uncommitted.has(f.path) && uncommittedDot}
                          </>
                        )
                      )
                    )}
                  </section>
                )
              })}

            {viewTab === "uncommitted" && otherUncommitted.length > 0 && (
              <section className="mb-2 rounded-xl border border-(--border-pixel) bg-(--bg-card) p-1">
                <div className="flex items-center gap-2 px-2 pb-1 pt-1.5">
                  <span className="size-2 shrink-0 rounded-full bg-status-orange-text" />
                  <span className="text-body-2-medium text-text-primary">
                    Other uncommitted
                  </span>
                  <span className="flex-1" />
                  <Counter color="neutral">{otherUncommitted.length}</Counter>
                </div>
                <p className="px-2 pb-1 text-caption-1-regular text-text-tertiary">
                  Changed by you, or by an agent through a shell command.
                </p>
                {otherUncommitted.map((path) => renderFileRow(path, uncommittedDot))}
              </section>
            )}
          </div>

          {/* Bottom Trail Playback Bar */}
          <div className="shrink-0 space-y-2 border-t border-(--border-pixel) bg-(--bg) px-3 py-2.5">
            <div className="flex items-center gap-1">
              <Button
                variant="secondary"
                size="xs"
                iconOnly
                leadingIcon={playing ? Pause : Play}
                disabled={maxStep === 0}
                onClick={handleTogglePlay}
                aria-label={playing ? "Pause trail replay" : "Play trail replay"}
                title={playing ? "Pause replay" : "Replay trail"}
              />
              <Button
                variant="quiet"
                size="xs"
                iconOnly
                leadingIcon={ChevronLeftIcon}
                disabled={maxStep === 0 || effectiveCursor <= 1}
                onClick={handleStepBack}
                aria-label="Previous step"
                title="Previous step"
              />
              <Button
                variant="quiet"
                size="xs"
                iconOnly
                leadingIcon={ChevronRightIcon}
                disabled={maxStep === 0 || agentTrailCursor === null}
                onClick={handleStepForward}
                aria-label="Next step"
                title="Next step"
              />
              <Button
                variant={agentTrailCursor === null ? "secondary" : "quiet"}
                size="xs"
                onClick={handleGoLive}
                aria-pressed={agentTrailCursor === null}
                title="Jump to live head"
                className="gap-1 px-1.5"
              >
                <StatusDot
                  color={agentTrailCursor === null ? "green" : "yellow"}
                  halo={false}
                />
                <span>Live</span>
              </Button>

              <span className="flex-1" />

              <Button
                variant={showBuildingLabels ? "secondary" : "quiet"}
                size="xs"
                aria-pressed={showBuildingLabels}
                onClick={toggleBuildingLabels}
                title={
                  showBuildingLabels
                    ? "Hide building, waypoint, and agent labels"
                    : "Show building, waypoint, and agent labels"
                }
                className="px-1.5 text-caption-1-regular"
              >
                Labels
              </Button>
              <Button
                variant={agentTrailIncludeReads ? "secondary" : "quiet"}
                size="xs"
                aria-pressed={agentTrailIncludeReads}
                onClick={() => setAgentTrailIncludeReads(!agentTrailIncludeReads)}
                title={
                  agentTrailIncludeReads
                    ? "Showing reads and edits (click for edits only)"
                    : "Showing edits only (click to include reads)"
                }
                className="px-1.5 text-caption-1-regular"
              >
                Reads
              </Button>
              <Button
                variant={showAgentTrails ? "secondary" : "quiet"}
                size="xs"
                iconOnly
                leadingIcon={showAgentTrails ? EyeIcon : EyeOffIcon}
                aria-label={showAgentTrails ? "Hide 3D trails" : "Show 3D trails"}
                aria-pressed={showAgentTrails}
                title={showAgentTrails ? "Hide 3D trails" : "Show 3D trails"}
                onClick={() => setShowAgentTrails(!showAgentTrails)}
              />
            </div>

            <div className="flex items-center gap-2">
              <input
                type="range"
                min={0}
                max={safeMaxStep}
                value={safeCursor}
                disabled={safeMaxStep === 0}
                aria-label="Trail step scrubber"
                onChange={(e) => {
                  const val = Number(e.target.value)
                  setPlaying(false)
                  if (val >= safeMaxStep) {
                    setAgentTrailCursor(null)
                  } else {
                    setAgentTrailCursor(val)
                    focusStepFile(val)
                  }
                }}
                className="h-1.5 min-w-0 flex-1 cursor-pointer accent-accent-400 disabled:cursor-not-allowed disabled:opacity-40"
              />
              <span className="shrink-0 font-mono text-caption-1-regular tabular-nums text-text-tertiary">
                {safeMaxStep === 0
                  ? "0/0"
                  : agentTrailCursor == null || !Number.isFinite(agentTrailCursor)
                    ? `Live · ${safeMaxStep}`
                    : `${safeCursor}/${safeMaxStep}`}
              </span>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
