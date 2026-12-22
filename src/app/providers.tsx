"use client"

import "@/lib/suppress-three-warnings"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { useState } from "react"
import { ThemeApplier } from "@/lib/settings"
import { OpenedFilesListener } from "@/lib/opened-files"
import { watchErrors } from "@/lib/watch-errors"

// Before anything is drawn, so errors of the first render are recorded too.
if (typeof window !== "undefined") watchErrors()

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
      {children}
    </QueryClientProvider>
  )
}
