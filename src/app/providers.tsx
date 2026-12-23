"use client"

import "@/lib/suppress-three-warnings"
import dynamic from "next/dynamic"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { IconContext, type IconProps } from "@phosphor-icons/react"
import { useState } from "react"
import { ThemeApplier } from "@/lib/settings"
import { OpenedFilesListener } from "@/lib/opened-files"
import { watchFocusKeys } from "@/lib/keyboard"
import { watchErrors } from "@/lib/watch-errors"

const SettingsDialog = dynamic(() => import("@/components/city/settings-panel").then((mod) => mod.SettingsDialog), { ssr: false })

// One weight for every icon, so buttons, menus and rows match. The provider replaces all defaults, size too.
const ICONS: IconProps = { weight: "bold", size: "1em", color: "currentColor" }

// Before anything is drawn, so errors of the first render are recorded too.
if (typeof window !== "undefined") {
  watchErrors()
  watchFocusKeys()
}

export function Providers({
  children,
}: {
  children: React.ReactNode
}) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 5 * 60 * 1000,
            gcTime: 10 * 60 * 1000,
            refetchOnWindowFocus: false,
          },
        },
      })
  )

  return (
    <QueryClientProvider client={queryClient}>
      <IconContext.Provider value={ICONS}>
        <ThemeApplier />
        <OpenedFilesListener />
        {children}
        <SettingsDialog />
      </IconContext.Provider>
    </QueryClientProvider>
  )
}
