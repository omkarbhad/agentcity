export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

/**
 * Squarified treemap: splits `area` into one rectangle per value, in input
 * order, with each rectangle's size in proportion to its value and its shape
 * as close to a square as possible. Pass the values largest first.
 */
export function squarify(values: number[], area: Rect): Rect[] {
  const total = values.reduce((sum, v) => sum + v, 0)
  if (total <= 0 || area.w <= 0 || area.h <= 0) return values.map(() => ({ x: area.x, y: area.y, w: 0, h: 0 }))

  const scale = (area.w * area.h) / total
  const out: Rect[] = []
  let { x, y, w, h } = area
  let start = 0
  while (start < values.length) {
    // Grow the row along the shorter side while its worst tile gets squarer.
    const side = Math.max(Math.min(w, h), 1e-9)
    const max = Math.max(values[start] * scale, 1e-9)
    let sum = 0
    let worst = Infinity
    let end = start
    while (end < values.length) {
      const v = Math.max(values[end] * scale, 1e-9)
      const next = sum + v
      const ratio = Math.max((side * side * max) / (next * next), (next * next) / (side * side * v))
      if (ratio > worst) break
      worst = ratio
      sum = next
      end++
    }

    const depth = sum / side
    let offset = 0
    for (let i = start; i < end; i++) {
      const length = (values[i] * scale) / depth
      out.push(w >= h ? { x, y: y + offset, w: depth, h: length } : { x: x + offset, y, w: length, h: depth })
      offset += length
    }
    if (w >= h) {
      x += depth
      w -= depth
    } else {
      y += depth
      h -= depth
    }
    start = end
  }
  return out
}
