"use client"

import { useEffect, useRef, useState } from "react"
import {
  CheckIcon,
  CopyIcon,
  FilePdfIcon,
  MinusIcon,
  PlusIcon,
  RotateCcwIcon,
  TriangleAlertIcon,
} from "@/components/ui/icons"
import { AppIcon } from "@/components/ui/app-icon"
import { Chip } from "@/components/base/badges/chip"
import { Button as BuiButton } from "@/components/base/buttons/button"
import { mediaFileUrl } from "@/lib/media-url"
import { isTauri, readBinaryFileBase64 } from "@/lib/tauri"
import type { PDFDocumentProxy } from "pdfjs-dist"
import { ViewerBarSlot } from "./viewer-bar"

function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 B"
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

function PdfPageCanvas({
  doc,
  pageNumber,
  scale,
}: {
  doc: PDFDocumentProxy
  pageNumber: number
  scale: number
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
    let cancelled = false
    let renderTask: { cancel: () => void; promise: Promise<void> } | null = null

    void doc.getPage(pageNumber).then((page) => {
      if (cancelled || !canvasRef.current) return
      const canvas = canvasRef.current
      const ctx = canvas.getContext("2d")
      if (!ctx) return

      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      const viewport = page.getViewport({ scale })
      canvas.width = Math.floor(viewport.width * dpr)
      canvas.height = Math.floor(viewport.height * dpr)
      canvas.style.width = `${Math.floor(viewport.width)}px`
      canvas.style.height = `${Math.floor(viewport.height)}px`

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      renderTask = page.render({ canvasContext: ctx, canvas, viewport })
      renderTask.promise.catch(() => {
        // Ignore cancellation errors on rapid zoom/unmount
      })
    })

    return () => {
      cancelled = true
      renderTask?.cancel()
    }
  }, [doc, pageNumber, scale])

  return (
    <div className="relative flex flex-col items-center">
      <canvas
        ref={canvasRef}
        className="max-w-full rounded-[6px] border border-(--border-pixel) bg-white shadow-(--shadow-lg)"
      />
      <span className="mt-1.5 font-mono text-[10.5px] tabular-nums text-(--muted)">
        Page {pageNumber}
      </span>
    </div>
  )
}

