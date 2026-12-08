"use client"

import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from "react"
import {
  CheckIcon,
  CodeXmlIcon,
  CopyIcon,
  MinusIcon,
  PlusIcon,
  RotateCcwIcon,
  TriangleAlertIcon,
} from "@/components/ui/icons"
import { AppIcon } from "@/components/ui/app-icon"
import { useResolvedTheme } from "@/lib/settings"
import { LIGHT_THEME, THEME, UI_FONT, type Palette } from "@/lib/theme"
import { cn } from "@codecity/ui/lib/utils"

type ResolvedScheme = "light" | "dark"

// Mermaid stores config on a module singleton, so serialize renders to prevent
// concurrent blocks or theme switches from racing each other.
let renderQueue: Promise<void> = Promise.resolve()
let renderCounter = 0
let lastInitializedScheme: ResolvedScheme | null = null

function buildThemeVariables(palette: Palette, scheme: ResolvedScheme) {
  return {
    darkMode: scheme === "dark",
    fontFamily: UI_FONT,
    fontSize: "13px",
    background: "transparent",
    primaryColor: palette.bgCard,
    primaryTextColor: palette.cream,
    primaryBorderColor: palette.borderLight,
    secondaryColor: palette.bgRaised,
    secondaryTextColor: palette.cream,
    secondaryBorderColor: palette.borderLight,
    tertiaryColor: palette.bgDeep,
    tertiaryTextColor: palette.creamDark,
    tertiaryBorderColor: palette.border,
    lineColor: palette.muted,
    textColor: palette.cream,
    mainBkg: palette.bgCard,
    nodeBorder: palette.borderLight,
    clusterBkg: palette.bgDeep,
    clusterBorder: palette.borderLight,
    titleColor: palette.cream,
    edgeLabelBackground: palette.bg,
    actorBkg: palette.bgCard,
    actorBorder: palette.borderLight,
    actorTextColor: palette.cream,
    actorLineColor: palette.muted,
    signalColor: palette.cream,
    signalTextColor: palette.cream,
    labelBoxBkgColor: palette.bgCard,
    labelBoxBorderColor: palette.borderLight,
    labelTextColor: palette.cream,
    noteBkgColor: palette.bgRaised,
    noteTextColor: palette.cream,
    noteBorderColor: palette.borderLight,
    activationBkgColor: palette.bgRaised,
    activationBorderColor: palette.lime,
    pieStrokeColor: palette.bg,
    git0: palette.lime,
    git1: palette.sevLow,
    git2: palette.sevMed,
    git3: palette.sevHigh,
  }
}

function renderMermaidSvg(source: string, scheme: ResolvedScheme): Promise<string> {
  const task = renderQueue.then(async () => {
    const mermaid = (await import("mermaid")).default
    if (lastInitializedScheme !== scheme) {
      const palette = scheme === "light" ? LIGHT_THEME : THEME
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: "strict",
        suppressErrorRendering: true,
        theme: "base",
        themeVariables: buildThemeVariables(palette, scheme),
        flowchart: { htmlLabels: false, curve: "basis" },
        sequence: { useMaxWidth: true },
      })
      lastInitializedScheme = scheme
    }

    const id = `cc-mermaid-${++renderCounter}`
    try {
      const { svg } = await mermaid.render(id, source)
      return svg
    } finally {
      // Mermaid can leave a temporary container in document.body on parse failure.
      document.getElementById(`d${id}`)?.remove()
    }
  })

  renderQueue = task.then(
    () => undefined,
    () => undefined
  )
  return task
}

function clampZoom(value: number) {
  return Math.min(3, Math.max(0.25, Math.round(value * 100) / 100))
}

function cleanMermaidError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  return raw.replace(/^Error:\s*/i, "").trim() || "Failed to render Mermaid diagram."
}

interface MermaidDiagramProps {
  /** Raw Mermaid diagram definition. */
  code: string
  /** "inline" for fenced blocks inside Markdown; "standalone" for .mmd/.mermaid files. */
  variant?: "inline" | "standalone"
  className?: string
}

