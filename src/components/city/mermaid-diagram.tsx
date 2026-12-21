"use client"

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from "react"
import { createPortal } from "react-dom"
import {
  CheckIcon,
  CodeXmlIcon,
  CopyIcon,
  ExpandIcon,
  MinusIcon,
  PlusIcon,
  RotateCcwIcon,
  TriangleAlertIcon,
} from "@/components/ui/icons"
import { AppIcon } from "@/components/ui/app-icon"
import { AgentThinking } from "@/components/application/agent-thinking/agent-thinking"
import { Button } from "@/components/base/buttons/button"
import { CloseButton } from "@/components/base/buttons/close-button"
import { useReserveTrafficLights } from "@/components/window-frame"
import { useResolvedTheme } from "@/lib/settings"
import { UI_FONT } from "@/lib/theme"
import { cx } from "@/utils/cx"

const MermaidStreamingContext = createContext(false)

/** Wrap streaming Assistant replies so Mermaid diagrams show a calm generating state instead of parse errors mid-stream. */
export function MermaidStreamingProvider({ streaming, children }: { streaming: boolean; children: ReactNode }) {
  return <MermaidStreamingContext.Provider value={streaming}>{children}</MermaidStreamingContext.Provider>
}

type ResolvedScheme = "light" | "dark"

// Mermaid stores config on a module singleton, so serialize renders to prevent
// concurrent blocks or theme switches from racing each other.
let renderQueue: Promise<void> = Promise.resolve()
let renderCounter = 0
let lastInitializedScheme: ResolvedScheme | null = null

const MERMAID_PALETTE = {
  dark: {
    canvas: "#121212",
    surface: "#171717",
    elevated: "#262626",
    border: "#262626",
    borderLight: "#404040",
    text: "#fafafa",
    textSecondary: "#d4d4d4",
    textMuted: "#a3a3a3",
    accent: "#3392ff",
    git1: "#22c55e",
    git2: "#f97316",
    git3: "#f43f5e",
  },
  light: {
    canvas: "#ffffff",
    surface: "#f7f7f7",
    elevated: "#ebebeb",
    border: "#ebebeb",
    borderLight: "#d4d4d4",
    text: "#0a0a0a",
    textSecondary: "#525252",
    textMuted: "#737373",
    accent: "#2b7fff",
    git1: "#16a34a",
    git2: "#ea580c",
    git3: "#e11d48",
  },
} as const

function buildThemeVariables(scheme: ResolvedScheme) {
  const isDark = scheme === "dark"
  const p = isDark ? MERMAID_PALETTE.dark : MERMAID_PALETTE.light
  const nodeFill = isDark ? p.elevated : p.canvas
  const secondaryFill = isDark ? p.surface : p.elevated
  const clusterFill = isDark ? p.canvas : p.surface

  return {
    darkMode: isDark,
    fontFamily: UI_FONT,
    fontSize: "13px",
    background: "transparent",
    primaryColor: nodeFill,
    primaryTextColor: p.text,
    primaryBorderColor: p.borderLight,
    secondaryColor: secondaryFill,
    secondaryTextColor: p.text,
    secondaryBorderColor: p.borderLight,
    tertiaryColor: clusterFill,
    tertiaryTextColor: p.textSecondary,
    tertiaryBorderColor: p.border,
    lineColor: p.textMuted,
    textColor: p.text,
    mainBkg: nodeFill,
    nodeBorder: p.borderLight,
    clusterBkg: clusterFill,
    clusterBorder: p.borderLight,
    titleColor: p.text,
    edgeLabelBackground: p.canvas,
    actorBkg: nodeFill,
    actorBorder: p.borderLight,
    actorTextColor: p.text,
    actorLineColor: p.textMuted,
    signalColor: p.text,
    signalTextColor: p.text,
    labelBoxBkgColor: nodeFill,
    labelBoxBorderColor: p.borderLight,
    labelTextColor: p.text,
    noteBkgColor: secondaryFill,
    noteTextColor: p.text,
    noteBorderColor: p.borderLight,
    activationBkgColor: secondaryFill,
    activationBorderColor: p.accent,
    pieStrokeColor: p.canvas,
    git0: p.accent,
    git1: p.git1,
    git2: p.git2,
    git3: p.git3,
  }
}

/**
 * Clean up common LLM/JSON formatting artifacts in Mermaid definitions:
 * - Markdown fences (```mermaid ... ```)
 * - Escaped literal `\n` / `\t` when passed through JSON strings
 * - Smart quotes and `<br/>` tags inside labels
 */
