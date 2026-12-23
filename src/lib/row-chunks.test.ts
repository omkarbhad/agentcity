import { describe, expect, it, vi } from "vitest"
import { CHUNK_ROWS, RowChunks } from "./row-chunks"

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
const numbers = async (offset: number, limit: number) => Array.from({ length: limit }, (_, i) => offset + i)

describe("RowChunks", () => {
  it("loads the chunks on screen and hands out their rows", async () => {
    const load = vi.fn(numbers)
    const rows = new RowChunks(load, () => {})
    rows.want(190, 230)
    expect(rows.at(195)).toBeUndefined()
    await settle()
    expect(load.mock.calls).toEqual([[0, CHUNK_ROWS], [CHUNK_ROWS, CHUNK_ROWS]])
    expect(rows.at(195)).toBe(195)
    expect(rows.at(229)).toBe(229)
    expect(rows.loadedFromStart).toBe(400)
    rows.want(190, 230)
    expect(load).toHaveBeenCalledTimes(2)
  })

  it("knows the end of a list whose length nobody has counted", async () => {
    const rows = new RowChunks(async (offset, limit) => numbers(offset, Math.min(limit, 250 - offset)), () => {})
    rows.want(0, 40)
    await settle()
    expect(rows.reachedEnd).toBe(false)
    rows.want(190, 230)
    await settle()
    expect([rows.loadedFromStart, rows.reachedEnd]).toEqual([250, true])
  })

  it("skips chunks that were only passed by while scrolling fast", async () => {
    const load = vi.fn(numbers)
    const rows = new RowChunks(load, () => {})
    for (let row = 0; row < 1_000_000; row += 10_000) rows.want(row, row + 40)
    await settle()
    await settle()
    expect(load).toHaveBeenCalledTimes(3)
    expect(rows.at(990_000)).toBe(990_000)
    expect(rows.at(500_000)).toBeUndefined()
  })

  it("forgets the farthest chunks so memory stays bounded", async () => {
    const rows = new RowChunks(numbers, () => {})
    for (let chunk = 0; chunk < 100; chunk++) {
      rows.want(chunk * CHUNK_ROWS, chunk * CHUNK_ROWS + 10)
      await settle()
    }
    expect(rows.at(0)).toBeUndefined()
    expect(rows.at(99 * CHUNK_ROWS)).toBe(99 * CHUNK_ROWS)
  })

  it("reports a failed chunk once instead of asking forever", async () => {
    const load = vi.fn(async () => {
      throw new Error("disk I/O error")
    })
    const rows = new RowChunks(load, () => {})
    rows.want(0, 40)
    await settle()
    rows.want(0, 40)
    await settle()
    expect(load).toHaveBeenCalledTimes(1)
    expect(rows.error).toBe("disk I/O error")
  })
})
