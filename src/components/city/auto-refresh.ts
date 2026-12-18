import { AUTO_REFRESH_EVENT } from "@/lib/tauri"

/** localStorage key for the persisted Auto toggle. */
export const AUTO_REFRESH_STORAGE_KEY = "codecity:auto-refresh"

export interface AutoRefreshControllerDeps {
  projectId: string
  setAutoRefresh: (projectId: string, enabled: boolean) => Promise<unknown>
  listen: (
    event: string,
    cb: (payload: { projectId: string }) => void
  ) => Promise<() => void>
  refresh: () => Promise<void>
}

export interface AutoRefreshController {
  enable(): Promise<void>
  disable(): Promise<void>
  dispose(): Promise<void>
  isBusy(): boolean
}

/**
 * Owns the whole auto-refresh loop: arms the backend watcher, listens for the
 * settled-burst event, runs at most one refresh at a time with at most one
 * queued, ignores events for other projects, and disarms fully on disable or
 * dispose. `page.tsx` uses this instead of wiring `listen`/`setAutoRefresh`
 * itself so the loop is testable with fakes.
 */
export function createAutoRefreshController(
  deps: AutoRefreshControllerDeps
): AutoRefreshController {
  let enabled = false
  let unlisten: (() => void) | null = null
  let busy = false
  let queued = false

  const runRefresh = () => {
    busy = true
    // A rejected refresh must clear busy so the next event can retry; the
    // page UI already surfaces the failure, so swallow it here.
    void deps
      .refresh()
      .catch(() => undefined)
      .finally(() => {
        busy = false
        if (enabled && queued) {
          queued = false
          runRefresh()
        }
      })
  }

  const onEvent = (payload: { projectId: string } | undefined) => {
    if (!enabled || !payload || payload.projectId !== deps.projectId) return
    if (busy) {
      queued = true
      return
    }
    runRefresh()
  }

  const deactivate = async () => {
    enabled = false
    queued = false
    // Deliberately do not clear `busy`: an in-flight refresh still owns it
    // until it settles (its finally block clears it and, with `enabled`
    // false, drops the queue instead of rerunning).
    const off = unlisten
    unlisten = null
    if (off) off()
    await deps.setAutoRefresh(deps.projectId, false)
  }

  return {
    async enable() {
      if (enabled) return
      enabled = true
      try {
        await deps.setAutoRefresh(deps.projectId, true)
      } catch (error) {
        // Arming failed: reset so a later enable() retries instead of
        // wedging on `enabled === true` with no listener.
        enabled = false
        throw error
      }
      if (!enabled) return // disabled while arming
      try {
        const off = await deps.listen(AUTO_REFRESH_EVENT, onEvent)
        if (!enabled) {
          off()
          return
        }
        unlisten = off
      } catch (error) {
        if (enabled) {
          enabled = false
          await deps.setAutoRefresh(deps.projectId, false).catch(() => undefined)
        }
        throw error
      }
    },
    disable() {
      return deactivate()
    },
    dispose() {
      return deactivate()
    },
    isBusy() {
      return busy
    },
  }
}
