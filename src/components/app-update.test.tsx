import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/plugin-updater", () => ({ check: vi.fn() }))
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: vi.fn() }))

import { useAppUpdate } from "@/lib/app-updater"
import { UpdateRow } from "./app-update"

// Static markup is rendered from the store's initial state
const initial = useAppUpdate.getInitialState()
const defaults = { ...initial }

describe("UpdateRow", () => {
  afterEach(() => void Object.assign(initial, defaults))
  const row = (state: Partial<typeof initial>) => {
    Object.assign(initial, defaults, state)
    return renderToStaticMarkup(<UpdateRow />)
  }

  it("is not there while there is nothing to install", () => {
    for (const phase of ["idle", "checking", "current"] as const) expect(row({ phase, problem: "no connection" })).toBe("")
  })

  it("leads from the offer to the restart", () => {
    expect(row({ phase: "available", version: "0.3.0" })).toContain("Update to 0.3.0")
    const loading = row({ phase: "downloading", version: "0.3.0", progress: 40 })
    expect(loading).toMatch(/<button[^>]*disabled/)
    expect(loading).toContain("40%")
    expect(row({ phase: "ready", version: "0.3.0" })).toContain("Restart to update")
  })

  it("says what is in the way of the restart", () => {
    expect(row({ phase: "ready", version: "0.3.0", problem: "Save your open files first" })).toContain("Save your open files first")
  })
})