/**
 * Renders a Mermaid diagram to sanitized SVG, themed to CodeCity's active
 * light/dark palette, with zoom (and pan in standalone mode) plus source fallback.
 */
export function MermaidDiagram({ code, variant = "inline", className }: MermaidDiagramProps) {
  const scheme = useResolvedTheme()
  const trimmed = code.trim()

  const [svg, setSvg] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [rendering, setRendering] = useState(false)
  const [showSource, setShowSource] = useState(false)
  const [copied, setCopied] = useState<"source" | "svg" | null>(null)
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)
  const dragOriginRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (!trimmed) {
      setSvg(null)
      setError(null)
      setRendering(false)
      return
    }

    let cancelled = false
    setRendering(true)
    setError(null)

    renderMermaidSvg(trimmed, scheme)
      .then((rendered) => {
        if (cancelled) return
        setSvg(rendered)
        setError(null)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setSvg(null)
        setError(cleanMermaidError(err))
      })
      .finally(() => {
        if (!cancelled) setRendering(false)
      })

    return () => {
      cancelled = true
    }
  }, [trimmed, scheme])

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    }
  }, [])

  const copyText = useCallback((kind: "source" | "svg", text: string) => {
    void navigator.clipboard.writeText(text)
    setCopied(kind)
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    copyTimerRef.current = setTimeout(() => setCopied(null), 1500)
  }, [])

  const resetView = useCallback(() => {
    setZoom(1)
    setPan({ x: 0, y: 0 })
  }, [])

  const zoomIn = useCallback(() => setZoom((z) => clampZoom(z + 0.2)), [])
  const zoomOut = useCallback(() => setZoom((z) => clampZoom(z - 0.2)), [])

  const stageRef = useRef<HTMLDivElement | null>(null)

  // Non-passive native wheel listener so Ctrl/Cmd+scroll zooms cleanly without passive warning.
  useEffect(() => {
    const el = stageRef.current
    if (!el || variant !== "standalone") return
    const onWheel = (e: globalThis.WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      const delta = e.deltaY < 0 ? 0.12 : -0.12
      setZoom((z) => clampZoom(z + delta))
    }
    el.addEventListener("wheel", onWheel, { passive: false })
    return () => el.removeEventListener("wheel", onWheel)
  }, [variant])

  // Render Mermaid SVG via data URI inside <img> so scripts never execute and
  // diagram <style> rules can never leak into the host Tauri DOM.
  // Replace width="100%" on the root <svg> with explicit viewBox pixel dimensions
  // so <img> always has valid intrinsic sizing inside shrink-to-fit containers.
  const svgDataUrl = useMemo(() => {
    if (!svg) return null
    const vb = svg.match(/viewBox=["'][\d.\-e]+\s+[\d.\-e]+\s+([\d.]+)\s+([\d.]+)["']/i)
    const normalized = vb
      ? svg.replace(/<svg\b([^>]*)>/i, (_full, attrs: string) => {
          const cleaned = attrs
            .replace(/\swidth=["'][^"']*["']/i, "")
            .replace(/\sheight=["'][^"']*["']/i, "")
          return `<svg${cleaned} width="${Math.ceil(Number(vb[1]))}" height="${Math.ceil(Number(vb[2]))}">`
        })
      : svg
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(normalized)}`
  }, [svg])

  const handlePointerDown = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      if (variant !== "standalone" || e.button !== 0) return
      e.currentTarget.setPointerCapture(e.pointerId)
      dragOriginRef.current = { x: e.clientX, y: e.clientY, panX: pan.x, panY: pan.y }
      setDragging(true)
    },
    [variant, pan.x, pan.y]
  )

  const handlePointerMove = useCallback((e: PointerEvent<HTMLDivElement>) => {
    const origin = dragOriginRef.current
    if (!origin) return
    setPan({
      x: origin.panX + (e.clientX - origin.x),
      y: origin.panY + (e.clientY - origin.y),
    })
  }, [])

  const handlePointerUp = useCallback((e: PointerEvent<HTMLDivElement>) => {
    if (!dragOriginRef.current) return
    dragOriginRef.current = null
    setDragging(false)
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
  }, [])

  const controlBtn =
    "flex h-6 min-w-6 items-center justify-center gap-1 rounded-[6px] px-1.5 text-[11.5px] text-(--muted) transition-colors hover:bg-(--bg-raised) hover:text-(--cream)"

  const isTransformed = zoom !== 1 || pan.x !== 0 || pan.y !== 0

  if (variant === "standalone") {
    if (!trimmed) {
      return (
        <div className={cn("flex h-full w-full items-center justify-center p-6 text-[13px] text-(--muted)", className)}>
          Empty Mermaid diagram.
        </div>
      )
    }

    if (error) {
      return (
        <div className={cn("mx-auto max-w-[860px] space-y-4 px-8 py-6", className)}>
          <div className="flex items-start gap-2.5 rounded-[10px] border border-[color-mix(in_srgb,var(--sev-high)_30%,transparent)] bg-[color-mix(in_srgb,var(--sev-high)_10%,transparent)] px-4 py-3 text-[13px] text-(--sev-high)">
            <AppIcon icon={TriangleAlertIcon} className="mt-0.5 size-4 shrink-0" />
            <div className="min-w-0 space-y-1">
              <div className="font-medium">Could not render Mermaid diagram</div>
              <pre className="whitespace-pre-wrap break-words font-mono text-[12px] opacity-90">{error}</pre>
            </div>
          </div>
          <pre className="overflow-x-auto rounded-[10px] border border-(--border-pixel) bg-(--bg-deep) p-4 font-mono text-[12.5px] leading-[1.65] text-(--cream-dark)">
            <code>{code}</code>
          </pre>
        </div>
      )
    }

    return (
      <div className={cn("relative flex h-full w-full flex-col overflow-hidden bg-(--bg-deep)", className)}>
        <div
          ref={stageRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          className={cn(
            "flex min-h-0 flex-1 items-center justify-center overflow-hidden p-8 select-none",
            dragging ? "cursor-grabbing" : "cursor-grab"
          )}
        >
          {rendering && !svgDataUrl ? (
            <span className="text-[13px] text-(--muted)">Rendering diagram…</span>
          ) : svgDataUrl ? (
            <div
              className="origin-center"
              style={{
                transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
                transition: dragging ? "none" : "transform 120ms ease-out",
              }}
            >
              <img src={svgDataUrl} alt="Mermaid diagram" draggable={false} className="block max-h-none max-w-none" />
            </div>
          ) : null}
        </div>

        {/* Floating zoom & copy controls */}
        <div className="absolute right-4 bottom-4 flex items-center gap-0.5 rounded-[10px] border border-(--border-pixel) bg-(--bg-card) p-1 shadow-(--shadow-lg)">
          <button type="button" onClick={zoomOut} title="Zoom out" aria-label="Zoom out" className={controlBtn}>
            <AppIcon icon={MinusIcon} className="size-3.5" />
          </button>
          <span className="min-w-[42px] text-center font-mono text-[11.5px] text-(--cream-dark)">
            {Math.round(zoom * 100)}%
          </span>
          <button type="button" onClick={zoomIn} title="Zoom in" aria-label="Zoom in" className={controlBtn}>
            <AppIcon icon={PlusIcon} className="size-3.5" />
          </button>
          {isTransformed && (
            <button type="button" onClick={resetView} title="Reset view" aria-label="Reset view" className={controlBtn}>
              <AppIcon icon={RotateCcwIcon} className="size-3.5" />
            </button>
          )}
          {svg && (
            <>
              <span className="mx-1 h-4 w-px bg-(--border-pixel)" aria-hidden="true" />
              <button
                type="button"
                onClick={() => copyText("svg", svg)}
                title="Copy SVG"
                aria-label="Copy SVG"
                className={controlBtn}
              >
                <AppIcon icon={copied === "svg" ? CheckIcon : CopyIcon} className="size-3.5" />
                <span>{copied === "svg" ? "Copied" : "SVG"}</span>
              </button>
            </>
          )}
        </div>
      </div>
    )
  }

  // Inline card for ```mermaid blocks inside Markdown
  return (
    <div className={cn("mb-4 overflow-hidden rounded-[10px] border border-(--border-pixel) bg-(--bg-deep)", className)}>
      <div className="flex h-9 items-center justify-between gap-2 border-b border-(--border-pixel) bg-(--bg-card) px-3">
        <span className="text-[11.5px] font-medium tracking-[0.02em] text-(--muted)">Mermaid</span>
        <div className="flex items-center gap-0.5">
          {!showSource && svg && (
            <>
              <button type="button" onClick={zoomOut} title="Zoom out" aria-label="Zoom out" className={controlBtn}>
                <AppIcon icon={MinusIcon} className="size-3.5" />
              </button>
              <span className="min-w-[38px] text-center font-mono text-[11px] text-(--cream-dark)">
                {Math.round(zoom * 100)}%
              </span>
              <button type="button" onClick={zoomIn} title="Zoom in" aria-label="Zoom in" className={controlBtn}>
                <AppIcon icon={PlusIcon} className="size-3.5" />
              </button>
              {zoom !== 1 && (
                <button type="button" onClick={resetView} title="Reset zoom" aria-label="Reset zoom" className={controlBtn}>
                  <AppIcon icon={RotateCcwIcon} className="size-3.5" />
                </button>
              )}
              <span className="mx-1 h-3.5 w-px bg-(--border-pixel)" aria-hidden="true" />
            </>
          )}
          <button
            type="button"
            onClick={() => setShowSource((s) => !s)}
            aria-pressed={showSource}
            title={showSource ? "Show diagram" : "Show source"}
            className={cn(controlBtn, showSource && "bg-(--bg-raised) text-(--cream)")}
          >
            <AppIcon icon={CodeXmlIcon} className="size-3.5" />
            <span>{showSource ? "Chart" : "Source"}</span>
          </button>
          <button
            type="button"
            onClick={() => copyText("source", trimmed)}
            title="Copy Mermaid source"
            aria-label="Copy Mermaid source"
            className={controlBtn}
          >
            <AppIcon icon={copied === "source" ? CheckIcon : CopyIcon} className="size-3.5" />
            <span>{copied === "source" ? "Copied" : "Copy"}</span>
          </button>
        </div>
      </div>

      {showSource ? (
        <pre className="overflow-x-auto p-4 font-mono text-[12.5px] leading-[1.65] text-(--cream-dark)">
          <code>{code}</code>
        </pre>
      ) : error ? (
        <div className="space-y-3 p-4">
          <div className="flex items-start gap-2 rounded-[8px] bg-[color-mix(in_srgb,var(--sev-high)_12%,transparent)] px-3 py-2 text-[12.5px] text-(--sev-high)">
            <AppIcon icon={TriangleAlertIcon} className="mt-0.5 size-3.5 shrink-0" />
            <span className="min-w-0 break-words font-mono text-[12px]">{error}</span>
          </div>
          <pre className="overflow-x-auto rounded-[8px] border border-(--border-pixel) bg-(--bg) p-3 font-mono text-[12px] leading-[1.6] text-(--cream-dark)">
            <code>{code}</code>
          </pre>
        </div>
      ) : !trimmed ? (
        <div className="p-6 text-center text-[12.5px] text-(--muted)">Empty Mermaid diagram.</div>
      ) : rendering && !svg ? (
        <div className="p-6 text-center text-[12.5px] text-(--muted)">Rendering diagram…</div>
      ) : svgDataUrl ? (
        <div className="overflow-x-auto p-4">
          <div
            className="mx-auto flex w-fit origin-top justify-center transition-transform duration-150"
            style={zoom !== 1 ? { transform: `scale(${zoom})`, transformOrigin: "top center" } : undefined}
          >
            <img src={svgDataUrl} alt="Mermaid diagram" draggable={false} className="block h-auto max-w-full" />
          </div>
        </div>
      ) : null}
    </div>
  )
}
