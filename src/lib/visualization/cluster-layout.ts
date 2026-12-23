/** A group's place in the layout: a circle, with its members inside. */
export interface ClusterCircle {
  x: number
  y: number
  r: number
}

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5))

/**
 * Places the dots of one cluster on a sunflower spiral, the first in the middle. Every dot gets
 * room for its own size, so small ones stand close together. `r` is the circle that holds them all.
 */
export function spiralDisc(dotRadii: number[], gap: number): { r: number; offsets: { x: number; y: number }[] } {
  let area = 0
  const offsets = dotRadii.map((dot, i) => {
    // A spiral leaves some dots closer than their share of the area; the factor keeps those apart too
    const room = ((dot * 2 + gap) * 1.2) ** 2
    const r = i === 0 ? 0 : Math.sqrt((area + room / 2) / Math.PI)
    area += room
    return { x: Math.cos(i * GOLDEN_ANGLE) * r, y: Math.sin(i * GOLDEN_ANGLE) * r }
  })
  const r = Math.max(0, ...offsets.map(({ x, y }, i) => Math.hypot(x, y) + dotRadii[i])) + gap
  return { r, offsets }
}

/**
 * Pack circles of these radii without overlap, from the centre out in the order given.
 * `aspect` widens the result for a landscape canvas.
 */
export function packClusters(radii: number[], gap: number, aspect = 1): ClusterCircle[] {
  const placed: ClusterCircle[] = []
  const step = 36
  let at = 0
  let previous = -1
  for (const r of radii) {
    // A spot that was too tight for the last circle is too tight for another of the same size.
    if (r !== previous) at = 0
    previous = r
    for (; ; at++) {
      const spiral = step * Math.sqrt(at)
      const x = Math.cos(at * GOLDEN_ANGLE) * spiral * Math.sqrt(aspect)
      const y = (Math.sin(at * GOLDEN_ANGLE) * spiral) / Math.sqrt(aspect)
      if (placed.some((c) => Math.hypot(c.x - x, c.y - y) < c.r + r + gap)) continue
      placed.push({ x, y, r })
      break
    }
  }
  return placed
}
