import { useEffect } from "react"
import { relaunch } from "@tauri-apps/plugin-process"
import { check, type Update } from "@tauri-apps/plugin-updater"
import { create } from "zustand"
import { useSettings } from "@/lib/settings"
import { isTauri } from "@/lib/tauri"
import { hasUnsavedFiles } from "@/lib/unsaved-files"

interface AppUpdate {
  phase: "idle" | "checking" | "current" | "available" | "downloading" | "ready"
  /** The newer version, once one was found. */
  version: string | null
  /** Percent of the download. */
  progress: number
  problem: string | null
  /** A quiet check says nothing when it fails, for example without a connection. */
  check: (options?: { quiet?: boolean }) => Promise<void>
  download: () => Promise<void>
  /** Installs what was downloaded and starts the app again. */
  restart: () => Promise<void>
}

let update: Update | null = null

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** The newer version of the app, from the release it finds to the restart that installs it. */
export const useAppUpdate = create<AppUpdate>()((set, get) => ({
  phase: "idle",
  version: null,
  progress: 0,
  problem: null,

  check: async ({ quiet = false } = {}) => {
    const { phase } = get()
    if (phase === "checking" || phase === "downloading" || phase === "ready") return
    set({ phase: "checking", problem: null })
    try {
      update = await check()
      set({ phase: update ? "available" : "current", version: update?.version ?? null })
    } catch (error) {
      set({ phase: "idle", version: null, problem: quiet ? null : reason(error) })
    }
  },

  download: async () => {
    if (!update || get().phase !== "available") return
    set({ phase: "downloading", progress: 0, problem: null })
    let total = 0
    let received = 0
    try {
      await update.download((event) => {
        if (event.event === "Started") total = event.data.contentLength ?? 0
        if (event.event !== "Progress" || total === 0) return
        received += event.data.chunkLength
        set({ progress: Math.min(100, Math.round((received / total) * 100)) })
      })
      set({ phase: "ready" })
    } catch (error) {
      set({ phase: "available", problem: reason(error) })
    }
  },

  restart: async () => {
    if (!update || get().phase !== "ready") return
    if (hasUnsavedFiles()) return set({ problem: "Save your open files first" })
    set({ problem: null })
    try {
      // On Windows the installer closes the app here and starts the new one itself
      await update.install()
      await relaunch()
    } catch (error) {
      set({ problem: reason(error) })
    }
  },
}))

const CHECK_EVERY_MS = 6 * 60 * 60 * 1000

/** Looks for a newer version at the start and every few hours, unless that is switched off. Mount once. */
export function UpdateWatcher() {
  const enabled = useSettings((s) => s.checkForUpdates)
  useEffect(() => {
    if (!enabled || !isTauri()) return
    const look = () => void useAppUpdate.getState().check({ quiet: true })
    look()
    const timer = window.setInterval(look, CHECK_EVERY_MS)
    return () => window.clearInterval(timer)
  }, [enabled])
  return null
}
