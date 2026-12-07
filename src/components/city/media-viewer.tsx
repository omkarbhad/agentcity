"use client"

import { useRef, useState } from "react"
import { MusicNotes, File as FileGlyph } from "@phosphor-icons/react"
import { MinusIcon, PlusIcon, RotateCcwIcon } from "@/components/ui/icons"
import { AppIcon } from "@/components/ui/app-icon"
import { mediaFileUrl } from "@/lib/media-url"
import { cn } from "@codecity/ui/lib/utils"

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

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
  mime?: string
}

/**
 * Native viewers for Videos, Music/Audio, Images, and Binary metadata cards,
 * streaming directly from Rust over `codecity-media://` with HTTP Range support.
 */
export function MediaViewer({ kind, name, absolutePath, size, mime }: MediaViewerProps) {
  const src = mediaFileUrl(absolutePath)
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null)
  const [duration, setDuration] = useState<number | null>(null)
  const [zoom, setZoom] = useState(1)
  const [checkerboard, setCheckerboard] = useState(false)
  const [rate, setRate] = useState(1)
  const audioRef = useRef<HTMLAudioElement | null>(null)

  if (kind === "video") {
    return (
      <div className="flex h-full w-full flex-col overflow-hidden bg-(--bg-deep)">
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
            className="max-h-full max-w-full rounded-[10px] border border-(--border-pixel) bg-black shadow-(--shadow-lg)"
          />
        </div>
        <div className="flex h-9 shrink-0 items-center justify-between border-t border-(--border-pixel) bg-(--bg) px-4 text-[12px] text-(--muted) tabular-nums">
          <span className="truncate font-medium text-(--cream)">{name}</span>
          <div className="flex items-center gap-3">
            {dims && <span>{dims.w} × {dims.h}</span>}
            {duration !== null && <span>{formatDuration(duration)}</span>}
            {size !== undefined && <span>{formatBytes(size)}</span>}
          </div>
        </div>
      </div>
    )
  }

  if (kind === "audio") {
    const speeds = [0.75, 1, 1.25, 1.5, 2]
    return (
      <div className="flex h-full w-full items-center justify-center bg-(--bg) p-8">
        <div className="w-full max-w-[460px] rounded-[14px] border border-(--border-pixel) bg-(--bg-card) p-6">
          <div className="flex items-center gap-4">
            <div className="flex size-14 shrink-0 items-center justify-center rounded-[12px] border border-(--border-light) bg-(--bg-deep) text-(--md-link)">
              <MusicNotes size={28} weight="duotone" aria-hidden="true" />
            </div>
            <div className="min-w-0 flex-1">
              <h2 className="truncate text-[15px] font-semibold text-(--cream)" title={name}>
                {name}
              </h2>
              <p className="mt-0.5 text-[12px] text-(--muted) tabular-nums">
                {[mime?.replace("audio/", "").toUpperCase(), duration !== null ? formatDuration(duration) : null, size !== undefined ? formatBytes(size) : null]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            </div>
          </div>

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

          <div className="mt-4 flex items-center justify-between border-t border-(--border-pixel) pt-3">
            <span className="text-[11.5px] text-(--muted)">Playback speed</span>
            <div className="flex items-center gap-1">
              {speeds.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => {
                    setRate(s)
                    if (audioRef.current) audioRef.current.playbackRate = s
                  }}
                  className={cn(
                    "h-6 rounded-[6px] px-2 font-mono text-[11px] transition-colors",
                    rate === s
                      ? "bg-(--bg-raised) font-medium text-(--cream)"
                      : "text-(--muted) hover:bg-(--bg-deep) hover:text-(--cream)"
                  )}
                >
                  {s}×
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    )
  }

  if (kind === "image") {
    const ctrl =
      "flex h-6 min-w-6 items-center justify-center gap-1 rounded-[6px] px-1.5 text-[11.5px] text-(--muted) transition-colors hover:bg-(--bg-raised) hover:text-(--cream)"
    return (
      <div className="relative flex h-full w-full flex-col overflow-hidden bg-(--bg-deep)">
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

        <div className="flex h-9 shrink-0 items-center justify-between border-t border-(--border-pixel) bg-(--bg) px-4 text-[12px] text-(--muted) tabular-nums">
          <div className="flex items-center gap-3">
            <span className="truncate font-medium text-(--cream)">{name}</span>
            {dims && <span>{dims.w} × {dims.h}</span>}
            {size !== undefined && <span>{formatBytes(size)}</span>}
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setCheckerboard((c) => !c)}
              aria-pressed={checkerboard}
              className={cn(ctrl, checkerboard && "bg-(--bg-raised) text-(--cream)")}
            >
              Grid
            </button>
            <span className="mx-1 h-3.5 w-px bg-(--border-pixel)" />
            <button type="button" onClick={() => setZoom((z) => Math.max(0.25, Math.round((z - 0.25) * 100) / 100))} aria-label="Zoom out" className={ctrl}>
              <AppIcon icon={MinusIcon} className="size-3.5" />
            </button>
            <span className="min-w-[40px] text-center font-mono text-[11px] text-(--cream-dark)">{Math.round(zoom * 100)}%</span>
            <button type="button" onClick={() => setZoom((z) => Math.min(4, Math.round((z + 0.25) * 100) / 100))} aria-label="Zoom in" className={ctrl}>
              <AppIcon icon={PlusIcon} className="size-3.5" />
            </button>
            {zoom !== 1 && (
              <button type="button" onClick={() => setZoom(1)} aria-label="Reset zoom" className={ctrl}>
                <AppIcon icon={RotateCcwIcon} className="size-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>
    )
  }

  // Binary fallback card
  return (
    <div className="flex h-full w-full items-center justify-center bg-(--bg) p-8">
      <div className="flex max-w-md flex-col items-center rounded-[14px] border border-(--border-pixel) bg-(--bg-card) px-8 py-7 text-center">
        <div className="flex size-12 items-center justify-center rounded-[10px] border border-(--border-light) bg-(--bg-deep) text-(--muted)">
          <FileGlyph size={24} weight="duotone" aria-hidden="true" />
        </div>
        <h2 className="mt-4 text-[14px] font-semibold text-(--cream)">{name}</h2>
        <p className="mt-1 text-[12.5px] text-(--muted) tabular-nums">
          {["Binary file", size !== undefined ? formatBytes(size) : null, mime].filter(Boolean).join(" · ")}
        </p>
        <p className="mt-2 text-[12px] text-(--dim)">
          This file format isn&apos;t plain text and cannot be displayed as source code.
        </p>
      </div>
    </div>
  )
}
