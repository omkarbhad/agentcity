"use client"

import { useMemo, useState } from "react"
import { MoonIcon, RefreshCwIcon, SunIcon } from "@/components/ui/icons"
import { AppIcon } from "@/components/ui/app-icon"
import { Button as BuiButton } from "@/components/base/buttons/button"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/base/segmented-control/segmented-control"
import { cn } from "@codecity/ui/lib/utils"
import { ViewerBarSlot } from "./viewer-bar"

type ViewportPreset = "full" | "tablet" | "mobile"

const VIEWPORTS: { key: ViewportPreset; label: string; width: string }[] = [
  { key: "full", label: "Full", width: "100%" },
  { key: "tablet", label: "768px", width: "768px" },
  { key: "mobile", label: "390px", width: "390px" },
]

interface WebpageViewerProps {
  source: string
  /** True for `.svg` files so we wrap them in a clean centered HTML document. */
  isSvg?: boolean
}

/**
 * Sandboxed HTML / SVG webpage preview.
 * Strictly omits `allow-same-origin` on the iframe sandbox so untrusted repo
 * HTML can never access Tauri IPC, cookies, or app storage.
 */
export function WebpageViewer({ source, isSvg = false }: WebpageViewerProps) {
  const [viewport, setViewport] = useState<ViewportPreset>("full")
  const [lightBackdrop, setLightBackdrop] = useState(!isSvg)
  const [reloadKey, setReloadKey] = useState(0)

  const srcDoc = useMemo(() => {
    const csp = isSvg
      ? "default-src 'none'; style-src 'unsafe-inline'; img-src data:;"
      : "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src data:;"
    const cspTag = `<meta http-equiv="Content-Security-Policy" content="${csp}" />`
    if (isSvg) {
      return `<!doctype html><html><head><meta charset="utf-8"/>${cspTag}<style>html,body{margin:0;height:100%;display:flex;align-items:center;justify-content:center;background:transparent;}svg{max-width:95vw;max-height:95vh;height:auto;}</style></head><body>${source}</body></html>`
    }
    if (/<head[^>]*>/i.test(source)) {
      return source.replace(/<head([^>]*)>/i, `<head$1>${cspTag}`)
    }
    return `<!doctype html><html><head><meta charset="utf-8"/>${cspTag}</head><body>${source}</body></html>`
  }, [source, isSvg])

  const hasRelativeAssets = useMemo(
    () => !isSvg && /\b(?:src|href)\s*=\s*["'](?!https?:|data:|#|mailto:)[^"']+["']/i.test(source),
    [source, isSvg]
  )

  const currentWidth = VIEWPORTS.find((v) => v.key === viewport)?.width ?? "100%"

  const controls = (
    <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
      <SegmentedControl
        aria-label="Preview viewport"
        variant="solid"
        selectedKeys={new Set([viewport])}
        onSelectionChange={(keys) => {
          const first = [...keys][0]
          if (first === "full" || first === "tablet" || first === "mobile") setViewport(first)
        }}
      >
        {VIEWPORTS.map((v) => (
          <SegmentedControlItem key={v.key} id={v.key} className="h-6 px-2 text-[11.5px]">
            {v.label}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>

      <div className="flex items-center gap-1">
        {hasRelativeAssets && (
          <span className="hidden text-[11px] text-(--muted) sm:inline" title="Sandboxed preview isolates local relative files for security">
            Sandboxed
          </span>
        )}
        <BuiButton
          type="button"
          variant="quiet"
          size="xs"
          onClick={() => setLightBackdrop((b) => !b)}
          title={lightBackdrop ? "Switch to dark canvas" : "Switch to light canvas"}
          aria-label={lightBackdrop ? "Switch to dark canvas" : "Switch to light canvas"}
        >
          <AppIcon icon={lightBackdrop ? SunIcon : MoonIcon} className="size-3.5" />
        </BuiButton>
        <BuiButton
          type="button"
          variant="quiet"
          size="xs"
          onClick={() => setReloadKey((k) => k + 1)}
          title="Reload preview"
          aria-label="Reload preview"
        >
          <AppIcon icon={RefreshCwIcon} className="size-3.5" />
        </BuiButton>
      </div>
    </div>
  )

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-(--bg-deep)">
      <ViewerBarSlot
        fallback={
          <div className="flex h-9.5 shrink-0 items-center justify-between gap-2 border-b border-(--border-pixel) bg-(--bg) px-3">
            {controls}
          </div>
        }
      >
        {controls}
      </ViewerBarSlot>

      {/* Sandboxed iframe stage */}
      <div className="flex min-h-0 flex-1 justify-center overflow-auto p-3">
        <iframe
          key={reloadKey}
          title={isSvg ? "SVG preview" : "Webpage preview"}
          sandbox={isSvg ? "" : "allow-scripts"}
          srcDoc={srcDoc}
          style={{ width: currentWidth }}
          className={cn(
            "h-full rounded-[8px] border border-(--border-pixel) transition-[width] duration-150",
            lightBackdrop ? "bg-white" : "bg-[#121212]"
          )}
        />
      </div>
    </div>
  )
}
