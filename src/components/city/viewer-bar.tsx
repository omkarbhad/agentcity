"use client"

import { createContext, useContext, useEffect, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { SearchField, type SearchFieldProps } from "@/components/base/search-field/search-field"
import { cn } from "@codecity/ui/lib/utils"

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

/** A viewer's toolbar: in the host's top bar when there is one, else a bar of its own. */
export function ViewerToolbar({ children }: { children: ReactNode }) {
  return (
    <ViewerBarSlot
      fallback={
        <div className="flex h-9.5 shrink-0 items-center gap-1.5 overflow-hidden border-b border-(--border-pixel) bg-(--bg-deep)/40 px-3">
          {children}
        </div>
      }
    >
      {children}
    </ViewerBarSlot>
  )
}

/** The search box of a viewer's toolbar. */
export function ViewerSearch({ className, ...props }: Omit<SearchFieldProps, "size" | "fieldClassName">) {
  return (
    <SearchField
      size="small"
      className={cn("w-[164px] shrink-0", className)}
      fieldClassName="!h-7 [&_input]:!text-[12px] [&_span[aria-hidden]>svg]:!scale-75"
      {...props}
    />
  )
}

/** Centred text for a viewer with nothing to show. */
export function ViewerMessage({ children, error = false }: { children: ReactNode; error?: boolean }) {
  return (
    <p
      role={error ? "alert" : "status"}
      className={`flex min-h-0 flex-1 items-center justify-center p-6 text-center text-[12.5px] ${
        error ? "text-(--sev-high)" : "text-(--muted)"
      }`}
    >
      {children}
    </p>
  )
}
