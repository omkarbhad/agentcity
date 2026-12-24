import { readFileSync } from "node:fs"
import { afterEach, expect, it, vi } from "vitest"
import { drawsWindowButtons } from "./window-buttons"

const read = (file: string) => JSON.parse(readFileSync(file, "utf8"))
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"

afterEach(() => vi.unstubAllGlobals())

it("draws the window buttons only in the app on Windows, not in the browser demo or on a Mac", () => {
  vi.stubGlobal("navigator", { userAgent: WINDOWS })
  expect(drawsWindowButtons()).toBe(false)
  vi.stubGlobal("isTauri", true)
  expect(drawsWindowButtons()).toBe(true)
  vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" })
  expect(drawsWindowButtons()).toBe(false)
})

it("opens the same window on Windows, without the system's title bar", () => {
  const { titleBarStyle: _style, hiddenTitle: _title, trafficLightPosition: _lights, ...shared } = read("src-tauri/tauri.conf.json").app.windows[0]
  expect(read("src-tauri/tauri.windows.conf.json").app.windows).toEqual([{ ...shared, decorations: false }])
})

it("turns white over every overlay that darkens the page", () => {
  for (const file of ["src/ui/components/dialog.tsx", "src/ui/components/sidebar.tsx", "src/components/base/command-palette/command-palette.tsx"])
    expect(readFileSync(file, "utf8")).toContain("data-dims-window")
  expect(readFileSync("src/components/window-buttons.tsx", "utf8")).toContain("[body:has([data-dims-window])_&]:text-white")
})

it("keeps working while the command palette is open", () => {
  expect(readFileSync("src/components/window-buttons.tsx", "utf8")).toContain('data-react-aria-top-layer="true"')
})

it("may use its buttons", () => {
  expect(read("src-tauri/capabilities/default.json").permissions).toEqual(
    expect.arrayContaining(["core:window:allow-minimize", "core:window:allow-toggle-maximize", "core:window:allow-close"]),
  )
})
