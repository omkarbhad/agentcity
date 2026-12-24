import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { compileScene } from "./compile-scene"

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

it("waits for every material, and passes over one that was replaced meanwhile", () => {
  let ready = false
  const state = new Map<string, object>([["wall", { currentProgram: { isReady: () => ready } }], ["old", {}]])
  const gl = { compile: () => new Set(state.keys()), properties: { get: (key: string) => state.get(key) } }
  const done = vi.fn()
  compileScene(gl as never, {} as never, {} as never, done)
  vi.advanceTimersByTime(100)
  expect(done).not.toHaveBeenCalled()
  ready = true
  vi.advanceTimersByTime(100)
  expect(done).toHaveBeenCalledOnce()
})
