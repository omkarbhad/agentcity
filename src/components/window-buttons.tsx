"use client"

import { useEffect, useState, useSyncExternalStore } from "react"
import { isTauri } from "@tauri-apps/api/core"
import { getCurrentWindow } from "@tauri-apps/api/window"

/** The width of the three buttons, which a page's top bar keeps free at its right end. */
export const WINDOW_BUTTONS_WIDTH = 138

/**
 * On Windows the app has no title bar of its own (tauri.windows.conf.json), so it draws the three
 * buttons. Tauri's own `isTauri`, because the browser demo only stands in for the backend.
 */
export const drawsWindowButtons = () => isTauri() && /Windows/i.test(navigator.userAgent)

const never = () => () => {}
export const useDrawsWindowButtons = () => useSyncExternalStore(never, drawsWindowButtons, () => false)

// White while a dialog darkens the page, which the buttons stay on top of.
const BUTTON =
  "flex h-full flex-1 cursor-default items-center justify-center text-[10px] text-(--muted) transition-colors hover:bg-(--hover) hover:text-(--cream) [body:has([data-dims-window])_&]:text-white [body:has([data-dims-window])_&]:hover:bg-white/15 [body:has([data-dims-window])_&]:hover:text-white"

/** Minimize, maximize and close, in the shapes Windows itself uses. They stay on top of dialogs. */
export function WindowButtons() {
  const shown = useDrawsWindowButtons()
  const [maximized, setMaximized] = useState(false)

  useEffect(() => {
    if (!shown) return
    const update = () => void getCurrentWindow().isMaximized().then(setMaximized)
    update()
    window.addEventListener("resize", update)
    return () => window.removeEventListener("resize", update)
  }, [shown])

  if (!shown) return null
  return (
    <div
      role="group"
      aria-label="Window"
      // Or the command palette, a React Aria modal, would switch them off while it is open.
      data-react-aria-top-layer="true"
      className="pointer-events-auto fixed right-0 top-0 z-[200] flex h-11"
      style={{ width: WINDOW_BUTTONS_WIDTH, fontFamily: '"Segoe Fluent Icons", "Segoe MDL2 Assets"' }}
    >
      <button type="button" tabIndex={-1} aria-label="Minimize" className={BUTTON} onClick={() => void getCurrentWindow().minimize()}>
        {"\uE921"}
      </button>
      <button type="button" tabIndex={-1} aria-label={maximized ? "Restore" : "Maximize"} className={BUTTON} onClick={() => void getCurrentWindow().toggleMaximize()}>
        {maximized ? "\uE923" : "\uE922"}
      </button>
      <button type="button" tabIndex={-1} aria-label="Close" className={`${BUTTON} hover:bg-[#c42b1c]! hover:text-white!`} onClick={() => void getCurrentWindow().close()}>
        {"\uE8BB"}
      </button>
    </div>
  )
}
