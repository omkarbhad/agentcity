"use client"

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react"
import { DropdownMenu } from "radix-ui"
import type { CitySnapshot } from "@/lib/types/city"
import type { AgentEvent, AgentEventKind, AgentSession } from "@/lib/tauri"
import { Switch } from "@/components/base/switch/switch"
import { Button } from "@/components/base/buttons/button"
import { CloseButton } from "@/components/base/buttons/close-button"
import { MENU_DIVIDER, MENU_PANEL, MENU_ROW } from "@/components/base/dropdown/menu-styles"
import { AppIcon } from "@/components/ui/app-icon"
import { EmptyState } from "@/components/ui/empty-state"
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  MoreIcon,
  PauseIcon,
  PlayIcon,
  SearchIcon,
  TerminalIcon,
  WaypointsIcon,
  type AppIconType,
} from "@/components/ui/icons"
import { showsStepNumbers } from "@/lib/visualization/agent-hops"
import { stepSubject } from "@/lib/visualization/agent-status"
import { cx } from "@/utils/cx"
import { useCityStore } from "./use-city-store"
import { openSettings } from "@/lib/open-settings"
import { resolveAgentMeta, useAgentActivity, useAgentHistory } from "./use-agent-activity"
import { AgentSessionHead } from "./agent-session-head"
import { FileIcon } from "./file-icons"
import { MascotSprite } from "./mascot-sprite"
import { Segments } from "./setting-rows"

/** Steps a session shows before the rest is asked for. */
const LATEST_STEPS = 8

type ViewTab = "trail" | "files" | "uncommitted"

const VIEW_TABS: { key: ViewTab; label: string }[] = [
  { key: "trail", label: "Trail" },
  { key: "files", label: "Files" },
  { key: "uncommitted", label: "Uncommitted" },
]

const KIND_WORD: Partial<Record<AgentEventKind, string>> = {
  read: "read",
  edit: "edited",
  create: "created",
  delete: "deleted",
  search: "searched",
  subagent: "sub-agent",
  error: "failed",
}

/** Steps without a file of their own. */
const KIND_ICON: Partial<Record<AgentEventKind, AppIconType>> = {
  command: TerminalIcon,
  search: SearchIcon,
  error: CircleAlertIcon,
}

