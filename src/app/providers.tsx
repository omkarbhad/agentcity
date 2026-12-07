"use client"

import "@/lib/suppress-three-warnings"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { useState } from "react"
import { ThemeApplier } from "@/lib/settings"
import { OpenedFilesListener } from "@/lib/opened-files"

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
