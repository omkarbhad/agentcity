"use client"

import { createContext, useContext, useEffect, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"

const ViewerBarContext = createContext<HTMLElement | null>(null)

export function ViewerBarProvider({
  target,
  children,
}: {
  target: HTMLElement | null
  children: ReactNode
}) {
  return <ViewerBarContext.Provider value={target}>{children}</ViewerBarContext.Provider>
}

export function useViewerBarTarget(): HTMLElement | null {
  return useContext(ViewerBarContext)
}

/**
 * Portals viewer-specific toolbar controls into the host viewer's single unified
 * top bar when embedded, or renders `fallback` as a standalone bar otherwise.
 */
export function ViewerBarSlot({
  children,
  fallback,
}: {
  children: ReactNode
  fallback: ReactNode
}) {
  const target = useViewerBarTarget()
  const [mounted, setMounted] = useState(false)

  useEffect(() => {
    setMounted(true)
  }, [])

  if (target && mounted) {
    return createPortal(
      <div className="flex w-max min-w-full shrink-0 items-center gap-1.5">
        {children}
      </div>,
      target,
    )
  }
  return <>{fallback}</>
}
