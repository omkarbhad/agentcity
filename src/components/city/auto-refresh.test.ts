import { describe, expect, it, vi } from "vitest"
import { AUTO_REFRESH_STORAGE_KEY, createAutoRefreshController } from "./auto-refresh"

const ID = "proj-1"

function makeDeps() {
  const setAutoRefresh = vi.fn(async () => {})
  let emit: ((payload: { projectId: string }) => void) | null = null
  const unlisten = vi.fn(() => {
    emit = null
  })
  const listen = vi.fn(async (_event: string, cb: (p: { projectId: string }) => void) => {
    emit = cb
    return unlisten
  })
  const refresh = vi.fn(async () => {})
  return {
    deps: { projectId: ID, setAutoRefresh, listen, refresh },
    unlisten,
    fire: (projectId: string) => emit?.({ projectId }),
  }
}

async function enabledController() {
  const ctx = makeDeps()
  const ctrl = createAutoRefreshController(ctx.deps)
  await ctrl.enable()
  return { ctx, ctrl }
}

describe("createAutoRefreshController", () => {
  it("arms the backend watcher and subscribes once", async () => {
    const { ctx, ctrl } = await enabledController()
    expect(ctx.deps.setAutoRefresh).toHaveBeenCalledTimes(1)
    expect(ctx.deps.setAutoRefresh).toHaveBeenCalledWith(ID, true)
    expect(ctx.deps.listen).toHaveBeenCalledTimes(1)
    void ctrl
  })

  it("runs one refresh for a single event while idle", async () => {
    const { ctx } = await enabledController()
    ctx.fire(ID)
    expect(ctx.deps.refresh).toHaveBeenCalledTimes(1)
  })

  it("coalesces events during a running refresh to at most one follow-up", async () => {
    const { ctx, ctrl } = makeDepsDestructure()
    let resolveRefresh: () => void = () => {}
    ctx.deps.refresh = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveRefresh = resolve
        })
    )
    await ctrl.enable()

    ctx.fire(ID)
    expect(ctrl.isBusy()).toBe(true)
    ctx.fire(ID)
    ctx.fire(ID)
    expect(ctx.deps.refresh).toHaveBeenCalledTimes(1)

    resolveRefresh()
    await Promise.resolve()
    await Promise.resolve()
    expect(ctx.deps.refresh).toHaveBeenCalledTimes(2)

    resolveRefresh()
    await Promise.resolve()
    await Promise.resolve()
    expect(ctx.deps.refresh).toHaveBeenCalledTimes(2)
    expect(ctrl.isBusy()).toBe(false)
  })

  it("ignores events for a different project", async () => {
    const { ctx } = await enabledController()
    ctx.fire("other-project")
    expect(ctx.deps.refresh).not.toHaveBeenCalled()
  })

  it("disables and disposes: backend off, unlisten, later events do nothing", async () => {
    const disabled = makeDeps()
    const ctrlDisable = createAutoRefreshController(disabled.deps)
    await ctrlDisable.enable()
    await ctrlDisable.disable()
    expect(disabled.deps.setAutoRefresh).toHaveBeenLastCalledWith(ID, false)
    expect(disabled.unlisten).toHaveBeenCalledTimes(1)

    const disposed = makeDeps()
    const ctrlDispose = createAutoRefreshController(disposed.deps)
    await ctrlDispose.enable()
    await ctrlDispose.dispose()
    expect(disposed.deps.setAutoRefresh).toHaveBeenLastCalledWith(ID, false)
    expect(disposed.unlisten).toHaveBeenCalledTimes(1)
  })

  it("clears the busy state when a refresh rejects", async () => {
    const { ctx, ctrl } = makeDepsDestructure()
    ctx.deps.refresh = vi.fn(async () => {
      throw new Error("refresh failed")
    })
    await ctrl.enable()

    ctx.fire(ID)
    expect(ctrl.isBusy()).toBe(true)
    await Promise.resolve()
    await Promise.resolve()
    expect(ctrl.isBusy()).toBe(false)

    // A later change triggers a new refresh after the failure.
    ctx.fire(ID)
    expect(ctx.deps.refresh).toHaveBeenCalledTimes(2)
  })

  it("resets enable state when arming the backend rejects, so a retry works", async () => {
    const ctx = makeDeps()
    let attempts = 0
    ctx.deps.setAutoRefresh = vi.fn(async () => {
      attempts += 1
      if (attempts === 1) throw new Error("backend down")
    })
    const ctrl = createAutoRefreshController(ctx.deps)

    await expect(ctrl.enable()).rejects.toThrow("backend down")
    await ctrl.enable()
    expect(ctx.deps.setAutoRefresh).toHaveBeenCalledTimes(2)
    expect(ctx.deps.listen).toHaveBeenCalledTimes(1)
    ctx.fire(ID)
    expect(ctx.deps.refresh).toHaveBeenCalledTimes(1)
  })

  it("keeps busy until an in-flight refresh settles after disable, and drops the queue", async () => {
    const { ctx, ctrl } = makeDepsDestructure()
    let resolveRefresh: () => void = () => {}
    ctx.deps.refresh = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveRefresh = resolve
        })
    )
    await ctrl.enable()

    ctx.fire(ID)
    expect(ctrl.isBusy()).toBe(true)
    ctx.fire(ID) // queued
    await ctrl.disable()
    expect(ctrl.isBusy()).toBe(true)

    resolveRefresh()
    await Promise.resolve()
    await Promise.resolve()
    expect(ctrl.isBusy()).toBe(false)
    expect(ctx.deps.refresh).toHaveBeenCalledTimes(1)
  })
})

describe("storage key", () => {
  it("is the pinned codecity:auto-refresh key", () => {
    expect(AUTO_REFRESH_STORAGE_KEY).toBe("codecity:auto-refresh")
  })
})

function makeDepsDestructure() {
  const ctx = makeDeps()
  const ctrl = createAutoRefreshController(ctx.deps)
  return { ctx, ctrl }
}
