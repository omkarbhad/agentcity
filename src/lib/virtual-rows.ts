/**
 * Which rows of a long list are on screen.
 *
 * Browsers stop growing an element at about 33 million pixels, which is only a
 * million rows. Past `MAX_SCROLL_HEIGHT` the scrollbar covers the list at a
 * smaller scale: wheel and keys still move row by row, dragging the bar jumps.
 */
export const MAX_SCROLL_HEIGHT = 16_000_000

export interface RowSpace {
  count: number
  rowHeight: number
  /** Height of the visible part, in pixels. */
  viewport: number
}

export function scrollHeight({ count, rowHeight }: RowSpace): number {
  return Math.min(count * rowHeight, MAX_SCROLL_HEIGHT)
}

function limits(space: RowSpace) {
  const maxTop = Math.max(0, space.count * space.rowHeight - space.viewport)
  const maxScroll = Math.max(0, scrollHeight(space) - space.viewport)
  return { maxTop, maxScroll, scaled: maxTop > maxScroll }
}

/** The list position after the scrollbar moved from `from` to `to`, given it was at `top`. */
export function topAfterScroll(space: RowSpace, top: number, from: number, to: number): number {
  const { maxTop, maxScroll, scaled } = limits(space)
  if (to >= maxScroll) return maxTop
  if (!scaled || to <= 0) return Math.max(0, to)
  const moved = to - from
  if (Math.abs(moved) > space.viewport) return (to / maxScroll) * maxTop
  return Math.min(maxTop, Math.max(0, top + moved))
}

/** Where the scrollbar belongs for a list position. */
export function scrollForTop(space: RowSpace, top: number): number {
  const { maxTop, maxScroll, scaled } = limits(space)
  return scaled ? (top / maxTop) * maxScroll : Math.min(maxTop, Math.max(0, top))
}

/** Rows to draw at a list position, and where the first of them starts relative to it. */
export function rowsAt({ count, rowHeight, viewport }: RowSpace, top: number, extra = 10) {
  const first = Math.max(0, Math.min(count, Math.floor(top / rowHeight)) - extra)
  const end = Math.min(count, Math.ceil((top + viewport) / rowHeight) + extra)
  return { first, end: Math.max(first, end), offset: first * rowHeight - top }
}
