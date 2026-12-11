"use client"

import { useEffect, useMemo } from "react"
import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query"
import { listen, type UnlistenFn } from "@tauri-apps/api/event"
import {
  configureIngestServer,
  deleteAgentProfile,
  discoverAgents,
  getAgentActivity,
  getAgentSessionsHistory,
  getIngestServerStatus,
  isTauri,
  listAgentProfiles,
  upsertAgentProfile,
  type AgentActivity,
  type AgentProfile,
  type AgentSession,
  type DiscoveredAgent,
  type IngestServerStatus,
} from "@/lib/tauri"
import { useCityStore } from "./use-city-store"

export interface AgentMeta {
  name: string
  color: string
}

/** Built-in agent display names and colors, used as fallback when backend profiles are absent. */
export const AGENTS: Record<string, AgentMeta> = {
  claude: { name: "Claude Code", color: "#e0875f" },
  codex: { name: "Codex", color: "#4fc3a1" },
  cursor: { name: "Cursor", color: "#38bdf8" },
  opencode: { name: "OpenCode", color: "#6ea8fe" },
  antigravity: { name: "Antigravity", color: "#a78bfa" },
  "gemini-cli": { name: "Gemini CLI", color: "#f59e0b" },
  cline: { name: "Cline", color: "#ec4899" },
  "roo-code": { name: "Roo Code", color: "#f43f5e" },
  windsurf: { name: "Windsurf", color: "#14b8a6" },
  copilot: { name: "GitHub Copilot", color: "#22c55e" },
  aider: { name: "Aider", color: "#84cc16" },
  goose: { name: "Goose", color: "#f97316" },
  amp: { name: "Amp", color: "#8b5cf6" },
  zed: { name: "Zed Agent", color: "#06b6d4" },
}

