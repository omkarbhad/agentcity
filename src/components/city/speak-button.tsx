"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { Popover } from "radix-ui"
import { Button } from "@/components/base/buttons/button"
import { MENU_PANEL } from "@/components/base/dropdown/menu-styles"
import { SpinnerGlyph } from "@/components/base/spinner/spinner"
import { CircleStopIcon, SpeakerIcon } from "@/components/ui/icons"
import { openSettings } from "@/lib/open-settings"
import { useSettings } from "@/lib/settings"
import { readAloud, type SpeechSettings } from "@/lib/speech"
import { cx } from "@/utils/cx"

/** One reader: what it is doing, what went wrong, and what starts and stops it. It stops when its place goes away. */
export function useReader() {
  const [state, setState] = useState<"idle" | "loading" | "speaking">("idle")
  const [problem, setProblem] = useState<string | null>(null)
  const quiet = useRef<(() => void) | null>(null)

  const stop = useCallback(() => {
    quiet.current?.()
    quiet.current = null
    setState("idle")
    setProblem(null)
  }, [])

  const start = useCallback((text: string, speech: SpeechSettings) => {
    setProblem(null)
    setState("loading")
    quiet.current = readAloud(text, speech, {
      onStart: () => setState("speaking"),
      onEnd: () => setState("idle"),
      onError: (message) => {
        setState("idle")
        setProblem(message)
      },
    })
  }, [])

  useEffect(() => () => quiet.current?.(), [])
  return { state, problem, start, stop }
}

export function SpeakButton({ text, fileKey }: { text: string; fileKey: string }) {
  const { state, problem, start, stop } = useReader()
  // Another file: what was read is gone
  useEffect(() => stop, [fileKey, stop])

  if (!text.trim()) return null

  const label = state === "idle" ? "Read aloud" : "Stop reading aloud"
  return (
    <Popover.Root open={problem !== null} onOpenChange={(open) => !open && stop()}>
      <Popover.Anchor asChild>
        <Button
          variant="quiet"
          size="xs"
          iconOnly
          leadingIcon={state === "loading" ? undefined : state === "speaking" ? CircleStopIcon : SpeakerIcon}
          onClick={() => (state === "idle" ? start(text, useSettings.getState().speech) : stop())}
          aria-pressed={state !== "idle"}
          aria-busy={state === "loading"}
          title={label}
          aria-label={label}
          className="size-7"
        >
          {state === "loading" && <SpinnerGlyph size="xs" />}
        </Button>
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={6} role="alert" className={cx(MENU_PANEL, "w-[300px] p-4 text-[13px] leading-relaxed outline-none")}>
          <p className="font-medium text-(--cream)">Not read aloud</p>
          <p className="mt-0.5 break-words text-(--muted)">{problem}</p>
          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            {useSettings.getState().speech.source !== "computer" && (
              <Button
                variant="secondary"
                size="xs"
                leadingIcon={SpeakerIcon}
                onClick={() => start(text, { ...useSettings.getState().speech, source: "computer" })}
              >
                Use this computer
              </Button>
            )}
            <Button
              variant="quiet"
              size="xs"
              onClick={() => {
                stop()
                openSettings("ai")
              }}
            >
              Settings
            </Button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
