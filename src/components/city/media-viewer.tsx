"use client"

import { useRef, useState } from "react"
import { Counter } from "@/components/base/badges/counter"
import { Button } from "@/components/base/buttons/button"
import { EmptyState } from "@/components/ui/empty-state"
import { MinusIcon, PlusIcon } from "@/components/ui/icons"
import { formatBytes } from "@/lib/format-bytes"
import { mediaFileUrl } from "@/lib/media-url"
import { HexViewer } from "./hex-viewer"
import { ViewerToolbar } from "./viewer-bar"

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00"
  const m = Math.floor(seconds / 60)
  const s = Math.floor(seconds % 60)
  return `${m}:${s.toString().padStart(2, "0")}`
}

export interface MediaViewerProps {
  kind: "video" | "audio" | "image" | "binary"
  name: string
  absolutePath: string
  size?: number
}

/**
 * Shows pictures, plays video and sound, and offers the bytes of anything else,
 * streaming directly from Rust over `codecity-media://` with HTTP Range support.
 */
export function MediaViewer({ kind, name, absolutePath, size }: MediaViewerProps) {
  const src = mediaFileUrl(absolutePath)
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null)
  const [duration, setDuration] = useState<number | null>(null)
  const [zoom, setZoom] = useState(1)
  const [inspectHex, setInspectHex] = useState(false)
  const [checkerboard, setCheckerboard] = useState(false)
  const [rate, setRate] = useState(1)
  const audioRef = useRef<HTMLAudioElement | null>(null)

  const facts = (
    <>
      {dims && <Counter>{dims.w} × {dims.h}</Counter>}
      {duration !== null && <Counter>{formatDuration(duration)}</Counter>}
      {size !== undefined && <Counter>{formatBytes(size)}</Counter>}
    </>
  )

  if (kind === "video") {
    return (
      <div className="flex h-full w-full flex-col overflow-hidden">
        <ViewerToolbar>{facts}</ViewerToolbar>
        <div className="flex min-h-0 flex-1 items-center justify-center p-6">
          <video
            key={src}
            src={src}
            controls
            playsInline
            preload="metadata"
            onLoadedMetadata={(e) => {
              const el = e.currentTarget
              if (el.videoWidth && el.videoHeight) setDims({ w: el.videoWidth, h: el.videoHeight })
              if (Number.isFinite(el.duration)) setDuration(el.duration)
            }}
            className="max-h-full max-w-full rounded-[10px] bg-black"
          />
        </div>
      </div>
    )
  }

  if (kind === "audio") {
    const speeds = [0.75, 1, 1.25, 1.5, 2]
    return (
      <div className="flex h-full w-full items-center justify-center p-8">
        <div className="w-full max-w-[460px]">
          <h2 className="truncate text-[17px] font-medium text-(--cream)" title={name}>
            {name}
          </h2>
          <p className="mt-1 flex gap-4 text-[13px] tabular-nums text-(--muted)">
            {duration !== null && <span>{formatDuration(duration)}</span>}
            {size !== undefined && <span>{formatBytes(size)}</span>}
          </p>

          <audio
            ref={audioRef}
            key={src}
            src={src}
            controls
            preload="metadata"
            onLoadedMetadata={(e) => {
              if (Number.isFinite(e.currentTarget.duration)) setDuration(e.currentTarget.duration)
            }}
            className="mt-5 w-full"
          />

          <div className="mt-4 flex items-center justify-between">
            <span className="text-[13px] text-(--muted)">Playback speed</span>
            <div className="flex items-center gap-1">
              {speeds.map((s) => (
                <Button
                  key={s}
                  variant="quiet"
                  size="xs"
                  aria-pressed={rate === s}
                  onClick={() => {
                    setRate(s)
                    if (audioRef.current) audioRef.current.playbackRate = s
                  }}
                >
                  {s}×
                </Button>
              ))}
            </div>
          </div>
        </div>
      </div>
    )
  }

  if (kind === "image") {
    return (
      <div className="flex h-full w-full flex-col overflow-hidden">
        <ViewerToolbar>
          {facts}
          <span className="flex-1" />
          <Button
            variant="quiet"
            size="xs"
            onClick={() => setCheckerboard((c) => !c)}
            aria-pressed={checkerboard}
            title="Show transparent parts as a grid"
          >
            Grid
          </Button>
          <Button
            variant="quiet"
            size="xs"
            iconOnly
            leadingIcon={MinusIcon}
            onClick={() => setZoom((z) => Math.max(0.25, Math.round((z - 0.25) * 100) / 100))}
            title="Zoom out"
            aria-label="Zoom out"
          />
          <Button
            variant="quiet"
            size="xs"
            onClick={() => setZoom(1)}
            title="Back to 100%"
            className="min-w-13 tabular-nums"
          >
            {Math.round(zoom * 100)}%
          </Button>
          <Button
            variant="quiet"
            size="xs"
            iconOnly
            leadingIcon={PlusIcon}
            onClick={() => setZoom((z) => Math.min(4, Math.round((z + 0.25) * 100) / 100))}
            title="Zoom in"
            aria-label="Zoom in"
          />
        </ViewerToolbar>
        <div
          className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-8 scroll-thin"
          style={
            checkerboard
              ? {
                  backgroundImage:
                    "linear-gradient(45deg, var(--bg-card) 25%, transparent 25%), linear-gradient(-45deg, var(--bg-card) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, var(--bg-card) 75%), linear-gradient(-45deg, transparent 75%, var(--bg-card) 75%)",
                  backgroundSize: "16px 16px",
                  backgroundPosition: "0 0, 0 8px, 8px -8px, -8px 0px",
                }
              : undefined
          }
        >
          <img
            key={src}
            src={src}
            alt={name}
            onLoad={(e) => setDims({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
            style={{ transform: `scale(${zoom})`, transformOrigin: "center" }}
            className="max-h-full max-w-full rounded-[6px] transition-transform duration-150"
          />
        </div>

      </div>
    )
  }

  if (inspectHex) {
    return <HexViewer path={absolutePath} fileName={name} />
  }

  return (
    <div className="flex h-full w-full items-center justify-center p-8">
      <EmptyState
        title={name}
        description={`This is not text, so there is nothing to read here.${size !== undefined ? ` It is ${formatBytes(size)}.` : ""}`}
        action={
          <Button variant="secondary" size="small" onClick={() => setInspectHex(true)}>
            Show its bytes
          </Button>
        }
      />
    </div>
  )
}
