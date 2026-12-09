"use client"

import * as React from "react"
import { DownloadIcon, RefreshCwIcon, RotateCcwIcon, CheckIcon } from "@/components/ui/icons"
import { Button } from "@/components/base/buttons/button"
import { SpinnerGlyph } from "@/components/base/spinner/spinner"
import { AppIcon } from "@/components/ui/app-icon"
import { checkForAppUpdate, installAppUpdate, relaunchApp, type AppUpdateInfo } from "@/lib/app-updater"
import { isTauri } from "@/lib/tauri"

type UpdateState = "idle" | "checking" | "available" | "downloading" | "installed" | "current" | "error"

function shortError(message: string): string {
  if (message.includes("endpoints")) return "Updater endpoint missing"
  if (message.includes("public key") || message.includes("pubkey")) return "Updater key missing"
  return message
}

export function UpdateButton() {
  const [canUpdate, setCanUpdate] = React.useState(false)
  const [state, setState] = React.useState<UpdateState>("idle")
  const [update, setUpdate] = React.useState<AppUpdateInfo | null>(null)
  const [progress, setProgress] = React.useState(0)
  const [message, setMessage] = React.useState("Check for updates")

  React.useEffect(() => {
    setCanUpdate(isTauri())
  }, [])

  if (!canUpdate) return null

  async function handleCheck() {
    setState("checking")
    setMessage("Checking for updates")
    setProgress(0)

    try {
      const nextUpdate = await checkForAppUpdate()
      setUpdate(nextUpdate)
      if (!nextUpdate) {
        setState("current")
        setMessage("App is up to date")
        return
      }

      setState("available")
      setMessage(`Update ${nextUpdate.version} available`)
    } catch (err) {
      setState("error")
      setMessage(shortError(err instanceof Error ? err.message : "Update check failed"))
    }
  }

  async function handleInstall() {
    setState("downloading")
    setMessage(update ? `Downloading ${update.version}` : "Downloading update")

    try {
      await installAppUpdate({
        onProgress: (value) => setProgress(value),
      })
      setState("installed")
      setProgress(100)
      setMessage("Restart to finish update")
    } catch (err) {
      setState("error")
      setMessage(shortError(err instanceof Error ? err.message : "Update failed"))
    }
  }

  async function handleRelaunch() {
    try {
      await relaunchApp()
    } catch (err) {
      setState("error")
      setMessage(shortError(err instanceof Error ? err.message : "Restart failed"))
    }
  }

  const disabled = state === "checking" || state === "downloading"
  const action = state === "available" ? handleInstall : state === "installed" ? handleRelaunch : handleCheck
  const icon = state === "available"
    ? DownloadIcon
    : state === "installed"
      ? RotateCcwIcon
      : state === "current"
        ? CheckIcon
        : RefreshCwIcon

  return (
    <div className="relative flex shrink-0 justify-end">
      <Button
        type="button"
        variant="quiet"
        size="xs"
        onClick={action}
        disabled={disabled}
        title={message}
        aria-label={message}
        className="size-7 p-0 border border-transparent bg-transparent text-[var(--muted)] hover:border-[var(--border-pixel)] hover:bg-[var(--bg-raised)] hover:text-[var(--cream)] disabled:cursor-wait disabled:opacity-70 rounded-md"
      >
        {disabled ? <SpinnerGlyph size="xs" /> : <AppIcon icon={icon} className="size-3.5 shrink-0" />}
      </Button>
      {state === "downloading" && (
        <div className="absolute -bottom-1 left-0 right-0 h-0.5 overflow-hidden bg-[var(--border-pixel)]">
          <div
            className="h-full bg-primary transition-all duration-300"
            style={{ width: `${progress}%` }}
          />
        </div>
      )}
    </div>
  )
}