function normalizeMermaidCode(raw: string): string {
  let s = raw.trim()
  // Strip wrapping fenced code block if an LLM included one
  s = s.replace(/^```(?:mermaid|mmd)?\s*\n?/i, "").replace(/\n?```\s*$/, "").trim()
  // Unescape literal \n when there are no real newlines (common in OpenUI/JSON tool strings)
  if (!s.includes("\n") && s.includes("\\n")) {
    s = s.replace(/\\n/g, "\n").replace(/\\t/g, "  ")
  }
  // Replace curly quotes with straight quotes
  s = s.replace(/[\u201C\u201D]/g, '"').replace(/[\u2018\u2019]/g, "'")
  // Convert HTML <br> tags to Mermaid newlines when htmlLabels is disabled
  s = s.replace(/<br\s*\/?>/gi, "\n")
  return s.trim()
}

/**
 * Fallback sanitizer run ONLY when the first Mermaid parse fails:
 * quotes unquoted node labels like `A[src/lib/tauri.ts (RPC)]` -> `A["src/lib/tauri.ts (RPC)"]`
 * and `subgraph Foo (Bar)` -> `subgraph "Foo (Bar)"`.
 */
function sanitizeMermaidFallback(src: string): string {
  return src
    .split("\n")
    .map((line) => {
      // Quote square-bracket node labels containing special chars like (, ), /, :, &, <, >
      let next = line.replace(
        /\b([A-Za-z0-9_-]+)\[([^\]"\n]+)\]/g,
        (full, id: string, label: string) => {
          if (/[()/:&<>@,]/.test(label)) {
            const safe = label.replace(/"/g, "'")
            return `${id}["${safe}"]`
          }
          return full
        }
      )
      // Quote edge labels containing special chars: -->|foo (bar)| -> -->|"foo (bar)"|
      next = next.replace(/\|([^|"\n]+)\|/g, (full, label: string) => {
        if (/[()/:&<>]/.test(label)) {
          return `|"${label.replace(/"/g, "'")}"|`
        }
        return full
      })
      return next
    })
    .join("\n")
}

function renderMermaidSvg(source: string, scheme: ResolvedScheme): Promise<string> {
  const task = renderQueue.then(async () => {
    const mermaid = (await import("mermaid")).default
    if (lastInitializedScheme !== scheme) {
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: "strict",
        suppressErrorRendering: true,
        theme: "base",
        themeVariables: buildThemeVariables(scheme),
        flowchart: { htmlLabels: false, curve: "basis" },
        sequence: { useMaxWidth: true },
      })
      lastInitializedScheme = scheme
    }

    const attempt = async (code: string) => {
      const id = `cc-mermaid-${++renderCounter}`
      try {
        const { svg } = await mermaid.render(id, code)
        return svg
      } finally {
        document.getElementById(`d${id}`)?.remove()
      }
    }

    const normalized = normalizeMermaidCode(source)
    try {
      return await attempt(normalized)
    } catch (firstErr) {
      const sanitized = sanitizeMermaidFallback(normalized)
      if (sanitized !== normalized) {
        try {
          return await attempt(sanitized)
        } catch {
          // fall through to original error
        }
      }
      throw firstErr
    }
  })

  renderQueue = task.then(
    () => undefined,
    () => undefined
  )
  return task
}

function clampZoom(value: number) {
  return Math.min(4, Math.max(0.25, Math.round(value * 100) / 100))
}

function cleanMermaidError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  return raw.replace(/^Error:\s*/i, "").trim() || "Failed to render Mermaid diagram."
}

interface SvgDimensions {
  width: number
  height: number
}

function parseSvgDimensions(root: Element): SvgDimensions | null {
  const vb = root.getAttribute("viewBox")
  if (vb) {
    const parts = vb.trim().split(/[\s,]+/).map(Number)
    if (parts.length === 4 && Number.isFinite(parts[2]) && Number.isFinite(parts[3]) && parts[2] > 0 && parts[3] > 0) {
      return { width: parts[2], height: parts[3] }
    }
  }
  const w = parseFloat(root.getAttribute("width") ?? "")
  const h = parseFloat(root.getAttribute("height") ?? "")
  if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
    return { width: w, height: h }
  }
  return null
}

