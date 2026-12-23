import { describe, expect, it } from "vitest"
import { tileAt, tileLabel } from "./city-2d-tiles"

describe("tileLabel", () => {
  it("writes the whole name when it fits", () => {
    expect(tileLabel("fs.h", 80, 40)).toEqual({ text: "fs.h", size: 12 })
  })

  it("shortens a long name on a tile wide enough to say something", () => {
    const label = tileLabel("a_very_long_file_name.c", 60, 40)
    expect(label?.text).toMatch(/^a_ver.*…$/)
    expect(label!.text.length * label!.size * 0.58).toBeLessThanOrEqual(60)
  })

  it("leaves small tiles blank", () => {
    expect(tileLabel("fs.h", 12, 12)).toBeNull()
    expect(tileLabel("fs.h", 200, 9)).toBeNull()
  })
})

describe("tileAt", () => {
  const tile = (path: string, x: number) => ({ path, label: path, color: "", ink: "", rect: { x, y: 0, w: 10, h: 10 } })
  const tiles = [tile("a", 0), tile("b", 12)]

  it("finds the tile under a point, and nothing in the gaps", () => {
    expect(tileAt(tiles, 5, 5)?.path).toBe("a")
    expect(tileAt(tiles, 12, 0)?.path).toBe("b")
    expect(tileAt(tiles, 11, 5)).toBeNull()
  })
})
