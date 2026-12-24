"use client"

import { useEffect } from "react"
import { Button } from "@/components/base/buttons/button"
import { CopyReport } from "@/components/city/diagnostics-settings"
import { BASE_PATH } from "@/lib/base-path"

export default function PageError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => reportError(error), [error])

  return (
    <main className="flex h-screen w-screen items-center justify-center bg-background p-6">
      <div className="flex max-w-md flex-col items-center gap-4 text-center">
        <h1 className="text-lg font-semibold text-(--cream)">This page stopped working</h1>
        <p className="text-sm break-words text-(--cream-dark)">
          {error instanceof Error ? error.message : String(error)}
        </p>
        <div className="flex gap-2">
          <Button onClick={() => retry()}>Try again</Button>
          <Button variant="secondary" onClick={() => window.location.assign(`${BASE_PATH}/dashboard`)}>
            Go to dashboard
          </Button>
          <CopyReport size="small" />
        </div>
      </div>
    </main>
  )
}