function sanitizeMermaidSvg(svg: string | null): { html: string; dims: SvgDimensions | null } | null {
  if (!svg) return null
  if (typeof window === "undefined") return { html: svg, dims: null }
  try {
    const parser = new DOMParser()
    const doc = parser.parseFromString(svg, "image/svg+xml")
    const root = doc.documentElement
    if (!root || root.tagName.toLowerCase() !== "svg") {
      const htmlDoc = parser.parseFromString(svg, "text/html")
      const svgEl = htmlDoc.querySelector("svg")
      if (!svgEl) return null
      stripUnsafeNodes(svgEl)
      const dims = parseSvgDimensions(svgEl)
      if (dims) {
        svgEl.setAttribute("width", String(Math.round(dims.width)))
        svgEl.setAttribute("height", String(Math.round(dims.height)))
      }
      svgEl.style.maxWidth = "100%"
      svgEl.style.height = "auto"
      svgEl.style.display = "block"
      return { html: svgEl.outerHTML, dims }
    }
    stripUnsafeNodes(root)
    const dims = parseSvgDimensions(root)
    if (dims) {
      // Replace Mermaid's `width="100%"` with explicit intrinsic dimensions so
      // flex-centered containers never collapse the SVG to 300px.
      root.setAttribute("width", String(Math.round(dims.width)))
      root.setAttribute("height", String(Math.round(dims.height)))
    }
    root.setAttribute("style", "max-width: 100%; height: auto; display: block;")
    return { html: new XMLSerializer().serializeToString(root), dims }
  } catch {
    return { html: svg.replace(/<script[\s\S]*?<\/script>/gi, ""), dims: null }
  }
}

/**
 * Produces a crisp vector-scaled SVG string at explicit pixel dimensions so
 * WebKit/WKWebView re-rasterizes vector paths at full Retina sharpness instead
 * of stretching a blurry 1× bitmap via CSS `transform: scale()`.
 */
function scaleMermaidSvg(safeHtml: string, dims: SvgDimensions | null, zoom: number): string {
  if (!dims || typeof window === "undefined") return safeHtml
  const w = Math.max(40, Math.round(dims.width * zoom))
  const h = Math.max(40, Math.round(dims.height * zoom))
  return safeHtml
    .replace(/\bwidth="[^"]*"/, `width="${w}"`)
    .replace(/\bheight="[^"]*"/, `height="${h}"`)
    .replace(/\bstyle="[^"]*"/, `style="width: ${w}px; height: ${h}px; max-width: none; display: block;"`)
}

function stripUnsafeNodes(root: Element) {
  root.querySelectorAll("script, iframe, object, embed").forEach((el) => el.remove())
  const all = [root, ...Array.from(root.querySelectorAll("*"))]
  for (const el of all) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase()
      const val = attr.value.trim().toLowerCase()
      if (name.startsWith("on") || ((name === "href" || name === "xlink:href") && val.startsWith("javascript:"))) {
        el.removeAttribute(attr.name)
      }
    }
  }
}

interface MermaidDiagramProps {
  /** Raw Mermaid diagram definition. */
  code: string
  /** "inline" for fenced blocks inside Markdown/Assistant; "standalone" for .mmd/.mermaid files. */
  variant?: "inline" | "standalone"
  title?: string
  className?: string
}