function hashString(input: string): number {
  let hash = 2166136261
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

function hslToHex(h: number, s: number, l: number): string {
  const sNorm = s / 100
  const lNorm = l / 100
  const c = (1 - Math.abs(2 * lNorm - 1)) * sNorm
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = lNorm - c / 2
  let r = 0
  let g = 0
  let b = 0
  if (h < 60) [r, g, b] = [c, x, 0]
  else if (h < 120) [r, g, b] = [x, c, 0]
  else if (h < 180) [r, g, b] = [0, c, x]
  else if (h < 240) [r, g, b] = [0, x, c]
  else if (h < 300) [r, g, b] = [x, 0, c]
  else [r, g, b] = [c, 0, x]

  const toHex = (v: number) =>
    Math.round((v + m) * 255)
      .toString(16)
      .padStart(2, "0")
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`
}

function formatAgentId(agentId: string): string {
  return agentId
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ") || agentId
}

/**
 * Resolve an agent's display name and hex color from backend profiles, built-in
 * fallbacks, or a deterministic HSL color derived from the agent ID.
 */
export function resolveAgentMeta(agentId: string, profiles?: AgentProfile[]): AgentMeta {
  const profile = profiles?.find((p) => p.id === agentId)
  if (profile) {
    return { name: profile.name, color: profile.color }
  }
  const builtin = AGENTS[agentId]
  if (builtin) {
    return builtin
  }
  const hue = hashString(agentId) % 360
  return {
    name: formatAgentId(agentId),
    color: hslToHex(hue, 66, 62),
  }
}

/** Fallback heartbeat poll interval while Tauri push events drive live updates. */
const HEARTBEAT_POLL_MS = 10_000
/** Debounce window coalescing bursts of live watcher/ingest push events. */
const EVENT_DEBOUNCE_MS = 250

interface LiveSubEntry {
  count: number
  cleanup: () => void
}

const liveSubscriptions = new WeakMap<QueryClient, Map<string, LiveSubEntry>>()

function retainLiveAgentSubscription(queryClient: QueryClient, repoUrl: string): () => void {
  let byRepo = liveSubscriptions.get(queryClient)
  if (!byRepo) {
    byRepo = new Map()
    liveSubscriptions.set(queryClient, byRepo)
  }

  const existing = byRepo.get(repoUrl)
  if (existing) {
    existing.count += 1
  } else {
    let active = true
    let debounceTimer: number | null = null
    const unlisteners: UnlistenFn[] = []

    const scheduleInvalidate = () => {
      if (!active || debounceTimer !== null) return
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null
        if (!active) return
        void queryClient.invalidateQueries({ queryKey: ["agent-activity", repoUrl] })
      }, EVENT_DEBOUNCE_MS)
    }

    const subscribe = (eventName: string) => {
      void listen(eventName, scheduleInvalidate)
        .then((unlisten) => {
          if (!active) {
            unlisten()
          } else {
            unlisteners.push(unlisten)
          }
        })
        .catch(() => {
          // Ignore when running outside Tauri or if event bridge is unavailable.
        })
    }

    subscribe("agents:event")
    subscribe("agents:activity")

    const cleanup = () => {
      active = false
      if (debounceTimer !== null) {
        window.clearTimeout(debounceTimer)
        debounceTimer = null
      }
      for (const unlisten of unlisteners) {
        try {
          unlisten()
        } catch {
          // Ignore already-unregistered listeners.
        }
      }
      unlisteners.length = 0
    }

    byRepo.set(repoUrl, { count: 1, cleanup })
  }

  return () => {
    const map = liveSubscriptions.get(queryClient)
    const entry = map?.get(repoUrl)
    if (!entry) return
    entry.count -= 1
    if (entry.count <= 0) {
      entry.cleanup()
      map?.delete(repoUrl)
    }
  }
}

/**
 * Agent activity for the open project. Subscribes to live Tauri push events
 * (`agents:event` and `agents:activity`, debounced ~250ms) when in desktop mode,
 * with a 10s fallback heartbeat poll.
 */
export function useAgentActivity() {
  const repoUrl = useCityStore((s) => s.repoUrl)
  const agentMode = useCityStore((s) => s.agentMode)
  const queryClient = useQueryClient()

  useEffect(() => {
    if (!agentMode || !repoUrl || !isTauri()) return
    return retainLiveAgentSubscription(queryClient, repoUrl)
  }, [agentMode, repoUrl, queryClient])

  const { data, error, isLoading } = useQuery<AgentActivity, Error>({
    queryKey: ["agent-activity", repoUrl],
    queryFn: () => getAgentActivity(repoUrl),
    enabled: agentMode && !!repoUrl,
    refetchInterval: HEARTBEAT_POLL_MS,
    staleTime: 0,
    retry: false,
  })

  return useMemo(() => {
    const sessions = agentMode ? data?.sessions ?? [] : []
    const uncommitted = new Set(agentMode ? data?.uncommitted ?? [] : [])
    const profiles = data?.profiles ?? []
    return {
      sessions,
      uncommitted,
      profiles,
      error: agentMode ? error : null,
      isLoading: agentMode && isLoading,
    }
  }, [agentMode, data, error, isLoading])
}

/**
 * Persisted historical agent sessions for replay beyond the live activity window.
 */
export function useAgentHistory(enabled: boolean, limit = 50) {
  const repoUrl = useCityStore((s) => s.repoUrl)
  const { data, error, isLoading } = useQuery<AgentSession[], Error>({
    queryKey: ["agent-history", repoUrl, limit],
    queryFn: () => getAgentSessionsHistory(repoUrl, limit),
    enabled: enabled && !!repoUrl,
    staleTime: 30_000,
    retry: false,
  })

  return useMemo(
    () => ({
      sessions: enabled ? data ?? [] : [],
      error: enabled ? error : null,
      isLoading: enabled && isLoading,
    }),
    [enabled, data, error, isLoading]
  )
}

/**
 * Probe installed coding agents on this PC without parsing full transcripts.
 */
export function useDiscoveredAgents(repoUrl?: string) {
  const desktop = isTauri()
  const query = useQuery<DiscoveredAgent[], Error>({
    queryKey: ["agents-discover", repoUrl ?? ""],
    queryFn: () => discoverAgents(repoUrl),
    enabled: desktop,
    staleTime: 30_000,
    retry: false,
  })

  return useMemo(
    () => ({
      agents: query.data ?? [],
      isLoading: query.isLoading,
      isFetching: query.isFetching,
      error: query.error,
      refetch: query.refetch,
    }),
    [query.data, query.isLoading, query.isFetching, query.error, query.refetch]
  )
}

/**
 * Merged built-in and user-defined custom agent profiles with upsert/delete mutations.
 */
export function useAgentProfiles() {
  const desktop = isTauri()
  const queryClient = useQueryClient()

  const query = useQuery<AgentProfile[], Error>({
    queryKey: ["agent-profiles"],
    queryFn: () => listAgentProfiles(),
    enabled: desktop,
    staleTime: 30_000,
    retry: false,
  })

  const invalidateAll = () => {
    void queryClient.invalidateQueries({ queryKey: ["agent-profiles"] })
    void queryClient.invalidateQueries({ queryKey: ["agents-discover"] })
    void queryClient.invalidateQueries({ queryKey: ["agent-activity"] })
  }

  const upsertMutation = useMutation<AgentProfile, Error, AgentProfile>({
    mutationFn: (profile) => upsertAgentProfile(profile),
    onSuccess: invalidateAll,
  })

  const deleteMutation = useMutation<void, Error, string>({
    mutationFn: (id) => deleteAgentProfile(id),
    onSuccess: invalidateAll,
  })

  return useMemo(
    () => ({
      profiles: query.data ?? [],
      isLoading: query.isLoading,
      isFetching: query.isFetching,
      error: query.error,
      refetch: query.refetch,
      upsertProfile: upsertMutation.mutateAsync,
      isSaving: upsertMutation.isPending,
      deleteProfile: deleteMutation.mutateAsync,
      isDeleting: deleteMutation.isPending,
    }),
    [
      query.data,
      query.isLoading,
      query.isFetching,
      query.error,
      query.refetch,
      upsertMutation.mutateAsync,
      upsertMutation.isPending,
      deleteMutation.mutateAsync,
      deleteMutation.isPending,
    ]
  )
}

/**
 * Local loopback HTTP & OTLP ingest server status and configuration toggle.
 */
export function useIngestServer() {
  const desktop = isTauri()
  const queryClient = useQueryClient()

  const query = useQuery<IngestServerStatus, Error>({
    queryKey: ["agents-ingest-server"],
    queryFn: () => getIngestServerStatus(),
    enabled: desktop,
    staleTime: 15_000,
    retry: false,
  })

  const configureMutation = useMutation<
    IngestServerStatus,
    Error,
    { enabled: boolean; port?: number }
  >({
    mutationFn: ({ enabled, port }) => configureIngestServer(enabled, port),
    onSuccess: (nextStatus) => {
      queryClient.setQueryData(["agents-ingest-server"], nextStatus)
    },
  })

  return useMemo(
    () => ({
      status: query.data ?? null,
      isLoading: query.isLoading,
      isFetching: query.isFetching,
      error: query.error ?? configureMutation.error,
      refetch: query.refetch,
      configure: (enabled: boolean, port?: number) =>
        configureMutation.mutateAsync({ enabled, port }),
      isUpdating: configureMutation.isPending,
    }),
    [
      query.data,
      query.isLoading,
      query.isFetching,
      query.error,
      configureMutation.error,
      query.refetch,
      configureMutation.mutateAsync,
      configureMutation.isPending,
    ]
  )
}

/** "now", "5m ago", "3h ago" from a number of seconds. */
export function idleLabel(seconds: number): string {
  if (seconds < 90) return "now"
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  return `${Math.round(minutes / 60)}h ago`
}
