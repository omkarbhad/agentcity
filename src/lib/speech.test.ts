import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const createSpeech = vi.hoisted(() => vi.fn())
vi.mock("@/lib/tauri", () => ({ createSpeech, isTauri: () => true }))

import { cleanForSpeech, readAloud, speechPieces, type SpeechSettings } from "./speech"

const speech: SpeechSettings = {
  source: "server",
  rate: 1.25,
  systemVoice: "",
  provider: { model: "", voice: "" },
  server: { url: "http://127.0.0.1:8880/v1", model: "kokoro", voice: "af_heart" },
}

describe("cleanForSpeech", () => {
  it("leaves the words and drops the marks", () => {
    const doc = "# Title\n\nSome **bold** text with `code` and [a link](https://x.dev).\n\n- one\n- two\n\n```sh\nrm -rf x\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n<p align=\"center\">Hi</p>"
    expect(cleanForSpeech(doc)).toBe("Title\nSome bold text with code and a link.\none\ntwo\ncode block.\na b\n1 2\nHi")
  })
})

describe("speechPieces", () => {
  it("cuts at sentences, starts short and loses nothing", () => {
    const text = Array.from({ length: 60 }, (_, i) => `This is sentence number ${i}.`).join(" ")
    const pieces = speechPieces(text)
    expect(pieces[0].length).toBeLessThanOrEqual(200)
    expect(pieces.every((p) => p.length <= 600 && p.endsWith("."))).toBe(true)
    expect(pieces.join(" ")).toBe(text)
  })
  it("cuts a sentence that is too long at a space", () => {
    const text = "word ".repeat(400).trim()
    const pieces = speechPieces(text)
    expect(pieces.every((p) => p.length <= 600)).toBe(true)
    expect(pieces.join(" ")).toBe(text)
    expect(speechPieces("x".repeat(1000)).join("")).toBe("x".repeat(1000))
  })
  it("has nothing to say about signs alone", () => {
    expect(speechPieces("... \n --")).toEqual([])
  })
})

describe("readAloud with a model", () => {
  const players: { src: string; rate: number; finish: () => void; paused: boolean }[] = []
  const long = "One sentence that is here to be read. ".repeat(30)
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

  beforeEach(() => {
    players.length = 0
    createSpeech.mockReset().mockImplementation(async ({ text }: { text: string }) => `data:${text.length}`)
    vi.stubGlobal("Audio", class {
      src = ""
      playbackRate = 1
      onended: (() => void) | null = null
      play() {
        players.push({ src: this.src, rate: this.playbackRate, finish: () => this.onended?.(), paused: false })
        return Promise.resolve()
      }
      pause() {
        for (const player of players) player.paused = true
      }
      removeAttribute() {}
    })
  })
  afterEach(() => vi.unstubAllGlobals())

  it("asks for one piece ahead, and for no more after a stop", async () => {
    const on = { onStart: vi.fn(), onEnd: vi.fn(), onError: vi.fn() }
    const stop = readAloud(long, speech, on)
    await settle()
    expect(on.onStart).toHaveBeenCalledOnce()
    expect(createSpeech).toHaveBeenCalledTimes(2)
    expect(createSpeech.mock.calls[0][0]).toMatchObject({ server: "http://127.0.0.1:8880/v1", model: "kokoro", voice: "af_heart" })
    expect(players[0].rate).toBe(1.25)
    stop()
    players[0].finish()
    await settle()
    expect(createSpeech).toHaveBeenCalledTimes(2)
    expect(players).toHaveLength(1)
    expect(players[0].paused).toBe(true)
    expect(on.onEnd).not.toHaveBeenCalled()
  })

  it("reads to the end", async () => {
    const on = { onStart: vi.fn(), onEnd: vi.fn(), onError: vi.fn() }
    readAloud(long, speech, on)
    const pieces = speechPieces(cleanForSpeech(long))
    for (let i = 0; i < pieces.length; i++) {
      await settle()
      expect(players).toHaveLength(i + 1)
      players[i].finish()
    }
    await settle()
    expect(on.onEnd).toHaveBeenCalledOnce()
    expect(createSpeech.mock.calls.map(([asked]) => asked.text)).toEqual(pieces)
  })

  it("says what went wrong, and a second reader ends the first", async () => {
    const first = { onStart: vi.fn(), onEnd: vi.fn(), onError: vi.fn() }
    const second = { onStart: vi.fn(), onEnd: vi.fn(), onError: vi.fn() }
    readAloud(long, speech, first)
    await settle()
    createSpeech.mockRejectedValue(new Error("Unknown voice. (-32603)"))
    readAloud("Hello there.", speech, second)
    expect(first.onEnd).toHaveBeenCalledOnce()
    await settle()
    expect(second.onError).toHaveBeenCalledWith("Unknown voice.")
    expect(second.onEnd).not.toHaveBeenCalled()
  })
})