/** Interactive fullscreen pan/zoom modal for inspecting large Mermaid diagrams. */
function MermaidFullscreenModal({
  title,
  code,
  svg,
  safeSvg,
  svgDims,
  onClose,
}: {
  title?: string
  code: string
  svg: string
  safeSvg: string
  svgDims: SvgDimensions | null
  onClose: () => void
}) {
  const reserveLights = useReserveTrafficLights()
  const [zoom, setZoom] = useState(1)
  const [fitZoom, setFitZoom] = useState(1)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)
  const [showSource, setShowSource] = useState(false)
  const [copied, setCopied] = useState<"source" | "svg" | null>(null)
  const dragOriginRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const didAutoFitRef = useRef(false)

  // Compute crisp fit-to-viewport zoom on open so large diagrams fill the canvas legibly.
  useEffect(() => {
    const el = stageRef.current
    if (!el || !svgDims || showSource) return
    const computeFit = () => {
      const rect = el.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      const pad = 72
      const nextFit = clampZoom(
        Math.min((rect.width - pad) / svgDims.width, (rect.height - pad) / svgDims.height, 2.2)
      )
      setFitZoom(nextFit)
      if (!didAutoFitRef.current) {
        didAutoFitRef.current = true
        setZoom(nextFit)
        setPan({ x: 0, y: 0 })
      }
    }
    computeFit()
    const observer = new ResizeObserver(computeFit)
    observer.observe(el)
    return () => observer.disconnect()
  }, [svgDims, showSource])

  const resetToFit = useCallback(() => {
    setZoom(fitZoom)
    setPan({ x: 0, y: 0 })
  }, [fitZoom])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose()
      else if ((e.metaKey || e.ctrlKey) && (e.key === "=" || e.key === "+")) {
        e.preventDefault()
        setZoom((z) => clampZoom(z + 0.2))
      } else if ((e.metaKey || e.ctrlKey) && e.key === "-") {
        e.preventDefault()
        setZoom((z) => clampZoom(z - 0.2))
      } else if ((e.metaKey || e.ctrlKey) && e.key === "0") {
        e.preventDefault()
        resetToFit()
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [onClose, resetToFit])

  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const onWheel = (e: globalThis.WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      const delta = e.deltaY < 0 ? 0.14 : -0.14
      setZoom((z) => clampZoom(z + delta))
    }
    el.addEventListener("wheel", onWheel, { passive: false })
    return () => el.removeEventListener("wheel", onWheel)
  }, [])

  const copy = (kind: "source" | "svg", text: string) => {
    void navigator.clipboard.writeText(text)
    setCopied(kind)
    window.setTimeout(() => setCopied(null), 1500)
  }

  const isTransformed = Math.abs(zoom - fitZoom) > 0.02 || pan.x !== 0 || pan.y !== 0
  const crispSvg = useMemo(() => scaleMermaidSvg(safeSvg, svgDims, zoom), [safeSvg, svgDims, zoom])

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title ? `${title} — Mermaid fullscreen` : "Mermaid fullscreen viewer"}
      className="fixed inset-0 z-[150] flex flex-col bg-background-primary-default text-text-primary"
    >
      {/* Top toolbar — respects macOS traffic lights and window drag region */}
      <header
        data-tauri-drag-region
        className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-separator-border bg-background-secondary-default pr-3"
        style={{ paddingLeft: reserveLights ? 84 : 16 }}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="truncate text-[13px] font-semibold text-text-primary">
            {title || "Mermaid Diagram"}
          </span>
          <span className="hidden text-[11.5px] text-text-tertiary sm:inline">
            Drag to pan · ⌘+scroll to zoom · Esc to close
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {!showSource && (
            <>
              <Button
                variant="quiet"
                size="xs"
                iconOnly
                leadingIcon={MinusIcon}
                onClick={() => setZoom((z) => clampZoom(z - 0.2))}
                title="Zoom out"
                aria-label="Zoom out"
              />
              <span className="min-w-[44px] text-center text-[11.5px] tabular-nums text-text-secondary">
                {Math.round(zoom * 100)}%
              </span>
              <Button
                variant="quiet"
                size="xs"
                iconOnly
                leadingIcon={PlusIcon}
                onClick={() => setZoom((z) => clampZoom(z + 0.2))}
                title="Zoom in"
                aria-label="Zoom in"
              />
              {isTransformed && (
                <Button
                  variant="quiet"
                  size="xs"
                  iconOnly
                  leadingIcon={RotateCcwIcon}
                  onClick={resetToFit}
                  title="Fit to screen (⌘0)"
                  aria-label="Fit to screen"
                />
              )}
              <span className="mx-1 h-4 w-px bg-separator-border" aria-hidden="true" />
            </>
          )}
          <Button
            variant="quiet"
            size="xs"
            leadingIcon={CodeXmlIcon}
            onClick={() => setShowSource((v) => !v)}
            aria-pressed={showSource}
            className={showSource ? "bg-background-tertiary-default text-text-primary" : undefined}
          >
            {showSource ? "Chart" : "Source"}
          </Button>
          <Button
            variant="quiet"
            size="xs"
            leadingIcon={copied === "source" ? CheckIcon : CopyIcon}
            onClick={() => copy("source", code)}
            className={copied === "source" ? "text-(--sev-ok)" : undefined}
          >
            {copied === "source" ? "Copied" : "Copy"}
          </Button>
          <Button
            variant="quiet"
            size="xs"
            leadingIcon={copied === "svg" ? CheckIcon : CopyIcon}
            onClick={() => copy("svg", svg)}
            className={copied === "svg" ? "text-(--sev-ok)" : undefined}
          >
            {copied === "svg" ? "Copied" : "SVG"}
          </Button>
          <span className="mx-1 h-4 w-px bg-separator-border" aria-hidden="true" />
          <CloseButton
            size="sm"
            onClick={onClose}
            aria-label="Close fullscreen"
            title="Close (Esc)"
          />
        </div>
      </header>

      {/* Canvas or source */}
      {showSource ? (
        <div className="min-h-0 flex-1 overflow-auto p-6 scroll-thin">
          <pre className="mx-auto max-w-[900px] overflow-x-auto rounded-[12px] border border-separator-border bg-background-secondary-default p-5 font-mono text-[13px] leading-[1.65] text-text-secondary">
            <code>{code}</code>
          </pre>
        </div>
      ) : (
        <div
          ref={stageRef}
          onPointerDown={(e) => {
            if (e.button !== 0) return
            e.currentTarget.setPointerCapture(e.pointerId)
            dragOriginRef.current = { x: e.clientX, y: e.clientY, panX: pan.x, panY: pan.y }
            setDragging(true)
          }}
          onPointerMove={(e) => {
            const origin = dragOriginRef.current
            if (!origin) return
            setPan({
              x: origin.panX + (e.clientX - origin.x),
              y: origin.panY + (e.clientY - origin.y),
            })
          }}
          onPointerUp={(e) => {
            if (!dragOriginRef.current) return
            dragOriginRef.current = null
            setDragging(false)
            if (e.currentTarget.hasPointerCapture(e.pointerId)) {
              e.currentTarget.releasePointerCapture(e.pointerId)
            }
          }}
          onPointerCancel={(e) => {
            dragOriginRef.current = null
            setDragging(false)
            if (e.currentTarget.hasPointerCapture(e.pointerId)) {
              e.currentTarget.releasePointerCapture(e.pointerId)
            }
          }}
          className={cx(
            "flex min-h-0 flex-1 items-center justify-center overflow-hidden p-10 select-none",
            dragging ? "cursor-grabbing" : "cursor-grab"
          )}
        >
          <div
            className="shrink-0"
            style={{
              transform: `translate(${Math.round(pan.x)}px, ${Math.round(pan.y)}px)`,
              transition: dragging ? "none" : "transform 80ms ease-out",
            }}
          >
            <div
              className="cc-mermaid-svg"
              dangerouslySetInnerHTML={{ __html: crispSvg }}
            />
          </div>
        </div>
      )}
    </div>,
    document.body
  )
}

