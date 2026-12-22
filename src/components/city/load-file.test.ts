import { describe, expect, it, vi } from "vitest"
import type { FileStat } from "@/lib/opened-files"
import { loadFile } from "./load-file"

const stat = (changes: Partial<FileStat> = {}) => async () => ({
  size: 10,
  mime: "text/plain",
  isBinary: false,
  tooLarge: false,
  absolutePath: "/tmp/a",
  ...changes,
})

describe("loadFile", () => {
  it("reads the text of an ordinary file", async () => {
    expect(await loadFile("code", stat(), async () => "hello")).toMatchObject({ text: "hello", stat: { size: 10 } })
  })

  it("does not read files that their viewer reads itself", async () => {
    const read = vi.fn(async () => "")
    await loadFile("sqlite", stat(), read)
    await loadFile("log", stat({ tooLarge: true }), read)
    await loadFile("code", stat({ isBinary: true }), read)
    expect(read).not.toHaveBeenCalled()
  })

  it("treats a file that is not UTF-8 as binary", async () => {
    const read = async () => {
      throw new Error("Failed to read a: stream did not contain valid UTF-8 (-32603)")
    }
    expect((await loadFile("code", stat(), read)).stat?.isBinary).toBe(true)
  })

  it("still reads a file whose details are not available, and reports other failures", async () => {
    const missing = async () => {
      throw new Error("No such file (-32602)")
    }
    expect(await loadFile("code", missing, async () => "text")).toEqual({ stat: null, text: "text" })
    await expect(loadFile("code", stat(), missing)).rejects.toThrow(/^No such file$/)
    await expect(loadFile("image", missing, async () => "")).rejects.toThrow("No such file")
  })
})
