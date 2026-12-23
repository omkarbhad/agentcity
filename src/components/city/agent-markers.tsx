"use client"

import { useEffect, useId, useMemo, useRef, useState } from "react"
import type { AgentProfile, AgentSession } from "@/lib/tauri"
import { crewAction, crewText, nameRise, sidestep, type CrewMember, type FlightTrail, type NamePlace } from "@/lib/visualization/agent-motion"
import { trailPath } from "@/lib/visualization/flight-trail"
import { flightArc, followPose, mascotPose, mascotSparks, walkerPose } from "@/lib/visualization/mascot-pose"
import { mascotFor } from "@/lib/visualization/mascots"
import { MovingMascot, poseMascot, SPRITE_PIXEL } from "./mascot-sprite"
import { useCityStore } from "./use-city-store"
import { resolveAgentMeta } from "./use-agent-activity"
import { useAgentCrew } from "./use-agent-crew"

interface Point {
  x: number
  y: number
}

interface MarkerProps {
  member: CrewMember
  live: boolean
  color: string
  icon?: string
  name: string
  showLabel: boolean
  locate: (path: string) => Point | null
  /** Where each agent stands, by slot. A later slot makes room for the earlier ones. */
  taken: Map<number, Point>
  /** Where the name of each agent is, by slot. */
  names: Map<number, NamePlace>
}

const SKY_HEIGHT = 60
/** The room one face needs, in pixels. */
const ELBOW_ROOM = { x: 34, y: 28 }
/** How wide the light of a trail is, how strong and whether it is white, from its glow to its core. */
const TRAIL_LIGHT = [
  { width: 18, opacity: 0.28, white: false },
  { width: 9, opacity: 0.65, white: false },
  { width: 2.4, opacity: 0.75, white: true },
]

/** Draws the part of a flight that still glows. `at` gives a place on it in pixels. */
function drawTrail(svg: SVGSVGElement, span: FlightTrail, at: (part: number) => Point) {
  svg.style.display = span.tail < 1 ? "" : "none"
  if (span.tail >= 1) return
  svg.style.opacity = String(1 - span.tail ** 2)
  const [tail, head] = [at(span.tail), at(span.head)]
  for (const gradient of svg.querySelectorAll("linearGradient")) {
    for (const [name, value] of Object.entries({ x1: tail.x, y1: tail.y, x2: head.x, y2: head.y })) gradient.setAttribute(name, String(value))
  }
  svg.querySelectorAll("path").forEach((path, i) => path.setAttribute("d", trailPath(at, span, TRAIL_LIGHT[i].width)))
}

