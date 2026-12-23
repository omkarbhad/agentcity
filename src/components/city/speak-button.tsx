"use client"

import { useCallback, useEffect, useState } from "react"
import { CircleStopIcon, SpeakerIcon } from "@/components/ui/icons"
import { Button } from "@/components/base/buttons/button"

function cleanForSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " code block. ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_~>#]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 12_000)
}

export function SpeakButton({ text, fileKey }: { text: string; fileKey: string }) {
  const [speaking, setSpeaking] = useState(false)
  const supported = typeof window !== "undefined" && "speechSynthesis" in window

  const stop = useCallback(() => {
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel()
    }
    setSpeaking(false)
  }, [])

  // Stop speaking if the user switches files or unmounts
  useEffect(() => {
    stop()
    return stop
  }, [fileKey, stop])

  const toggle = useCallback(() => {
    if (!supported) return
    if (speaking) {
      stop()
      return
    }
    const clean = cleanForSpeech(text)
    if (!clean) return
    window.speechSynthesis.cancel()
    const utter = new SpeechSynthesisUtterance(clean)
    utter.rate = 1.02
    utter.onend = () => setSpeaking(false)
    utter.onerror = () => setSpeaking(false)
    setSpeaking(true)
    window.speechSynthesis.speak(utter)
  }, [supported, speaking, stop, text])

  if (!supported || !text.trim()) return null

  const label = speaking ? "Stop reading aloud" : "Read aloud"
  return (
    <Button
      variant="quiet"
      size="xs"
      iconOnly
      leadingIcon={speaking ? CircleStopIcon : SpeakerIcon}
      onClick={toggle}
      aria-pressed={speaking}
      title={label}
      aria-label={label}
      className="size-7"
    />
  )
}
