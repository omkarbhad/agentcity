"use client"

import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { CheckIcon, CodeXmlIcon, CopyIcon, ExpandIcon, MinusIcon, PlusIcon, RotateCcwIcon } from "@/components/ui/icons"
import { SpinnerGlyph } from "@/components/base/spinner/spinner"
import { Button } from "@/components/base/buttons/button"
import { CloseButton } from "@/components/base/buttons/close-button"
import { WindowBar, WindowDragArea } from "@/components/window-frame"
import { loadsFromWeb } from "@/lib/answer-safety"
import { useResolvedTheme } from "@/lib/settings"
import { useZoomPan, type Size } from "@/lib/use-zoom-pan"
import { cx } from "@/utils/cx"
import { useKeyLabel } from "@/lib/use-key-label"
import { cleanMermaidError, renderMermaid, safeMermaidSvg } from "./mermaid-render"

const AnswerContext = createContext<{ streaming: boolean } | null>(null)

/** Goes around an answer of the assistant: its diagrams wait quietly while it is written, and never load from the web. */
export function AnswerDiagrams({ streaming, children }: { streaming: boolean; children: ReactNode }) {
  const answer = useMemo(() => ({ streaming }), [streaming])
  return <AnswerContext.Provider value={answer}>{children}</AnswerContext.Provider>
}

const ZOOM_STEP = 1.3
/** The tallest a diagram gets inside a text. */
const INLINE_HEIGHT = 520
const INLINE_PADDING = 24
/** Smaller than this, the text of a diagram cannot be read. */
const READABLE = 0.75

type Zoom = ReturnType<typeof useZoomPan>

/** The diagram on a surface that zooms and moves. */
function Stage({ zoom, html, className, style, onDoubleClick }: {
  zoom: Zoom
  html: string
  className?: string
  style?: React.CSSProperties
  onDoubleClick?: () => void
}) {
  // Kept as one element, so zooming never parses the SVG again
  const drawing = useMemo(() => <div dangerouslySetInnerHTML={{ __html: html }} />, [html])
  return (
    <div
      ref={zoom.stageRef}
      {...zoom.dragProps}
      onDoubleClick={onDoubleClick}
      style={style}
      className={cx("relative touch-none overflow-hidden select-none", zoom.dragging ? "cursor-grabbing" : "cursor-grab", className)}
    >
      <div ref={zoom.contentRef} className="cc-mermaid-svg absolute top-0 left-0 origin-top-left">
        {drawing}
      </div>
    </div>
  )
}

function ZoomButtons({ zoom }: { zoom: Zoom }) {
  return (
    <>
      <Button variant="quiet" size="xs" iconOnly leadingIcon={MinusIcon} onClick={() => zoom.zoomBy(1 / ZOOM_STEP)} title="Zoom out" aria-label="Zoom out" />
      <span className="min-w-[42px] text-center text-[11.5px] tabular-nums text-text-secondary">{zoom.percent}%</span>
      <Button variant="quiet" size="xs" iconOnly leadingIcon={PlusIcon} onClick={() => zoom.zoomBy(ZOOM_STEP)} title="Zoom in" aria-label="Zoom in" />
      <Button
        variant="quiet"
        size="xs"
        iconOnly
        leadingIcon={RotateCcwIcon}
        onClick={() => zoom.fit()}
        title="Show all"
        aria-label="Show all"
        className={zoom.isFit ? "invisible" : undefined}
      />
    </>
  )
}

const Divider = () => <span className="mx-1 h-4 w-px bg-separator-border" aria-hidden="true" />

/** Copies `text` and says so for a moment. */
function CopyTextButton({ text, label, children }: { text: string; label: string; children: string }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef(0)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  return (
    <Button
      variant="quiet"
      size="xs"
      leadingIcon={copied ? CheckIcon : CopyIcon}
      title={label}
      aria-label={label}
      onClick={() =>
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true)
          window.clearTimeout(timer.current)
          timer.current = window.setTimeout(() => setCopied(false), 1500)
        })
      }
    >
      {copied ? "Copied" : children}
    </Button>
  )
}

