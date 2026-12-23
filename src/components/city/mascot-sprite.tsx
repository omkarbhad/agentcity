import { useEffect, useId, useMemo, useRef, type Ref } from "react"
import type { WorkerAction } from "@/lib/visualization/agent-status"
import { followPose, mascotPose, SPARK_COUNT, type MascotPose, type Spark } from "@/lib/visualization/mascot-pose"
import { lightOn, MASCOT_BOX, mascotFor, outlinePath, type Mascot, type MascotEyes, type MascotLayer, type MascotLook } from "@/lib/visualization/mascots"

/** One soft shape. Its colours spread from where the light falls, or run across. */
function Shape({ layer: { outline, colors, across, lift }, id }: { layer: MascotLayer; id: string }) {
  const stops = colors.map((color, i) => <stop key={i} offset={i / (colors.length - 1)} stopColor={color} />)
  const xs = outline.map(([x]) => x)
  const light = lightOn(outline)
  return (
    <>
      {across ? (
        <linearGradient id={id} gradientUnits="userSpaceOnUse" x1={Math.min(...xs)} x2={Math.max(...xs)}>
          {stops}
        </linearGradient>
      ) : (
        <radialGradient id={id} gradientUnits="userSpaceOnUse" cx={light.x} cy={-light.y} r={light.reach}>
          {stops}
        </radialGradient>
      )}
      {/* The thin dark edge keeps a white face apart from a white page. */}
      <path fill={`url(#${id})`} stroke={colors.at(-1)} strokeOpacity={lift === undefined ? 0.5 : 0} strokeWidth={0.5} paintOrder="stroke" d={outlinePath(outline)} />
    </>
  )
}

const round = { fill: "none", strokeLinecap: "round" } as const

/** Both states of the eyes; `poseMascot` shows the one that fits. */
function Eyes({ eyes }: { eyes: MascotEyes }) {
  const { x, y, width, height, color, strokes, smile } = eyes
  const lit = parseInt(color.slice(3, 5), 16) > 127
  return (
    <>
      <g data-move="open">
        {strokes ? (
          <path stroke={color} strokeWidth={1.24} {...round} d={strokes.map(([x1, y1, x2, y2]) => `M${x1} ${-y1}L${x2} ${-y2}`).join("")} />
        ) : (
          [-x, x].map((cx) => (
            <g key={cx}>
              <rect fill={color} x={cx - width / 2} y={-y - height / 2} width={width} height={height} rx={width / 2} />
              {!lit && <circle fill="#fff" cx={cx + width * 0.13} cy={-y - height * 0.23} r={width * 0.18} />}
            </g>
          ))
        )}
      </g>
      {!strokes && (
        <path
          data-move="happy"
          display="none"
          stroke={color}
          strokeWidth={0.64}
          {...round}
          d={[-x, x].map((cx) => `M${cx - width * 0.55} ${-y + 0.3}Q${cx} ${-y - width * 0.8} ${cx + width * 0.55} ${-y + 0.3}`).join("")}
        />
      )}
      {smile !== undefined && <path data-move="smile" stroke={color} strokeWidth={0.4} {...round} d={`M-0.7 ${-smile - 0.3}Q0 ${-smile + 0.5} 0.7 ${-smile - 0.3}`} />}
    </>
  )
}

/** A face, with the first solid shapes apart from what lies on them, which moves a little when it turns. */
function Face({ mascot, id }: { mascot: Mascot; id: string }) {
  const shapes = mascot.layers.map((layer, i) => ({ layer, node: <Shape key={i} layer={layer} id={`${id}${i}`} /> }))
  return (
    <>
      {shapes.filter(({ layer }) => layer.lift === undefined).map(({ node }) => node)}
      <g data-move="front">{shapes.filter(({ layer }) => layer.lift !== undefined).map(({ node }) => node)}</g>
      <g data-move="eyes">
        <Eyes eyes={mascot.eyes} />
      </g>
    </>
  )
}

/** An agent's icon: its face, standing still. Every face fits the same box, `size` pixels high. */
export function MascotSprite({
  agentId,
  color,
  icon,
  size,
  className,
}: {
  agentId: string
  size: number
  className?: string
} & MascotLook) {
  const id = useId()
  const mascot = useMemo(() => mascotFor(agentId, { color, icon }), [agentId, color, icon])
  const { width, height } = MASCOT_BOX
  return (
    <svg
      aria-hidden
      viewBox={`${-width / 2} ${-(mascot.height + height) / 2} ${width} ${height}`}
      width={(size * width) / height}
      height={size}
      className={`shrink-0 ${className ?? ""}`}
    >
      <Face mascot={mascot} id={id} />
    </svg>
  )
}

