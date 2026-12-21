/** A group's place in the layout: a circle, with its members inside. */
export interface ClusterCircle {
  x: number
  y: number
  r: number
}

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5))

/** Radius that holds `count` dots at `spacing` apart. */
function radiusFor(count: number, spacing: number): number {
  return spacing * Math.sqrt(count / Math.PI)
}

/** Offset of member `index` from its cluster's centre: an even sunflower spiral, so index 0 is the middle. */
export function memberOffset(index: number, spacing: number): { x: number; y: number } {
  const r = radiusFor(index + 0.5, spacing)
  return { x: Math.cos(index * GOLDEN_ANGLE) * r, y: Math.sin(index * GOLDEN_ANGLE) * r }
}

/**
 * Pack one circle per group without overlap, largest first from the centre out.
 * `sizes` must be in descending order. `aspect` widens the result for a landscape canvas.
 */
export function packClusters(sizes: number[], spacing: number, gap: number, aspect = 1): ClusterCircle[] {
  const placed: ClusterCircle[] = []
  const step = spacing / 2
  let at = 0
  let previousSize = -1
  for (const size of sizes) {
    const r = radiusFor(size, spacing)
    // A spot that was too tight for the last group is too tight for another of the same size.
    if (size !== previousSize) at = 0
    previousSize = size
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