function AgentMarker(props: MarkerProps) {
  const { member, live, color, icon, name, showLabel, taken, names } = props
  const { walker, slot } = member
  const agentId = member.session.agent
  const root = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const badge = useRef<HTMLSpanElement>(null)
  const figure = useRef<SVGSVGElement>(null)
  const shadow = useRef<HTMLDivElement>(null)
  const trail = useRef<SVGSVGElement>(null)
  const trailId = useId()
  const latest = useRef(props)
  latest.current = props
  const mascot = useMemo(() => mascotFor(agentId, { color, icon }), [agentId, color, icon])
  const [text, setText] = useState(() => crewText(member, live))

  useEffect(() => {
    const start = performance.now() - slot * 1300
    const pose = mascotPose("idle", 0)
    let last = performance.now()
    let lift = 0
    let aside = 0
    let rise = 0
    const middle = mascot.height * SPRITE_PIXEL * 0.45
    let frame = requestAnimationFrame(function draw(now) {
      frame = requestAnimationFrame(draw)
      const { member, live, locate, color } = latest.current
      const dt = Math.min(0.1, Math.max(0, now - last) / 1000)
      walker.step(dt, (from, to) => {
        const a = locate(from)
        const b = locate(to)
        const pixels = a && b ? Math.hypot(b.x - a.x, b.y - a.y) : 0
        lift = Math.min(76, 18 + pixels * 0.16)
        return Math.min(1.6, 0.7 + pixels / 900)
      })
      last = now
      const action = crewAction(member, live)
      setText(crewText(member, live))
      if (!root.current || !body.current || !figure.current || !shadow.current || !trail.current) return

      const { presence, progress } = walker
      const to = locate(walker.stop.path)
      root.current.style.opacity = to ? String(presence) : "0"
      if (!to) {
        trail.current.style.display = "none"
        return
      }
      const from = locate(walker.from) ?? to
      const step = sidestep(to, [...taken].filter(([other]) => other < slot).map(([, at]) => at), ELBOW_ROOM)
      aside += (step - aside) * (1 - Math.exp(-9 * dt))
      taken.set(slot, { x: to.x + step, y: to.y })
      const place = (part: number) => ({ x: from.x + (to.x - from.x) * part + aside, y: from.y + (to.y - from.y) * part })
      const { x, y } = place(progress)
      const arc = flightArc(walker)
      drawTrail(trail.current, walker.trail, (part) => {
        const at = place(part)
        return { x: at.x, y: at.y - Math.sin(part * Math.PI) * lift - middle }
      })
      const heading = Math.max(-1, Math.min(1, (to.x - from.x) / 120))
      const t = walker.instant ? 0 : (now - start) / 1000
      root.current.style.transform = `translate3d(${x}px, ${y}px, 0)`
      const up = arc * lift + (1 - presence) * SKY_HEIGHT
      body.current.style.transform = `translateY(${-up}px)`
      if (badge.current) {
        const own = { x, y: up - y, width: badge.current.offsetWidth }
        const clear = nameRise(own, [...names].filter(([other]) => other < slot).map(([, name]) => name))
        names.set(slot, { ...own, y: own.y + clear })
        rise += (clear - rise) * (1 - Math.exp(-9 * dt))
        badge.current.style.transform = `translate(-50%, ${-rise}px)`
      }
      shadow.current.style.transform = `scale(${(1 - arc * 0.5) * presence})`
      followPose(pose, walkerPose(walker, action, t, heading), dt)
      poseMascot(figure.current, mascot, pose, mascotSparks(walker, action, t, mascot, color))
    })
    return () => {
      cancelAnimationFrame(frame)
      taken.delete(slot)
      names.delete(slot)
    }
  }, [walker, slot, mascot, taken, names])

  return (
    <>
      <svg ref={trail} className="absolute inset-0 size-full overflow-visible" style={{ display: "none" }}>
        {[color, "#ffffff"].map((light, i) => (
          <linearGradient key={i} id={`${trailId}${i}`} gradientUnits="userSpaceOnUse">
            <stop stopColor={light} stopOpacity={0} />
            <stop offset={1} stopColor={light} />
          </linearGradient>
        ))}
        {TRAIL_LIGHT.map(({ width, opacity, white }) => (
          <path key={width} fill={`url(#${trailId}${white ? 1 : 0})`} opacity={opacity} />
        ))}
      </svg>
      <div ref={root} className="cc-agent absolute left-0 top-0" style={{ opacity: 0 }}>
        <div ref={shadow} className="cc-agent-shadow" />
        <div ref={body} className="absolute left-0 top-0 size-0">
          <MovingMascot ref={figure} mascot={mascot} />
          {showLabel && (
            <span
              ref={badge}
              className="cc-agent-label absolute left-0 max-w-64 truncate"
              style={{ bottom: mascot.height * SPRITE_PIXEL + 8 }}
            >
              {name}
              <span className="ml-1 font-normal opacity-75">{text}</span>
            </span>
          )}
        </div>
      </div>
    </>
  )
}

/**
 * The working agents on a flat view (the 2D map and the network): the mascot of
 * each agent hops from file to file. `locate` turns a file into a place inside
 * the parent, in pixels, so the markers keep their size at every zoom.
 */
export function AgentMarkers({
  sessions,
  profiles,
  places,
  locate,
}: {
  sessions: AgentSession[]
  profiles: AgentProfile[]
  places: { has(path: string): boolean }
  locate: (path: string) => Point | null
}) {
  const { crew, live } = useAgentCrew(sessions, places)
  const showLabels = useCityStore((s) => s.showBuildingLabels)
  const [taken] = useState(() => new Map<number, Point>())
  const [names] = useState(() => new Map<number, NamePlace>())
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 z-10 overflow-hidden">
      {crew.map((member) => (
        <AgentMarker
          key={member.key}
          member={member}
          live={live}
          {...resolveAgentMeta(member.session.agent, profiles)}
          showLabel={showLabels}
          locate={locate}
          taken={taken}
          names={names}
        />
      ))}
    </div>
  )
}