/**
 * Renders a Mermaid diagram to sanitized SVG, themed to Agentcity's active
 * light/dark palette, with zoom/pan, fullscreen viewer, and resilient parsing.
 */
export function MermaidDiagram({ code, variant = "inline", title, className }: MermaidDiagramProps) {
  const scheme = useResolvedTheme()
  const isStreaming = useContext(MermaidStreamingContext)
  const trimmed = code.trim()

  const [svg, setSvg] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [rendering, setRendering] = useState(false)
  const [showSource, setShowSource] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const [copied, setCopied] = useState<"source" | "svg" | null>(null)
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)
  const dragOriginRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // While streaming, never flash parse errors — wait until streaming settles,
  // or render opportunistically if the partial diagram is already valid.
  useEffect(() => {
    if (!trimmed) {
      setSvg(null)
      setError(null)
      setRendering(false)
      return
    }

    let cancelled = false
    setRendering(true)
    if (isStreaming) setError(null)

    const delay = isStreaming ? 450 : 120
    const timer = window.setTimeout(() => {
      renderMermaidSvg(trimmed, scheme)
        .then((rendered) => {
          if (cancelled) return
          setSvg(rendered)
          setError(null)
        })
        .catch((err: unknown) => {
          if (cancelled) return
          if (!isStreaming) {
            setError(cleanMermaidError(err))
          }
        })
        .finally(() => {
          if (!cancelled) setRendering(false)
        })
    }, delay)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [trimmed, scheme, isStreaming])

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

  const sanitized = useMemo(() => sanitizeMermaidSvg(svg), [svg])
  const safeSvg = sanitized?.html ?? null
  const svgDims = sanitized?.dims ?? null
  const standaloneSvg = useMemo(
    () => (safeSvg ? scaleMermaidSvg(safeSvg, svgDims, zoom) : null),
    [safeSvg, svgDims, zoom]
  )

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

  const isTransformed = zoom !== 1 || pan.x !== 0 || pan.y !== 0

  if (variant === "standalone") {
    if (!trimmed) {
      return (
        <div className={cx("flex h-full w-full items-center justify-center p-6 text-[13px] text-text-secondary", className)}>
          Empty Mermaid diagram.
        </div>
      )
    }

    if (error && !svg) {
      return (
        <div className={cx("mx-auto max-w-[860px] space-y-4 px-8 py-6", className)}>
          <div className="flex items-start gap-2.5 rounded-[10px] border border-[color-mix(in_srgb,var(--sev-high)_30%,transparent)] bg-[color-mix(in_srgb,var(--sev-high)_10%,transparent)] px-4 py-3 text-[13px] text-(--sev-high)">
            <AppIcon icon={TriangleAlertIcon} className="mt-0.5 size-4 shrink-0" />
            <div className="min-w-0 space-y-1">
              <div className="font-medium">Could not render Mermaid diagram</div>
              <pre className="whitespace-pre-wrap break-words font-mono text-[12px] opacity-90">{error}</pre>
            </div>
          </div>
          <pre className="overflow-x-auto rounded-[10px] border border-separator-border bg-background-secondary-default p-4 font-mono text-[12.5px] leading-[1.65] text-text-secondary">
            <code>{code}</code>
          </pre>
        </div>
      )
    }

    return (
      <div className={cx("relative flex h-full w-full flex-col overflow-hidden bg-background-secondary-default", className)}>
        {fullscreen && svg && safeSvg && (
          <MermaidFullscreenModal
            title={title}
            code={trimmed}
            svg={svg}
            safeSvg={safeSvg}
            svgDims={svgDims}
            onClose={() => setFullscreen(false)}
          />
        )}
        <div
          ref={stageRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          className={cx(
            "flex min-h-0 flex-1 items-center justify-center overflow-hidden p-8 select-none",
            dragging ? "cursor-grabbing" : "cursor-grab"
          )}
        >
          {rendering && !standaloneSvg ? (
            <span className="text-[13px] text-text-secondary">Rendering diagram…</span>
          ) : standaloneSvg ? (
            <div
              className="shrink-0"
              style={{
                transform: `translate(${Math.round(pan.x)}px, ${Math.round(pan.y)}px)`,
                transition: dragging ? "none" : "transform 80ms ease-out",
              }}
            >
              <div className="cc-mermaid-svg" dangerouslySetInnerHTML={{ __html: standaloneSvg }} />
            </div>
          ) : null}
        </div>

        {/* Floating zoom, fullscreen & copy controls */}
        <div className="absolute right-4 bottom-4 flex items-center gap-0.5 rounded-[10px] border border-border-button-default bg-background-primary-default p-1 shadow-lg">
          <Button variant="quiet" size="xs" iconOnly leadingIcon={MinusIcon} onClick={zoomOut} title="Zoom out" aria-label="Zoom out" />
          <span className="min-w-[42px] text-center text-[11.5px] tabular-nums text-text-secondary">
            {Math.round(zoom * 100)}%
          </span>
          <Button variant="quiet" size="xs" iconOnly leadingIcon={PlusIcon} onClick={zoomIn} title="Zoom in" aria-label="Zoom in" />
          {isTransformed && (
            <Button variant="quiet" size="xs" iconOnly leadingIcon={RotateCcwIcon} onClick={resetView} title="Reset view" aria-label="Reset view" />
          )}
          {svg && (
            <>
              <span className="mx-1 h-4 w-px bg-separator-border" aria-hidden="true" />
              <Button
                variant="quiet"
                size="xs"
                iconOnly
                leadingIcon={ExpandIcon}
                onClick={() => setFullscreen(true)}
                title="Fullscreen view"
                aria-label="Fullscreen view"
              />
              <Button
                variant="quiet"
                size="xs"
                leadingIcon={copied === "svg" ? CheckIcon : CopyIcon}
                onClick={() => copyText("svg", svg)}
                title="Copy SVG"
                aria-label="Copy SVG"
              >
                {copied === "svg" ? "Copied" : "SVG"}
              </Button>
            </>
          )}
        </div>
      </div>
    )
  }

  // Inline card for ```mermaid blocks inside Markdown and Assistant
  return (
    <div className={cx("mb-4 overflow-hidden rounded-[10px] border border-separator-border bg-background-secondary-default", className)}>
      {fullscreen && svg && safeSvg && (
        <MermaidFullscreenModal
          title={title}
          code={trimmed}
          svg={svg}
          safeSvg={safeSvg}
          svgDims={svgDims}
          onClose={() => setFullscreen(false)}
        />
      )}
      <div className="flex h-9 items-center justify-between gap-2 border-b border-separator-border bg-background-tertiary-default/60 px-3">
        <span className="truncate text-[11.5px] font-medium tracking-[0.02em] text-text-secondary">
          {title || "Mermaid"}
        </span>
        <div className="flex shrink-0 items-center gap-0.5">
          {!showSource && svg && (
            <>
              <Button variant="quiet" size="xs" iconOnly leadingIcon={MinusIcon} onClick={zoomOut} title="Zoom out" aria-label="Zoom out" />
              <span className="min-w-[38px] text-center text-[11px] tabular-nums text-text-secondary">
                {Math.round(zoom * 100)}%
              </span>
              <Button variant="quiet" size="xs" iconOnly leadingIcon={PlusIcon} onClick={zoomIn} title="Zoom in" aria-label="Zoom in" />
              {zoom !== 1 && (
                <Button variant="quiet" size="xs" iconOnly leadingIcon={RotateCcwIcon} onClick={resetView} title="Reset zoom" aria-label="Reset zoom" />
              )}
              <Button
                variant="quiet"
                size="xs"
                iconOnly
                leadingIcon={ExpandIcon}
                onClick={() => setFullscreen(true)}
                title="Fullscreen viewer"
                aria-label="Fullscreen viewer"
              />
              <span className="mx-1 h-3.5 w-px bg-separator-border" aria-hidden="true" />
            </>
          )}
          <Button
            variant="quiet"
            size="xs"
            leadingIcon={CodeXmlIcon}
            onClick={() => setShowSource((s) => !s)}
            aria-pressed={showSource}
            title={showSource ? "Show diagram" : "Show source"}
            className={showSource ? "bg-background-tertiary-default text-text-primary" : undefined}
          >
            {showSource ? "Chart" : "Source"}
          </Button>
          <Button
            variant="quiet"
            size="xs"
            leadingIcon={copied === "source" ? CheckIcon : CopyIcon}
            onClick={() => copyText("source", trimmed)}
            title="Copy Mermaid source"
            aria-label="Copy Mermaid source"
          >
            {copied === "source" ? "Copied" : "Copy"}
          </Button>
        </div>
      </div>

      {showSource ? (
        <pre className="overflow-x-auto p-4 font-mono text-[12.5px] leading-[1.65] text-text-secondary">
          <code>{code}</code>
        </pre>
      ) : isStreaming && !safeSvg ? (
        <div className="flex items-center justify-center p-6">
          <AgentThinking variant="wave" label="Generating diagram…" showTimer={false} />
        </div>
      ) : error && !svg ? (
        <div className="space-y-3 p-4">
          <div className="flex items-start gap-2 rounded-[8px] bg-[color-mix(in_srgb,var(--sev-high)_12%,transparent)] px-3 py-2 text-[12.5px] text-(--sev-high)">
            <AppIcon icon={TriangleAlertIcon} className="mt-0.5 size-3.5 shrink-0" />
            <span className="min-w-0 break-words text-[12px]">{error}</span>
          </div>
          <pre className="overflow-x-auto rounded-[8px] border border-separator-border bg-background-primary-default p-3 font-mono text-[12px] leading-[1.6] text-text-secondary">
            <code>{code}</code>
          </pre>
        </div>
      ) : !trimmed ? (
        <div className="p-6 text-center text-[12.5px] text-text-secondary">Empty Mermaid diagram.</div>
      ) : rendering && !svg ? (
        <div className="p-6 text-center text-[12.5px] text-text-secondary">Rendering diagram…</div>
      ) : safeSvg ? (
        <div className="overflow-x-auto p-4">
          <div
            onDoubleClick={() => setFullscreen(true)}
            title="Double-click for fullscreen"
            className="mx-auto flex w-fit origin-top cursor-zoom-in justify-center transition-transform duration-150"
            style={zoom !== 1 ? { transform: `scale(${zoom})`, transformOrigin: "top center" } : undefined}
          >
            <div className="cc-mermaid-svg" dangerouslySetInnerHTML={{ __html: safeSvg }} />
          </div>
        </div>
      ) : null}
    </div>
  )
}
