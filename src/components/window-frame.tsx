"use client"

import { useCallback, useEffect, useState, type CSSProperties, type ReactNode } from "react"
import { usePathname, useRouter } from "next/navigation"
import { ChevronLeftIcon, ChevronRightIcon, MoonIcon, SunIcon } from "@/components/ui/icons"
import { SidebarProvider, SidebarTrigger } from "@codecity/ui/components/sidebar"
import { cn } from "@codecity/ui/lib/utils"
import { AppIcon } from "@/components/ui/app-icon"
import { isTauri } from "@/lib/tauri"
import { useResolvedTheme, useSettings } from "@/lib/settings"

/** Space the macOS window buttons take at the top of the sidebar (titleBarStyle "Overlay"). */
export const TRAFFIC_LIGHTS_HEIGHT = 38

export const shellIconButton =
  "flex size-7 shrink-0 items-center justify-center rounded-[6px] text-(--muted) transition-[color,background-color,transform] duration-150 hover:bg-(--bg-raised) hover:text-(--cream) active:translate-y-px aria-pressed:text-(--cream) disabled:pointer-events-none disabled:opacity-30 [&_svg]:size-4"

/** True in the desktop app on macOS, where the window buttons overlay the window's top-left corner. */
export function useReserveTrafficLights() {
  const [reserve, setReserve] = useState(false)
  useEffect(() => {
    setReserve(isTauri() && /Mac/i.test(navigator.userAgent))
  }, [])
  return reserve
}

// Lightweight client navigation stack so Back/Forward accurately reflect availability
// across Next.js App Router transitions in the Tauri webview.
const navStack: string[] = []
let navIndex = -1
let navPendingDelta = 0
const navListeners = new Set<() => void>()

function notifyNav() {
  navListeners.forEach((fn) => fn())
}

function recordLocation(url: string) {
  if (navPendingDelta !== 0) {
    const target = navIndex + navPendingDelta
    navPendingDelta = 0
    if (target >= 0 && target < navStack.length) {
      navIndex = target
      navStack[navIndex] = url
      notifyNav()
      return
    }
  }
  if (navIndex >= 0 && navStack[navIndex] === url) return
  if (navIndex > 0 && navStack[navIndex - 1] === url) {
    navIndex -= 1
    notifyNav()
    return
  }
  if (navIndex + 1 < navStack.length && navStack[navIndex + 1] === url) {
    navIndex += 1
    notifyNav()
    return
  }
  navStack.splice(navIndex + 1)
  navStack.push(url)
  navIndex = navStack.length - 1
  notifyNav()
}

/** Back and forward, for the start of a page card's top bar. */
export function FrameNav({ children }: { children?: ReactNode }) {
  const router = useRouter()
  const pathname = usePathname()
  const [, bump] = useState(0)

  useEffect(() => {
    const listener = () => bump((n) => n + 1)
    navListeners.add(listener)
    const current = typeof window !== "undefined" ? `${window.location.pathname}${window.location.search}` : pathname
    recordLocation(current)
    const onPop = () => {
      recordLocation(`${window.location.pathname}${window.location.search}`)
    }
    window.addEventListener("popstate", onPop)
    return () => {
      navListeners.delete(listener)
      window.removeEventListener("popstate", onPop)
    }
  }, [pathname])

  const canBack = navIndex > 0
  const canForward = navIndex >= 0 && navIndex < navStack.length - 1

  const goBack = useCallback(() => {
    if (navIndex <= 0) return
    navPendingDelta = -1
    router.back()
  }, [router])

  const goForward = useCallback(() => {
    if (navIndex < 0 || navIndex >= navStack.length - 1) return
    navPendingDelta = 1
    router.forward()
  }, [router])

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
        if (e.key === "[") {
          e.preventDefault()
          goBack()
        } else if (e.key === "]") {
          e.preventDefault()
          goForward()
        }
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [goBack, goForward])

  return (
    <div className="flex shrink-0 items-center gap-0.5">
      {children}
      <button
        type="button"
        disabled={!canBack}
        className={shellIconButton}
        title="Back (⌘[)"
        aria-label="Back"
        onClick={goBack}
      >
        <AppIcon icon={ChevronLeftIcon} />
      </button>
      <button
        type="button"
        disabled={!canForward}
        className={shellIconButton}
        title="Forward (⌘])"
        aria-label="Forward"
        onClick={goForward}
      >
        <AppIcon icon={ChevronRightIcon} />
      </button>
    </div>
  )
}

/** FrameNav with the sidebar toggle, for pages inside WindowFrame. */
export function SidebarFrameNav() {
  return (
    <FrameNav>
      <SidebarTrigger className={shellIconButton} title="Toggle sidebar" />
    </FrameNav>
  )
}

/**
 * 's workspace frame for the sidebar pages: the sidebar runs to the top
 * of the window on the near-black frame (the macOS window buttons sit over its
 * top), and the page is a rounded inset card beside it.
 */
export function WindowFrame({ children }: { children: ReactNode }) {
  // Collapsed rail width: the inset variant adds 16px, giving 92px on macOS
  // (room for the window buttons) and 64px elsewhere, matching the project page.
  const reserveLights = useReserveTrafficLights()
  return (
    <SidebarProvider
      className="h-svh overflow-hidden bg-(--bg-deep)"
      style={{ "--sidebar-width-icon": reserveLights ? "76px" : "48px" } as CSSProperties}
    >
      {children}
    </SidebarProvider>
  )
}

/** Light/dark switch for the top bars (Settings also offers "System"). */
export function ThemeToggle({ className }: { className?: string } = {}) {
  const theme = useResolvedTheme()
  const setAppearance = useSettings((s) => s.setAppearance)
  const next = theme === "dark" ? "light" : "dark"
  return (
    <button
      type="button"
      className={cn(shellIconButton, className)}
      title={`Switch to ${next} mode`}
      aria-label={`Switch to ${next} mode`}
      onClick={() => setAppearance(next)}
    >
      <AppIcon icon={theme === "dark" ? SunIcon : MoonIcon} />
    </button>
  )
}
