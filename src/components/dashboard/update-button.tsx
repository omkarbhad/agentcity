"use client"

import * as React from "react"
import { DownloadIcon, RefreshCwIcon, RotateCcwIcon, CheckIcon } from "@/components/ui/icons"
import { Button } from "@/components/base/buttons/button"
import { SpinnerGlyph } from "@/components/base/spinner/spinner"
import { checkForAppUpdate, installAppUpdate, relaunchApp, type AppUpdateInfo } from "@/lib/app-updater"
import { isTauri } from "@/lib/tauri"

type UpdateState = "idle" | "checking" | "available" | "downloading" | "installed" | "current" | "error"

function shortError(message: string): string {
  if (message.includes("endpoints")) return "Updater endpoint missing"
  if (message.includes("public key") || message.includes("pubkey")) return "Updater key missing"
  return message
}

const Busy = () => <SpinnerGlyph size="xs" />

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
    <Button
      variant="quiet"
      size="small"
      iconOnly
      onClick={action}
      disabled={disabled}
      leadingIcon={disabled ? Busy : icon}
      title={state === "downloading" && progress > 0 ? `${message}, ${Math.round(progress)}%` : message}
      aria-label={message}
      className={state === "available" || state === "installed" ? "text-(--cream)" : undefined}
    />
  )
}
