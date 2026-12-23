"use client"

import { useEffect, useState, type ReactNode } from "react"
import { useRouter } from "next/navigation"
import { HomeIcon, MoonIcon, PanelLeftIcon, SunIcon } from "@/components/ui/icons"
import { SidebarInset, SidebarProvider } from "@codecity/ui/components/sidebar"
import { Button, ButtonLink } from "@/components/base/buttons/button"
import { isTauri } from "@/lib/tauri"
import { useResolvedTheme, useSettings } from "@/lib/settings"

/**
 * The window has no title bar of its own (titleBarStyle "Overlay"), so macOS draws its three buttons
 * over the page's top-left corner. Where a bar's content starts beside them, and where a column's
 * content starts below them.
 */
export const BESIDE_WINDOW_BUTTONS = 92
export const BELOW_WINDOW_BUTTONS = 44

export const shellIconButton =
  "flex size-7 shrink-0 items-center justify-center rounded-full text-(--muted) transition-colors duration-150 hover:bg-(--hover) hover:text-(--cream) aria-pressed:bg-(--selected) aria-pressed:text-(--cream) disabled:pointer-events-none disabled:opacity-30 [&_svg]:size-4"

/** True in the desktop app on macOS, where the window buttons overlay the window's top-left corner. */
export function useReserveTrafficLights() {
  const [reserve, setReserve] = useState(false)
  useEffect(() => {
    setReserve(isTauri() && /Mac/i.test(navigator.userAgent))
  }, [])
  return reserve
}

/**
 * The title bar of a page without the app sidebar. It keeps clear of the window buttons. The bar itself
 * does not move the window, so a click that just misses a tab does nothing: put a `WindowDragArea` in it.
 */
export function WindowBar({ children }: { children?: ReactNode }) {
  const reserveLights = useReserveTrafficLights()
  return (
    <header
      className="flex h-11 shrink-0 items-center gap-1.5 pr-2.5"
      style={{ paddingLeft: reserveLights ? BESIDE_WINDOW_BUTTONS : 12 }}
    >
      {children}
    </header>
  )
}

/** The empty part of a title bar, by which the window is moved. */
export function WindowDragArea() {
  return <div data-tauri-drag-region className="h-full min-h-8 min-w-4 flex-1 self-stretch" />
}

/**
 * The look of a button that shows or hides a panel: brighter while the panel is open.
 * Next to the window buttons a disc would read as a fourth one.
 */
export const PANEL_TOGGLE = "aria-pressed:bg-transparent aria-pressed:hover:bg-(--hover)"

/** Shows and hides the sidebar. Every page remembers the same choice. */
export function SidebarToggle({ shortcut }: { shortcut?: string }) {
  const open = useSettings((s) => s.sidebarOpen)
  const setOpen = useSettings((s) => s.setSidebarOpen)
  const label = open ? "Hide sidebar" : "Show sidebar"
  return (
    <Button
      variant="quiet"
      size="small"
      iconOnly
      leadingIcon={PanelLeftIcon}
      title={shortcut ? `${label} (${shortcut})` : label}
      aria-label={label}
      aria-pressed={open}
      onClick={() => setOpen(!open)}
      className={PANEL_TOGGLE}
    />
  )
}

/** Home button for the start of a top bar. */
export function FrameNav() {
  const router = useRouter()
  return (
    <ButtonLink
      href="/dashboard"
      onClick={(e) => {
        e.preventDefault()
        router.push("/dashboard")
      }}
      variant="quiet"
      size="small"
      iconOnly
      leadingIcon={HomeIcon}
      title="My cities"
      aria-label="My cities"
    />
  )
}

/** The sidebar pages: My cities, trending and repositories. The sidebar stays as you left it. */
export function WindowFrame({ children }: { children: ReactNode }) {
  const reserveLights = useReserveTrafficLights()
  const sidebarOpen = useSettings((s) => s.sidebarOpen)
  const setSidebarOpen = useSettings((s) => s.setSidebarOpen)
  return (
    <SidebarProvider
      open={sidebarOpen}
      onOpenChange={setSidebarOpen}
      // Closed, the rail still has room for the macOS window buttons.
      collapsedWidth={reserveLights ? `${BESIDE_WINDOW_BUTTONS}px` : "56px"}
      className="h-svh overflow-hidden bg-(--bg-deep)"
    >
      {children}
    </SidebarProvider>
  )
}

/** The page beside the sidebar: its title, a few facts, its tools, then a scrolling body. */
export function SidebarPage({ title, facts, tools, children }: {
  title: string
  facts?: ReactNode
  tools?: ReactNode
  children: ReactNode
}) {
  return (
    <SidebarInset>
      <header data-tauri-drag-region className="flex min-h-14 shrink-0 flex-wrap items-center gap-x-4 gap-y-2 px-8 pt-3">
        <h1 className="text-[22px] font-medium tracking-[-0.02em] text-(--cream)">{title}</h1>
        {facts && <p className="flex min-w-0 items-center gap-4 truncate pt-1 text-[13px] tabular-nums text-(--dim)">{facts}</p>}
        {tools && <div className="ml-auto flex flex-wrap items-center gap-2">{tools}</div>}
      </header>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-8 pb-10 pt-3">{children}</div>
    </SidebarInset>
  )
}

/** Light/dark switch for the top bars (Settings also offers "System"). */
export function ThemeToggle({ className, size = "small" }: { className?: string; size?: "small" | "xs" } = {}) {
  const theme = useResolvedTheme()
  const setAppearance = useSettings((s) => s.setAppearance)
  const next = theme === "dark" ? "light" : "dark"
  return (
    <Button
      variant="quiet"
      size={size}
      iconOnly
      leadingIcon={theme === "dark" ? SunIcon : MoonIcon}
      className={className}
      title={`Switch to ${next} mode`}
      aria-label={`Switch to ${next} mode`}
      onClick={() => setAppearance(next)}
    />
  )
}