export function PdfViewer({
  name,
  absolutePath,
  displayPath,
  size,
}: {
  name: string
  absolutePath: string
  displayPath?: string
  size?: number
}) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null)
  const [numPages, setNumPages] = useState(0)
  const [scale, setScale] = useState(1.25)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [copiedPath, setCopiedPath] = useState(false)

  useEffect(() => {
    let cancelled = false
    let loadedDoc: PDFDocumentProxy | null = null
    setLoading(true)
    setError(null)
    setDoc(null)
    setNumPages(0)

    async function loadPdf() {
      try {
        const pdfjs = await import("pdfjs-dist")
        if (!pdfjs.GlobalWorkerOptions.workerSrc) {
          pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs"
        }

        let bytes: Uint8Array
        if (isTauri()) {
          const b64 = await readBinaryFileBase64({ path: absolutePath })
          bytes = base64ToBytes(b64)
        } else {
          const resp = await fetch(mediaFileUrl(absolutePath))
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
          bytes = new Uint8Array(await resp.arrayBuffer())
        }

        if (cancelled) return
        const task = pdfjs.getDocument({ data: bytes })
        const pdf = await task.promise
        if (cancelled) {
          void task.destroy()
          return
        }
        loadedDoc = pdf
        setDoc(pdf)
        setNumPages(pdf.numPages)
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err))
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    void loadPdf()
    return () => {
      cancelled = true
      if (loadedDoc) void loadedDoc.cleanup()
    }
  }, [absolutePath])

  const copyPath = () => {
    void navigator.clipboard.writeText(displayPath ?? absolutePath).then(() => {
      setCopiedPath(true)
      window.setTimeout(() => setCopiedPath(false), 1500)
    })
  }

  const controls = (
    <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
      <div className="flex min-w-0 items-center gap-1.5">
        <Chip variant="caption" color="neutral" className="py-0 text-[10.5px] uppercase">
          PDF
        </Chip>
        {numPages > 0 && (
          <span className="shrink-0 font-mono text-[11px] tabular-nums text-(--muted)">
            {numPages} {numPages === 1 ? "pg" : "pgs"}
          </span>
        )}
        {size !== undefined && (
          <span className="hidden shrink-0 font-mono text-[11px] tabular-nums text-(--muted) sm:inline">
            · {formatBytes(size)}
          </span>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1">
        <BuiButton
          type="button"
          variant="quiet"
          size="xs"
          onClick={() => setScale((s) => Math.max(0.5, Math.round((s - 0.2) * 100) / 100))}
          title="Zoom out"
          aria-label="Zoom out"
        >
          <AppIcon icon={MinusIcon} className="size-3.5" />
        </BuiButton>
        <span className="min-w-[38px] text-center font-mono text-[11px] tabular-nums text-(--cream-dark)">
          {Math.round(scale * 100)}%
        </span>
        <BuiButton
          type="button"
          variant="quiet"
          size="xs"
          onClick={() => setScale((s) => Math.min(3, Math.round((s + 0.2) * 100) / 100))}
          title="Zoom in"
          aria-label="Zoom in"
        >
          <AppIcon icon={PlusIcon} className="size-3.5" />
        </BuiButton>
        {scale !== 1.25 && (
          <BuiButton
            type="button"
            variant="quiet"
            size="xs"
            onClick={() => setScale(1.25)}
            title="Reset zoom"
            aria-label="Reset zoom"
          >
            <AppIcon icon={RotateCcwIcon} className="size-3.5" />
          </BuiButton>
        )}
      </div>
    </div>
  )

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--bg-deep) text-(--cream)">
      <ViewerBarSlot
        fallback={
          <div className="flex h-9.5 shrink-0 items-center justify-between gap-2 border-b border-(--border-pixel) bg-(--bg) px-3">
            <div className="flex min-w-0 items-center gap-2">
              <AppIcon icon={FilePdfIcon} className="size-4 shrink-0 text-primary" />
              <span className="truncate text-[12.5px] font-medium text-(--cream)" title={displayPath ?? absolutePath}>
                {name}
              </span>
            </div>
            {controls}
            <BuiButton variant="secondary" size="xs" onClick={copyPath} title="Copy file path">
              <AppIcon icon={copiedPath ? CheckIcon : CopyIcon} className={copiedPath ? "size-3 text-(--sev-ok)" : "size-3"} />
              {copiedPath ? "Copied" : "Copy path"}
            </BuiButton>
          </div>
        }
      >
        {controls}
      </ViewerBarSlot>

      <div className="min-h-0 flex-1 overflow-auto p-6 scroll-thin">
        {loading ? (
          <p className="py-12 text-center text-[12.5px] text-(--muted)">Rendering PDF…</p>
        ) : error ? (
          <div className="mx-auto flex max-w-lg items-start gap-2 rounded-[10px] border border-(--sev-high)/30 bg-(--sev-high)/10 px-4 py-3 text-[12.5px] text-(--sev-high)">
            <AppIcon icon={TriangleAlertIcon} className="mt-0.5 size-4 shrink-0" />
            <span>Could not render PDF: {error}</span>
          </div>
        ) : doc ? (
          <div className="mx-auto flex flex-col items-center gap-5">
            {Array.from({ length: Math.min(numPages, 60) }, (_, idx) => (
              <PdfPageCanvas key={idx + 1} doc={doc} pageNumber={idx + 1} scale={scale} />
            ))}
            {numPages > 60 && (
              <p className="text-[12px] text-(--muted)">
                Showing first 60 of {numPages} pages.
              </p>
            )}
          </div>
        ) : null}
      </div>
    </div>
  )
}
