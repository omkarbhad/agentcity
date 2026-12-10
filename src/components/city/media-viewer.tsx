"use client"

import { useRef, useState } from "react"
import { CheckIcon, CopyIcon, FileIcon as FileGlyphIcon, MinusIcon, MusicNotesIcon, PlusIcon, RotateCcwIcon } from "@/components/ui/icons"
import { AppIcon } from "@/components/ui/app-icon"
import { mediaFileUrl } from "@/lib/media-url"
import { cn } from "@codecity/ui/lib/utils"
import { Button } from "@/components/base/buttons/button"
import { HexViewer } from "./hex-viewer"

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
  const [inspectHex, setInspectHex] = useState(false)
  const [checkerboard, setCheckerboard] = useState(false)
  const [rate, setRate] = useState(1)
  const [copiedPath, setCopiedPath] = useState(false)
  const audioRef = useRef<HTMLAudioElement | null>(null)

  const copyPath = () => {
    void navigator.clipboard.writeText(absolutePath).then(() => {
      setCopiedPath(true)
      window.setTimeout(() => setCopiedPath(false), 1500)
    })
  }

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
            <Button
              variant="quiet"
              size="xs"
              onClick={copyPath}
              title="Copy file path"
              aria-label="Copy file path"
              className="px-1.5 text-[11.5px] font-normal text-(--muted) hover:bg-(--bg-raised) hover:text-(--cream)"
            >
              <AppIcon icon={copiedPath ? CheckIcon : CopyIcon} className={copiedPath ? "size-3 text-(--sev-ok)" : "size-3"} />
              <span>{copiedPath ? "Copied" : "Path"}</span>
            </Button>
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
              <AppIcon icon={MusicNotesIcon} size={26} />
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
                <Button
                  key={s}
                  variant={rate === s ? "secondary" : "quiet"}
                  size="xs"
                  onClick={() => {
                    setRate(s)
                    if (audioRef.current) audioRef.current.playbackRate = s
                  }}
                  className={cn(
"text-[11px]",
                    rate === s
                      ? "bg-(--bg-raised) font-medium text-(--cream)"
                      : "font-normal text-(--muted) hover:bg-(--bg-deep) hover:text-(--cream)"
                  )}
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
            <Button
              variant="quiet"
              size="xs"
              onClick={copyPath}
              title="Copy file path"
              aria-label="Copy file path"
              className={cn(ctrl, "font-normal")}
            >
              <AppIcon icon={copiedPath ? CheckIcon : CopyIcon} className={copiedPath ? "size-3 text-(--sev-ok)" : "size-3"} />
              <span>{copiedPath ? "Copied" : "Path"}</span>
            </Button>
            <span className="mx-1 h-3.5 w-px bg-(--border-pixel)" />
            <Button
              variant={checkerboard ? "secondary" : "quiet"}
              size="xs"
              onClick={() => setCheckerboard((c) => !c)}
              aria-pressed={checkerboard}
              className={cn(ctrl, "font-normal", checkerboard && "bg-(--bg-raised) text-(--cream)")}
            >
              Grid
            </Button>
            <span className="mx-1 h-3.5 w-px bg-(--border-pixel)" />
            <Button
              variant="quiet"
              size="xs"
              iconOnly
              leadingIcon={MinusIcon}
              onClick={() => setZoom((z) => Math.max(0.25, Math.round((z - 0.25) * 100) / 100))}
              aria-label="Zoom out"
              className={ctrl}
            />
            <span className="min-w-[40px] text-center text-[11px] text-(--cream-dark)">{Math.round(zoom * 100)}%</span>
            <Button
              variant="quiet"
              size="xs"
              iconOnly
              leadingIcon={PlusIcon}
              onClick={() => setZoom((z) => Math.min(4, Math.round((z + 0.25) * 100) / 100))}
              aria-label="Zoom in"
              className={ctrl}
            />
            {zoom !== 1 && (
              <Button
                variant="quiet"
                size="xs"
                iconOnly
                leadingIcon={RotateCcwIcon}
                onClick={() => setZoom(1)}
                aria-label="Reset zoom"
                className={ctrl}
              />
            )}
          </div>
        </div>
      </div>
    )
  }

  // Binary fallback card (with 1-click Hex + ASCII inspector)
  if (inspectHex) {
    return <HexViewer path={absolutePath} fileName={name} />
  }

  return (
    <div className="flex h-full w-full items-center justify-center bg-(--bg) p-8">
      <div className="flex max-w-md flex-col items-center rounded-[14px] border border-(--border-pixel) bg-(--bg-card) px-8 py-7 text-center">
        <div className="flex size-12 items-center justify-center rounded-[10px] border border-(--border-light) bg-(--bg-deep) text-(--muted)">
          <AppIcon icon={FileGlyphIcon} size={24} />
        </div>
        <h2 className="mt-4 text-[14px] font-semibold text-(--cream)">{name}</h2>
        <p className="mt-1 text-[12.5px] text-(--muted) tabular-nums">
          {["Binary file", size !== undefined ? formatBytes(size) : null, mime].filter(Boolean).join(" · ")}
        </p>
        <p className="mt-2 text-[12px] text-(--dim)">
          This file format isn&apos;t plain text and cannot be displayed as source code.
        </p>
        <div className="mt-4 flex items-center gap-2">
          <Button
            variant="primary"
            size="small"
            onClick={() => setInspectHex(true)}
            className="h-7 px-3 text-[12px]"
          >
            Inspect Hex
          </Button>
          <Button
            variant="secondary"
            size="small"
            onClick={copyPath}
            className="h-7 px-3 text-[12px] font-normal text-(--cream-dark)"
          >
            <AppIcon icon={copiedPath ? CheckIcon : CopyIcon} className={copiedPath ? "size-3.5 text-(--sev-ok)" : "size-3.5"} />
            {copiedPath ? "Path copied" : "Copy path"}
          </Button>
        </div>
      </div>
    </div>
  )
}
