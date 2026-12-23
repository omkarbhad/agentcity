"use client"

import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import type { AgentSession } from "@/lib/tauri"
import { agentRoutes, updateCrew, type CrewMember } from "@/lib/visualization/agent-motion"
import { useCityStore } from "./use-city-store"

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)"

export function useReducedMotion(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const query = window.matchMedia(REDUCED_MOTION)
      query.addEventListener("change", onChange)
      return () => query.removeEventListener("change", onChange)
    },
    () => window.matchMedia(REDUCED_MOTION).matches,
    () => false,
  )
}

/** The files a map shows, as a map or a set. */
export type Places = Pick<ReadonlyMap<string, unknown>, "has" | "keys">

/**
 * The agents to draw on a map and the walkers that move them. `places` holds the
 * files that map shows. The view steps each walker once per frame.
 */
export function useAgentCrew(
  sessions: AgentSession[],
  places: Places,
): { crew: CrewMember[]; live: boolean } {
  const cursor = useCityStore((s) => s.agentTrailCursor)
  const trailIncludesReads = useCityStore((s) => s.agentTrailIncludeReads)
  const selectedSessionId = useCityStore((s) => s.selectedAgentSessionId)
  const hiddenAgentIds = useCityStore((s) => s.hiddenAgentIds)
  const instant = useReducedMotion()
  const live = cursor === null
  // The filter hides trails; an agent at work is still where it is.
  const includeReads = live || trailIncludesReads

  const latest = useRef<CrewMember[]>([])
  const [crew, setCrew] = useState<CrewMember[]>([])
  useEffect(() => {
    const routes = agentRoutes(sessions, {
      cursor,
      includeReads,
      selectedSessionId,
      hiddenAgentIds,
      isKnown: (path) => places.has(path),
      home: places.has("README.md") ? "README.md" : [...places.keys()][0],
    })
    latest.current = updateCrew(latest.current, routes, instant)
    setCrew(latest.current)
  }, [sessions, places, cursor, includeReads, selectedSessionId, hiddenAgentIds, instant])

  return { crew, live }
}
