import { describe, expect, it } from "vitest"
import { MAX_SCROLL_HEIGHT, rowsAt, scrollForTop, scrollHeight, topAfterScroll, type RowSpace } from "./virtual-rows"

const small: RowSpace = { count: 1_000, rowHeight: 28, viewport: 560 }
const huge: RowSpace = { count: 100_000_000, rowHeight: 28, viewport: 560 }

describe("virtual rows", () => {
  it("draws only the rows on screen, plus a few either side", () => {
    expect(rowsAt(small, 0)).toEqual({ first: 0, end: 30, offset: 0 })
    expect(rowsAt(small, 2_800)).toEqual({ first: 90, end: 130, offset: -280 })
    expect(rowsAt({ ...small, count: 3 }, 0)).toEqual({ first: 0, end: 3, offset: 0 })
    expect(rowsAt({ ...small, count: 0 }, 0)).toEqual({ first: 0, end: 0, offset: 0 })
  })

  it("follows the scrollbar exactly while the list fits in the browser", () => {
    expect(scrollHeight(small)).toBe(28_000)
    expect(topAfterScroll(small, 0, 0, 5_000)).toBe(5_000)
    expect(scrollForTop(small, 5_000)).toBe(5_000)
  })

  it("moves row by row on the wheel in a list too tall for the browser", () => {
    expect(scrollHeight(huge)).toBe(MAX_SCROLL_HEIGHT)
    expect(topAfterScroll(huge, 1_000_000, 5_000, 5_100)).toBe(1_000_100)
  })

  it("jumps when the scrollbar is dragged and reaches both ends", () => {
    const maxScroll = MAX_SCROLL_HEIGHT - huge.viewport
    const maxTop = huge.count * huge.rowHeight - huge.viewport
    expect(topAfterScroll(huge, 0, 0, maxScroll / 2)).toBeCloseTo(maxTop / 2, 0)
    expect(topAfterScroll(huge, 0, maxScroll - 10, maxScroll)).toBe(maxTop)
    expect(rowsAt(huge, maxTop).end).toBe(huge.count)
    expect(topAfterScroll(huge, 5_000, 40, 0)).toBe(0)
  })

  it("puts the scrollbar back where the position belongs", () => {
    const top = 1_234_567_890
    expect(topAfterScroll(huge, 0, 0, scrollForTop(huge, top))).toBeCloseTo(top, -1)
  })
})