/** Pixels per face unit on the flat views. */
export const SPRITE_PIXEL = 1.7

/** A face that `poseMascot` moves. It stands on the origin of the parent; `onMap` adds a soft edge that keeps it apart from the map. */
export function MovingMascot({ ref, mascot, onMap = false }: { ref: Ref<SVGSVGElement>; mascot: Mascot; onMap?: boolean }) {
  const id = useId()
  return (
    <svg ref={ref} width={1} height={1} overflow="visible" className="absolute left-0 top-0">
      <g transform={`scale(${SPRITE_PIXEL})`}>
        <g data-move="sparks">
          {Array.from({ length: SPARK_COUNT }, (_, i) => (
            <circle key={i} />
          ))}
        </g>
        <g data-move="figure">
          {onMap && (
            <path
              className="cc-mascot-edge"
              d={mascot.layers.filter(({ lift }) => lift === undefined).map(({ outline }) => outlinePath(outline)).join("")}
            />
          )}
          <Face mascot={mascot} id={id} />
        </g>
      </g>
    </svg>
  )
}

const degrees = (radians: number) => (radians * 180) / Math.PI

/** Puts a `MovingMascot` in a pose. SVG has `y` down, a pose has it up. */
export function poseMascot(svg: SVGSVGElement, { eyes }: Mascot, pose: MascotPose, sparks: readonly Spark[]) {
  const attributes: Record<string, [string, string]> = {
    figure: ["transform", `translate(0 ${-pose.hop}) rotate(${degrees(pose.tilt)}) scale(${1 + pose.squash * 0.7} ${1 - pose.squash})`],
    front: ["transform", `translate(${pose.turn * 1.2} ${-pose.nod * 1.2})`],
    eyes: ["transform", `translate(${pose.lookX + pose.turn * 2} ${-pose.lookY - pose.nod * 2})`],
    open: ["transform", `translate(0 ${-eyes.y}) scale(1 ${Math.max(0.12, pose.open)}) translate(0 ${eyes.y})`],
    happy: ["display", pose.happy > 0.5 ? "" : "none"],
    smile: ["opacity", pose.smile > 0.2 ? "1" : "0"],
  }
  for (const element of svg.querySelectorAll<SVGElement>("[data-move]")) {
    const change = attributes[element.dataset.move ?? ""]
    if (change) element.setAttribute(...change)
    if (element.dataset.move === "open" && !eyes.strokes) element.setAttribute("display", pose.happy > 0.5 ? "none" : "")
  }
  svg.querySelectorAll("[data-move=sparks] circle").forEach((dot, i) => {
    const { x, y, size, color } = sparks[i] ?? { x: 0, y: 0, size: 0, color: "none" }
    dot.setAttribute("cx", String(x))
    dot.setAttribute("cy", String(-y))
    dot.setAttribute("r", String(size / 2))
    dot.setAttribute("fill", color)
  })
}

/** A moving face, `size` pixels high. At rest it looks around and blinks; `action` shows what it does. */
export function LiveMascot({
  agentId,
  color,
  icon,
  size,
  action = "idle",
  className,
}: { agentId: string; size: number; action?: WorkerAction; className?: string } & MascotLook) {
  const ref = useRef<SVGSVGElement>(null)
  const mascot = useMemo(() => mascotFor(agentId, { color, icon }), [agentId, color, icon])
  const latest = useRef(action)
  latest.current = action

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return
    const pose = mascotPose("idle", 0)
    let last = performance.now()
    let frame = requestAnimationFrame(function move(now) {
      followPose(pose, mascotPose(latest.current, now / 1000), Math.min(0.1, Math.max(0, now - last) / 1000))
      last = now
      if (ref.current) poseMascot(ref.current, mascot, pose, [])
      frame = requestAnimationFrame(move)
    })
    return () => cancelAnimationFrame(frame)
  }, [mascot])

  const scale = size / (MASCOT_BOX.height * SPRITE_PIXEL)
  return (
    <span aria-hidden className={`relative block shrink-0 ${className ?? ""}`} style={{ width: (size * MASCOT_BOX.width) / MASCOT_BOX.height, height: size }}>
      <span className="absolute bottom-0 left-1/2" style={{ transform: `scale(${scale})` }}>
        <MovingMascot ref={ref} mascot={mascot} />
      </span>
    </span>
  )
}