function SourceButton({ shown, onToggle }: { shown: boolean; onToggle: () => void }) {
  return (
    <Button
      variant="quiet"
      size="xs"
      leadingIcon={CodeXmlIcon}
      onClick={onToggle}
      aria-pressed={shown}
      className={shown ? "bg-(--selected) text-(--cream)" : undefined}
    >
      {shown ? "Diagram" : "Source"}
    </Button>
  )
}

function Source({ code, className }: { code: string; className?: string }) {
  return (
    <pre className={cx("scroll-thin overflow-x-auto font-mono text-[12.5px] leading-[1.65] text-text-secondary", className)}>
      <code>{code}</code>
    </pre>
  )
}

interface Drawing {
  html: string
  size: Size | null
}

/** The whole window for one diagram. */
function FullscreenDiagram({ title, code, drawing, onClose }: { title?: string; code: string; drawing: Drawing; onClose: () => void }) {
  const keyLabel = useKeyLabel()
  const [showSource, setShowSource] = useState(false)
  const zoom = useZoomPan({ size: drawing.size, content: drawing.html, padding: 48, maxFit: 2, scrollPans: true })
  const { zoomBy, fit } = zoom

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const command = e.metaKey || e.ctrlKey
      if (e.key === "Escape") onClose()
      else if (command && (e.key === "=" || e.key === "+")) zoomBy(ZOOM_STEP)
      else if (command && e.key === "-") zoomBy(1 / ZOOM_STEP)
      else if (command && e.key === "0") fit()
      else return
      e.preventDefault()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [onClose, zoomBy, fit])

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title ? `${title}: diagram` : "Diagram"}
      className="fixed inset-0 z-[150] flex flex-col bg-background-primary-default text-text-primary"
    >
      <WindowBar>
        <span className="min-w-0 truncate text-[13px] font-medium text-(--cream)">{title || "Diagram"}</span>
        <span className="hidden shrink-0 pl-2 text-[12px] text-(--dim) sm:inline">{keyLabel("Scroll to move, pinch or ⌘ and scroll to zoom")}</span>
        <WindowDragArea />
        <div className="flex shrink-0 items-center gap-1">
          {!showSource && (
            <>
              <ZoomButtons zoom={zoom} />
              <Divider />
            </>
          )}
          <SourceButton shown={showSource} onToggle={() => setShowSource((shown) => !shown)} />
          <CopyTextButton text={code} label="Copy the source">Copy</CopyTextButton>
          <CopyTextButton text={drawing.html} label="Copy as SVG">SVG</CopyTextButton>
          <Divider />
          <CloseButton size="sm" onClick={onClose} aria-label="Close" title="Close (Esc)" />
        </div>
      </WindowBar>
      {showSource ? (
        <div className="scroll-thin min-h-0 flex-1 overflow-auto p-6">
          <Source code={code} className="glass-pane mx-auto max-w-[900px] rounded-[14px] p-5" />
        </div>
      ) : (
        <Stage zoom={zoom} html={drawing.html} className="min-h-0 flex-1" />
      )}
    </div>,
    document.body,
  )
}

/** The drawing of `code` in the current theme. The last one stays while the next is made. */
function useMermaid(code: string) {
  const scheme = useResolvedTheme()
  const answer = useContext(AnswerContext)
  const streaming = answer?.streaming ?? false
  const blocked = answer !== null && loadsFromWeb(code)
  const [drawing, setDrawing] = useState<Drawing | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setError(null)
    if (!code) return setDrawing(null)
    if (blocked) {
      setDrawing(null)
      return setError("It asks for pictures or styles, which an answer may not load. Its source is still here to read.")
    }
    let cancelled = false
    // Half a diagram often fails, so one that is still being written is tried less often and quietly
    const timer = window.setTimeout(
      () => {
        renderMermaid(code, scheme).then(
          (svg) => !cancelled && setDrawing(safeMermaidSvg(svg)),
          (err: unknown) => {
            if (cancelled || streaming) return
            setDrawing(null)
            setError(cleanMermaidError(err))
          },
        )
      },
      streaming ? 450 : 60,
    )
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [code, scheme, streaming, blocked])

  return { drawing, error }
}

interface MermaidDiagramProps {
  /** Raw Mermaid diagram definition. */
  code: string
  /** "inline" for fenced blocks inside Markdown/Assistant; "standalone" for .mmd/.mermaid files. */
  variant?: "inline" | "standalone"
  title?: string
  className?: string
}

