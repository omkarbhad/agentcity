"use client"

import { useState } from "react"
import { Button } from "@/components/base/buttons/button"
import { AppIcon } from "@/components/ui/app-icon"
import { PencilIcon } from "@/components/ui/icons"
import { Dialog, DialogContent, DialogTitle } from "@codecity/ui/components/dialog"

/** Asks for the new name of a file or folder. Stays open with the reason when `onRename` fails. */
export function RenameDialog({ name, onRename, onClose }: {
  name: string
  onRename: (name: string) => Promise<void>
  onClose: () => void
}) {
  const [value, setValue] = useState(name)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async () => {
    const next = value.trim()
    if (!next || busy) return
    setBusy(true)
    setError(null)
    try {
      await onRename(next)
      onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not rename it")
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent
        aria-describedby={undefined}
        className="sm:max-w-[520px]"
        bar={
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void submit()
            }}
            className="flex min-w-0 flex-1 items-center gap-3"
          >
            <DialogTitle className="sr-only">Rename {name}</DialogTitle>
            <AppIcon icon={PencilIcon} className="shrink-0 text-(--dim)" />
            <input
              aria-label="New name"
              aria-invalid={Boolean(error)}
              autoFocus
              value={value}
              onChange={(e) => setValue(e.target.value)}
              // The part before the ending is what usually changes
              onFocus={(e) => e.currentTarget.setSelectionRange(0, name.lastIndexOf(".") > 0 ? name.lastIndexOf(".") : name.length)}
              spellCheck={false}
              className="min-w-0 flex-1 bg-transparent text-[16px] text-text-primary outline-none"
            />
            <Button type="submit" size="small" disabled={busy || !value.trim()}>
              {busy ? "Renaming" : "Rename"}
            </Button>
          </form>
        }
      >
        {error && (
          <p role="alert" className="px-5 py-4 text-[13px] text-(--sev-high)">
            {error}
          </p>
        )}
      </DialogContent>
    </Dialog>
  )
}
