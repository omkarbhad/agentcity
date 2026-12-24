export interface Finger {
  x: number
  y: number
}

/** How far, in pixels, two fingers go before it is clear what they do. */
const DECIDE_AFTER = 8

function read([a, b]: Finger[]) {
  const dx = b.x - a.x
  const dy = b.y - a.y
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, angle: Math.atan2(dy, dx), apart: Math.max(1, Math.hypot(dx, dy)) }
}

/** The turn between two directions, the short way round. */
const turnBetween = (from: number, to: number) => Math.atan2(Math.sin(to - from), Math.cos(to - from))

/**
 * Reads two fingers like a map does: a twist turns, a slide turns and tilts, and a pinch zooms in
 * both. It is a twist or a slide for as long as the fingers stay down, because the middle of the
 * fingers also moves in a twist.
 */
export function twoFingers(fingers: Finger[]) {
  const start = read(fingers)
  let last = start
  let twist: boolean | null = null
  return (now: Finger[]) => {
    const next = read(now)
    if (twist === null) {
      const turned = (Math.abs(turnBetween(start.angle, next.angle)) * next.apart) / 2
      const slid = Math.hypot(next.x - start.x, next.y - start.y)
      // With one finger held still, the middle moves as far as the fingers turn
      if (Math.max(turned, slid) >= DECIDE_AFTER) twist = turned > slid * 0.7
    }
    const change = {
      twist: twist === true ? turnBetween(last.angle, next.angle) : 0,
      x: twist === false ? next.x - last.x : 0,
      y: twist === false ? next.y - last.y : 0,
      zoom: last.apart / next.apart,
    }
    last = next
    return change
  }
}
