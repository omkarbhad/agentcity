import { useId, type CSSProperties } from "react"
import { MASCOT_COLORS } from "@/lib/visualization/mascot-characters"
import { cx } from "@/utils/cx"

const SIDE = 5
/** Half the width of a block, and of a block with its half of the street. */
const HALF = 12
const PITCH = 16.5
const EDGE = SIDE * PITCH + 2
const QUAY = 6

/** The three sides of a block that can be seen: its roof, the wall in the light and the one in the shade. */
function sides(id: string) {
  const { shades } = MASCOT_COLORS.find((color) => color.id === id)!
  const shade = shades[4].replace(/\w\w/g, (channel) => Math.round(parseInt(channel, 16) * 0.82).toString(16).padStart(2, "0"))
  return { roof: shades[2], light: shades[3], shade }
}
/** Four districts around the middle, in the colours of the mascots. */
const DISTRICTS = [sides("violet"), sides("red"), sides("blue"), sides("yellow")]

const middle = (SIDE - 1) / 2
const BLOCKS = Array.from({ length: SIDE * SIDE }, (_, k) => {
  const i = k % SIDE
  const j = Math.floor(k / SIDE)
  const out = Math.hypot(i - middle, j - middle)
  const scatter = ((k * 7 + 3) % 11) / 11
  return {
    x: (i - j) * PITCH,
    y: ((i + j) * PITCH) / 2,
    height: Math.round(7 + 42 * Math.max(0, 1 - out / 2.8) ** 1.5 + 15 * scatter),
    ...DISTRICTS[(i < middle || (i === middle && j < middle) ? 0 : 1) + (j < middle || (j === middle && i >= middle) ? 0 : 2)],
    out: out + scatter * 0.6,
  }
})
/** The middle is built first. */
const RANK = new Map(BLOCKS.map((block) => [block, BLOCKS.filter(({ out }) => out < block.out).length]))

const point = (x: number, y: number) => `${x},${y}`
const diamond = (half: number, y = 0) => [point(0, y - half / 2), point(half, y), point(0, y + half / 2), point(-half, y)].join(" ")

/**
 * A small island whose city is being built. With `progress` (0 to 100) that much of it stands and,
 * once it has begun, the next block is under way. Without it the city rises and sinks in a wave.
 */
export function RisingCity({ progress, className }: { progress?: number; className?: string }) {
  const built = progress === undefined ? 0 : Math.round((Math.min(100, Math.max(0, progress)) / 100) * BLOCKS.length)
  const ground = middle * PITCH
  const windows = useId()
  return (
    <svg aria-hidden="true" viewBox={`${-EDGE - 6} -56 ${2 * EDGE + 12} ${EDGE / 2 + ground + QUAY + 62}`} className={cx("cc-rising", className)}>
      <pattern id={windows} width={4} height={5} patternUnits="userSpaceOnUse">
        <rect className="cc-window" x={1.1} y={1.3} width={1.8} height={2.4} />
      </pattern>
      <polygon className="cc-quay" points={[point(-EDGE, ground), point(0, ground + EDGE / 2), point(EDGE, ground), point(EDGE, ground + QUAY), point(0, ground + EDGE / 2 + QUAY), point(-EDGE, ground + QUAY)].join(" ")} />
      <polygon className="cc-deck" points={diamond(EDGE, ground)} />
      {BLOCKS.map((block) => {
        const rank = RANK.get(block)!
        return (
          <g
            key={rank}
            transform={`translate(${block.x} ${block.y})`}
            data-wave={progress === undefined || undefined}
            data-up={(progress !== undefined && rank < built) || undefined}
            data-next={(!!progress && rank === built) || undefined}
            style={{ "--h": `${block.height}px`, "--wait": `${Math.round(block.out * 210)}ms` } as CSSProperties}
          >
            <polygon className="cc-plot" points={diamond(HALF)} />
            {/* Each wall is drawn upright and leaned along its street, so growing it keeps its foot in place */}
            <g transform="translate(0 6) skewY(26.565)">
              <rect className="cc-wall" x={-HALF} y={-block.height} width={HALF} height={block.height} fill={block.light} />
              <rect className="cc-wall" x={-HALF} y={-block.height} width={HALF} height={block.height} fill={`url(#${windows})`} />
            </g>
            <g transform="translate(0 6) skewY(-26.565)">
              <rect className="cc-wall" x={0} y={-block.height} width={HALF} height={block.height} fill={block.shade} />
              <rect className="cc-wall" x={0} y={-block.height} width={HALF} height={block.height} fill={`url(#${windows})`} />
            </g>
            <polygon className="cc-roof" points={diamond(HALF, -block.height)} fill={block.roof} />
          </g>
        )
      })}
    </svg>
  )
}
