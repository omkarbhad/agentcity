import { beforeEach, describe, expect, it, vi } from "vitest"

const plugin = vi.hoisted(() => ({ check: vi.fn(), relaunch: vi.fn() }))
vi.mock("@tauri-apps/plugin-updater", () => ({ check: plugin.check }))
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: plugin.relaunch }))

import { useAppUpdate } from "./app-updater"
import { holdsUnsavedFiles } from "./unsaved-files"

const release = (download: (onEvent: (event: unknown) => void) => Promise<void> = async () => {}) => ({
  version: "0.3.0",
  download: vi.fn(download),
  install: vi.fn(async () => {}),
})
const now = () => useAppUpdate.getState()

describe("useAppUpdate", () => {
  beforeEach(() => {
    vi.resetAllMocks()
    useAppUpdate.setState(useAppUpdate.getInitialState(), true)
  })

  it("offers a newer version and says when there is none", async () => {
    plugin.check.mockResolvedValueOnce(null)
    await now().check()
    expect(now().phase).toBe("current")

    plugin.check.mockResolvedValueOnce(release())
    await now().check()
    expect(now()).toMatchObject({ phase: "available", version: "0.3.0", problem: null })
  })

  it("mentions a failed check only to someone who asked for it", async () => {
    plugin.check.mockRejectedValue("no connection")
    await now().check({ quiet: true })
    expect(now()).toMatchObject({ phase: "idle", problem: null })
    await now().check()
    expect(now()).toMatchObject({ phase: "idle", problem: "no connection" })
  })

  it("downloads first and installs only on the restart", async () => {
    const seen: number[] = []
    const update = release(async (onEvent) => {
      onEvent({ event: "Started", data: { contentLength: 200 } })
      for (const chunkLength of [50, 100]) {
        onEvent({ event: "Progress", data: { chunkLength } })
        seen.push(now().progress)
      }
    })
    plugin.check.mockResolvedValueOnce(update)
    await now().check()
    await now().download()
    expect(seen).toEqual([25, 75])
    expect(now().phase).toBe("ready")
    expect(update.install).not.toHaveBeenCalled()

    await now().restart()
    expect(update.install).toHaveBeenCalledOnce()
    expect(plugin.relaunch).toHaveBeenCalledOnce()
  })

  it("can be tried again after a failed download", async () => {
    plugin.check.mockResolvedValueOnce(release(async () => { throw new Error("connection lost") }))
    await now().check()
    await now().download()
    expect(now()).toMatchObject({ phase: "available", problem: "connection lost" })
  })

  it("keeps a downloaded update when it looks for one again", async () => {
    plugin.check.mockResolvedValueOnce(release())
    await now().check()
    await now().download()
    await now().check({ quiet: true })
    expect(plugin.check).toHaveBeenCalledOnce()
    expect(now().phase).toBe("ready")
  })

  it("does not restart over files that are not saved", async () => {
    let unsaved = true
    holdsUnsavedFiles(() => unsaved)
    const update = release()
    plugin.check.mockResolvedValueOnce(update)
    await now().check()
    await now().download()
    await now().restart()
    expect(update.install).not.toHaveBeenCalled()
    expect(now()).toMatchObject({ phase: "ready", problem: "Save your open files first" })

    unsaved = false
    await now().restart()
    expect(update.install).toHaveBeenCalledOnce()
  })
})
