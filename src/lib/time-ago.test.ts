import { describe, expect, it } from "vitest"
import { duration, timeAgo } from "./time-ago"

const MINUTE = 60
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

describe("timeAgo", () => {
  it("uses the largest unit that fits", () => {
    expect(timeAgo(20)).toBe("now")
    expect(timeAgo(5 * MINUTE)).toBe("5m ago")
    expect(timeAgo(3 * HOUR)).toBe("3h ago")
    expect(timeAgo(2 * DAY)).toBe("2d ago")
    expect(timeAgo(70 * DAY)).toBe("2mo ago")
    expect(timeAgo(800 * DAY)).toBe("2y ago")
  })

  it("never rounds up to a unit's full size", () => {
    expect(timeAgo(DAY - 1)).toBe("23h ago")
    expect(timeAgo(HOUR - 1)).toBe("59m ago")
    expect(timeAgo(364 * DAY)).toBe("11mo ago")
  })

  it("reads a clock that runs ahead as now", () => {
    expect(timeAgo(-500)).toBe("now")
  })
})

describe("duration", () => {
  it("keeps the two largest units", () => {
    expect(duration(-3)).toBe("0s")
    expect(duration(8.9)).toBe("8s")
    expect(duration(72)).toBe("1m 12s")
    expect(duration(HOUR + 4 * MINUTE + 50)).toBe("1h 4m")
  })
})
