"use client"

import "@/lib/suppress-three-warnings"
import dynamic from "next/dynamic"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { useState } from "react"
import { ThemeApplier } from "@/lib/settings"
import { OpenedFilesListener } from "@/lib/opened-files"
import { UpdateWatcher } from "@/lib/app-updater"
import { WindowButtons } from "@/components/window-buttons"
import { hideBrowserMenu } from "@/lib/browser-menu"
import { watchFocusKeys } from "@/lib/keyboard"
import { watchErrors } from "@/lib/watch-errors"

const SettingsDialog = dynamic(() => import("@/components/city/settings-panel").then((mod) => mod.SettingsDialog), { ssr: false })

// Before anything is drawn, so errors of the first render are recorded too.
if (typeof window !== "undefined") {
  watchErrors()
  watchFocusKeys()
  hideBrowserMenu()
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
      <ThemeApplier />
      <OpenedFilesListener />
      <UpdateWatcher />
      {children}
      <SettingsDialog />
      <WindowButtons />
    </QueryClientProvider>
  )
}
