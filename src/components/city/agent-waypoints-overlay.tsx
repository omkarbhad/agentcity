"use client"

import { useEffect, useState } from "react"
import { useResolvedTheme } from "@/lib/settings"

export interface ProjectedAgentWaypoint {
  key: string
  path: string
  stepIndex: number
  touchCount: number
  agentName: string
  color: string
  isEdit: boolean
  alpha: number
  sx: number
  sy: number
}

export interface AgentWaypointFrame {
  waypoints: ProjectedAgentWaypoint[]
}

export interface AgentWaypointChannel {
  emit: (frame: AgentWaypointFrame) => void
  subscribe: (listener: (frame: AgentWaypointFrame) => void) => () => void
  getLatest: () => AgentWaypointFrame
}

/**
 * Dedicated screen-space projection channel for agent trail waypoint badges
 * (`#1`, `#2`, …) so `BuildingLabelsProjector` never overwrites them.
 */
export function createAgentWaypointChannel(): AgentWaypointChannel {
  let latest: AgentWaypointFrame = { waypoints: [] }
  const listeners = new Set<(frame: AgentWaypointFrame) => void>()
  return {
    emit(frame) {
      latest = frame
      for (const listener of listeners) {
        listener(frame)
      }
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    getLatest() {
      return latest
    },
  }
}

/**
 * Pure React 2D overlay sitting above the WebGL canvas alongside `CityLabelsOverlay`.
 * Renders projected chronological agent trail step badges (`#1`, `#2`, …) just
 * below each roof, so an agent standing there stays in view.
 */
export function AgentWaypointsOverlay({ channel }: { channel: AgentWaypointChannel }) {
  const [frame, setFrame] = useState<AgentWaypointFrame>(() => channel.getLatest())
  const isLight = useResolvedTheme() === "light"

  useEffect(() => {
    setFrame(channel.getLatest())
    return channel.subscribe(setFrame)
  }, [channel])

  if (frame.waypoints.length === 0) return null

  return (
    <div className="pointer-events-none absolute inset-0 z-10 overflow-hidden select-none">
      {frame.waypoints.map((wp) => (
        <div
          key={wp.key}
          className="absolute left-0 top-0 flex w-max items-center gap-1 whitespace-nowrap rounded-full border px-1.5 py-0.5 text-[10.5px] font-semibold leading-none tabular-nums"
          style={{
            transform: `translate3d(${wp.sx.toFixed(1)}px, ${wp.sy.toFixed(1)}px, 0) translate(-50%, 8px)`,
            opacity: Math.max(0.45, Math.min(1, wp.alpha)),
            backgroundColor: wp.isEdit
              ? wp.color
              : isLight
                ? "rgba(255, 255, 255, 0.92)"
                : "rgba(14, 18, 28, 0.88)",
            borderColor: wp.isEdit
              ? "rgba(0, 0, 0, 0.22)"
              : wp.color,
            color: wp.isEdit
              ? "#14130f"
              : isLight
                ? "#0f172a"
                : "#f4f1ea",
          }}
          title={`${wp.agentName} #${wp.stepIndex}: ${wp.path}`}
        >
          <span>#{wp.stepIndex}</span>
          {wp.touchCount > 1 && (
            <span className="opacity-75">×{wp.touchCount}</span>
          )}
        </div>
      ))}
    </div>
  )
}