/** Long enough for an agent to fly to the next file before the following step. */
const REPLAY_STEP_MS = 1200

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

  const { sessions: liveSessions, uncommitted, profiles, error, isLoading } = useAgentActivity()
  const [showHistory, setShowHistory] = useState(false)
  const { sessions: historySessions, isLoading: historyLoading } = useAgentHistory(
    agentMode && showHistory
  )

  const [viewTab, setViewTab] = useState<ViewTab>("trail")
  const [playing, setPlaying] = useState(false)
  /** Sessions with their whole trail open. */
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set())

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
    }, REPLAY_STEP_MS)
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

  const renderSessionHead = (session: AgentSession, isChild = false) => {
    const isPinned = selectedAgentSessionId === session.id
    return (
      <AgentSessionHead
        session={session}
        profiles={profiles}
        isChild={isChild}
        isPinned={isPinned}
        onPin={() => setSelectedAgentSessionId(isPinned ? null : session.id)}
      />
    )
  }

  const row = "flex min-h-8 w-full py-1.5 cursor-pointer items-center gap-2 rounded-xl px-2.5 text-left text-[13px] transition-colors"
  const rowState = (chosen: boolean) =>
    chosen ? "bg-(--selected) text-text-primary" : "text-text-secondary enabled:hover:bg-(--hover) enabled:hover:text-text-primary"

  const renderFileRow = (path: string, trailing: ReactNode) => {
    const name = path.split("/").pop() ?? path
    const index = indexByPath.get(path)
    return (
      <button
        key={path}
        type="button"
        disabled={index === undefined}
        onClick={() => selectFile(path, index)}
        title={index === undefined ? `${path} is not in the city` : path}
        className={cx(row, "disabled:cursor-not-allowed disabled:opacity-50", rowState(selectedFile === path))}
      >
        <FileIcon name={name} className="!size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{name}</span>
        <span className="shrink-0 text-[12px] tabular-nums text-text-tertiary">{trailing}</span>
      </button>
    )
  }

  const renderTrailSession = (session: AgentSession, isChild = false) => {
    const events = filterSessionEvents(session.events ?? [], agentTrailIncludeReads)
    // A command has no place in the city: choosing it goes to the file step before it
    let lastFileStep = 0
    const rows = events
      .map((ev) => {
        const step = stepIndexByEventKey.get(`${session.id}:${ev.seq}`)
        if (step !== undefined) lastFileStep = step
        return { ev, step, goTo: lastFileStep }
      })
      .reverse()
    const numbered = showsStepNumbers({ cursor: agentTrailCursor, selectedSessionId: selectedAgentSessionId })
    // A replay can stop at any step, so it shows them all.
    const all = opened.has(session.id) || agentTrailCursor !== null || rows.length <= LATEST_STEPS + 1

    return (
      <section key={session.id} className={cx("mb-4", isChild && "ml-4")}>
        {renderSessionHead(session, isChild)}
        {events.length === 0 && (
          <p className="px-2.5 text-[12px] text-text-tertiary">
            {agentTrailIncludeReads ? "Nothing recorded yet." : "It has only read and searched so far."}
          </p>
        )}
        {(all ? rows : rows.slice(0, LATEST_STEPS)).map(({ ev, step, goTo }) => {
          const fileName = ev.filePath?.split("/").pop()
          const isCursor = agentTrailCursor !== null && step === agentTrailCursor
          return (
            <button
              key={ev.seq}
              type="button"
              onClick={() => {
                setPlaying(false)
                if (goTo > 0) setAgentTrailCursor(goTo)
                const index = ev.filePath ? indexByPath.get(ev.filePath) : undefined
                if (ev.filePath && index !== undefined) selectFile(ev.filePath, index)
              }}
              title={[ev.summary, ev.filePath].filter(Boolean).join("\n") || ev.toolName}
              className={cx(
                row,
                rowState(isCursor),
                agentTrailCursor !== null && step !== undefined && step > agentTrailCursor && "opacity-40",
              )}
            >
              {numbered && <span className="w-6 shrink-0 text-[12px] tabular-nums text-text-tertiary">{step}</span>}
              {fileName && ev.kind !== "command" ? (
                <FileIcon name={fileName} className="!size-3.5 shrink-0" />
              ) : (
                <AppIcon icon={KIND_ICON[ev.kind] ?? WaypointsIcon} className="size-3.5 shrink-0 text-text-tertiary" />
              )}
              <span className="line-clamp-2 min-w-0 flex-1 leading-snug break-words">{stepSubject(ev)}</span>
              {ev.kind !== "command" && (
                <span className={cx("shrink-0 text-[12px]", ev.kind === "error" ? "text-(--sev-high)" : "text-text-tertiary")}>
                  {KIND_WORD[ev.kind] ?? ev.toolName}
                </span>
              )}
              <span className="w-8 shrink-0 text-right text-[12px] tabular-nums text-text-tertiary">
                {formatEventTime(ev.tsMs, ev.at)}
              </span>
            </button>
          )
        })}
        {!all && (
          <Button variant="quiet" size="xs" className="ml-1" onClick={() => setOpened((now) => new Set(now).add(session.id))}>
            Show all {rows.length} steps
          </Button>
        )}
      </section>
    )
  }

  const options = [
    { label: "Paths between files", on: showAgentTrails, set: setShowAgentTrails },
    { label: "Reads and searches", on: agentTrailIncludeReads, set: setAgentTrailIncludeReads },
    { label: "Names on buildings", on: showBuildingLabels, set: toggleBuildingLabels },
    { label: "Older sessions", on: showHistory, set: setShowHistory },
  ]

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex h-12 shrink-0 items-center gap-1 pr-2.5 pl-4">
        <h2 className="min-w-0 flex-1 truncate text-[14px] font-medium text-text-primary">Agents</h2>
        <Switch
          aria-label="Show agents in the city"
          isSelected={agentMode}
          onChange={setAgentMode}
          className="mr-1.5"
        />
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <Button variant="quiet" size="small" iconOnly leadingIcon={MoreIcon} aria-label="What to show" title="What to show" />
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content align="end" sideOffset={6} className={MENU_PANEL}>
              {options.map((option) => (
                <DropdownMenu.CheckboxItem
                  key={option.label}
                  checked={option.on}
                  disabled={!agentMode}
                  onCheckedChange={(on) => option.set(on)}
                  onSelect={(e) => e.preventDefault()}
                  className={MENU_ROW}
                >
                  <span className="flex-1">{option.label}</span>
                  <DropdownMenu.ItemIndicator>
                    <AppIcon icon={CheckIcon} className="size-3.5" />
                  </DropdownMenu.ItemIndicator>
                </DropdownMenu.CheckboxItem>
              ))}
              <DropdownMenu.Separator className={MENU_DIVIDER} />
              <DropdownMenu.Item className={MENU_ROW} onSelect={() => openSettings("agents")}>
                Agent settings
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
        {onClose && <CloseButton size="sm" onClick={onClose} aria-label="Close agents" title="Close" />}
      </div>

      {!agentMode ? (
        <EmptyState
          title="See your agents at work"
          description="Coding agents write down every file they open. Agentcity reads those logs on this computer and walks each agent through the city. Nothing is sent anywhere."
          action={<Button onClick={() => setAgentMode(true)}>Show agents</Button>}
        />
      ) : error ? (
        <EmptyState title="No agents here" description="Agents show up in the desktop app, for projects opened from a folder." />
      ) : (
        <>
          <div className="shrink-0 px-3 pb-3">
            <Segments label="Agent view" value={viewTab} options={VIEW_TABS} onChange={setViewTab} className="w-full" />
          </div>

          {agentChipItems.length > 1 && (
            <div className="flex shrink-0 flex-wrap gap-1.5 px-3 pb-3">
              {agentChipItems.map(({ id, meta }) => {
                const shown = !hiddenAgentIds.has(id)
                return (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={shown}
                    onClick={() => toggleHiddenAgentId(id)}
                    title={shown ? `Hide ${meta.name}` : `Show ${meta.name}`}
                    className={cx(
                      "flex h-7 cursor-pointer items-center gap-1 rounded-full pr-3 pl-1.5 text-[12px] transition-[color,opacity]",
                      shown ? "glass text-text-primary" : "text-text-tertiary opacity-60 hover:opacity-100",
                    )}
                  >
                    <MascotSprite agentId={id} color={meta.color} icon={meta.icon} size={16} />
                    {meta.name}
                  </button>
                )
              })}
            </div>
          )}

          <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-3 scroll-thin">
            {visibleSessions.length === 0 && (
              <p className="px-2.5 py-2 text-[12px] leading-relaxed text-text-tertiary">
                {isLoading || historyLoading
                  ? "Looking for sessions…"
                  : allSessions.length > 0
                    ? "Every agent is hidden."
                    : "No agent has worked in this project in the last 12 hours."}
              </p>
            )}

            {viewTab === "trail" &&
              sessionTree.map(({ session, children }) => (
                <div key={session.id}>
                  {renderTrailSession(session)}
                  {children.map((child) => renderTrailSession(child, true))}
                </div>
              ))}

            {viewTab !== "trail" &&
              visibleSessions.map((session) => {
                const files = session.files.filter((f) => viewTab === "files" || (f.edited && uncommitted.has(f.path)))
                return (
                  <section key={session.id} className="mb-4">
                    {renderSessionHead(session)}
                    {files.length === 0 && (
                      <p className="px-2.5 text-[12px] text-text-tertiary">
                        {viewTab === "uncommitted" ? "Everything it edited is committed." : "No files yet."}
                      </p>
                    )}
                    {files.map((f) =>
                      renderFileRow(
                        f.path,
                        !f.edited
                          ? "read"
                          : [f.edits > 1 && `${f.edits} edits`, viewTab === "files" && uncommitted.has(f.path) && "uncommitted"]
                              .filter(Boolean)
                              .join(", "),
                      ),
                    )}
                  </section>
                )
              })}

            {viewTab === "uncommitted" && otherUncommitted.length > 0 && (
              <section className="mb-4">
                <div className="px-2.5 pt-2 pb-1.5">
                  <h3 className="text-[13px] font-medium text-text-primary">Not from an agent</h3>
                  <p className="text-[12px] text-text-tertiary">Changed by you, or by a command an agent ran</p>
                </div>
                {otherUncommitted.map((path) => renderFileRow(path, null))}
              </section>
            )}
          </div>

          {safeMaxStep > 0 && (
            <div className="flex shrink-0 items-center gap-1 border-t border-separator-border py-2.5 pr-3 pl-2.5">
              <Button
                variant="secondary"
                size="small"
                iconOnly
                leadingIcon={playing ? PauseIcon : PlayIcon}
                onClick={handleTogglePlay}
                aria-label={playing ? "Pause" : "Replay"}
                title={playing ? "Pause" : "Replay from the first step"}
              />
              <Button
                variant="quiet"
                size="xs"
                iconOnly
                leadingIcon={ChevronLeftIcon}
                disabled={safeCursor <= 1}
                onClick={handleStepBack}
                aria-label="Previous step"
                title="Previous step"
              />
              <Button
                variant="quiet"
                size="xs"
                iconOnly
                leadingIcon={ChevronRightIcon}
                disabled={agentTrailCursor === null}
                onClick={handleStepForward}
                aria-label="Next step"
                title="Next step"
              />
              <input
                type="range"
                min={0}
                max={safeMaxStep}
                value={safeCursor}
                aria-label="Step"
                onChange={(e) => {
                  const step = Number(e.target.value)
                  setPlaying(false)
                  setAgentTrailCursor(step >= safeMaxStep ? null : step)
                  if (step < safeMaxStep) focusStepFile(step)
                }}
                className="mx-1 h-1.5 min-w-0 flex-1 cursor-pointer accent-(--cream)"
              />
              {agentTrailCursor === null ? (
                <span className="shrink-0 text-[12px] tabular-nums text-text-tertiary">{safeMaxStep}</span>
              ) : (
                <button
                  type="button"
                  onClick={handleGoLive}
                  title="Back to the latest step"
                  className="shrink-0 cursor-pointer rounded-full text-[12px] tabular-nums text-text-secondary hover:text-text-primary"
                >
                  {safeCursor} of {safeMaxStep}
                </button>
              )}
            </div>
          )}
        </>
      )}
    </div>
  )
}