/** A Mermaid diagram in the colours of the app, with zoom, a full window view and its source. */
export function MermaidDiagram({ code: raw, variant = "inline", title, className }: MermaidDiagramProps) {
  const code = raw.trim()
  const standalone = variant === "standalone"
  const { drawing, error } = useMermaid(code)
  const [showSource, setShowSource] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const size = drawing?.size ?? null
  const zoom = useZoomPan({
    size,
    content: drawing?.html ?? null,
    padding: standalone ? 40 : INLINE_PADDING,
    maxFit: standalone ? 1.5 : 1,
    minFit: standalone ? undefined : READABLE,
    scrollPans: standalone,
  })

  const failure = error && (
    <div role="alert" className="text-[13px] leading-relaxed">
      <p className="font-medium text-(--cream)">This diagram has a mistake</p>
      <pre className="mt-1 font-mono text-[12px] break-words whitespace-pre-wrap text-(--muted)">{error}</pre>
    </div>
  )
  const waiting = !code ? (
    "This diagram is empty."
  ) : (
    <span className="flex items-center gap-2">
      <SpinnerGlyph size="sm" /> Drawing the diagram…
    </span>
  )
  const expand = (
    <Button variant="quiet" size="xs" iconOnly leadingIcon={ExpandIcon} onClick={() => setFullscreen(true)} title="Fill the window" aria-label="Fill the window" />
  )
  const overlay = fullscreen && drawing && (
    <FullscreenDiagram title={title} code={code} drawing={drawing} onClose={() => setFullscreen(false)} />
  )

  if (standalone) {
    if (failure) {
      return (
        <div className={cx("mx-auto max-w-[860px] space-y-4 px-8 py-6", className)}>
          {failure}
          <Source code={raw} className="glass-pane rounded-[14px] p-4" />
        </div>
      )
    }
    return (
      <div className={cx("relative flex h-full w-full flex-col overflow-hidden", className)}>
        {overlay}
        {drawing ? (
          <Stage zoom={zoom} html={drawing.html} className="min-h-0 flex-1" />
        ) : (
          <div className="flex flex-1 items-center justify-center text-[13px] text-(--muted)">{waiting}</div>
        )}
        {drawing && (
          <div className="glass-float absolute right-4 bottom-4 flex items-center gap-0.5 rounded-full p-1">
            <ZoomButtons zoom={zoom} />
            <Divider />
            {expand}
            <CopyTextButton text={drawing.html} label="Copy as SVG">SVG</CopyTextButton>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className={cx("glass-pane mb-4 overflow-hidden rounded-[18px]", className)}>
      {overlay}
      <div className="flex h-10 items-center justify-between gap-2 pr-1.5 pl-4">
        <span className="truncate text-[12px] text-(--muted)">{title || "Diagram"}</span>
        <div className="flex shrink-0 items-center gap-0.5">
          {drawing && !showSource && (
            <>
              <ZoomButtons zoom={zoom} />
              {expand}
              <Divider />
            </>
          )}
          <SourceButton shown={showSource} onToggle={() => setShowSource((shown) => !shown)} />
          <CopyTextButton text={code} label="Copy the source">Copy</CopyTextButton>
        </div>
      </div>
      {showSource ? (
        <Source code={raw} className="p-4" />
      ) : failure ? (
        <div className="space-y-3 px-4 pb-4">
          {failure}
          <Source code={raw} />
        </div>
      ) : drawing ? (
        <Stage
          zoom={zoom}
          html={drawing.html}
          onDoubleClick={() => setFullscreen(true)}
          style={
            size
              ? {
                  // As tall as the diagram needs at this width, and never taller than it is
                  aspectRatio: `${size.width + 2 * INLINE_PADDING} / ${size.height + 2 * INLINE_PADDING}`,
                  maxHeight: Math.min(INLINE_HEIGHT, size.height + 2 * INLINE_PADDING),
                  minHeight: 96,
                }
              : { height: INLINE_HEIGHT }
          }
          className="w-full"
        />
      ) : (
        <div className="flex items-center justify-center p-6 text-[13px] text-(--muted)">{waiting}</div>
      )}
    </div>
  )
}
