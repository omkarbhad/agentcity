"use client"

import { useEffect, useId, useMemo, useState } from "react"
import {
  CheckIcon,
  MinusIcon,
  PlusIcon,
  TextAaIcon,
  TriangleAlertIcon,
} from "@/components/ui/icons"
import { AppIcon } from "@/components/ui/app-icon"
import { Button as BuiButton } from "@/components/base/buttons/button"
import { Chip } from "@/components/base/badges/chip"
import { Counter } from "@/components/base/badges/counter"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/base/segmented-control/segmented-control"
import { readBinaryFileBase64 } from "@/lib/tauri"
import { ViewerBarSlot } from "./viewer-bar"

export interface FontViewerProps {
  repoUrl?: string
  filePath?: string
  path?: string
  fileName: string
  size?: number
}

type FontViewMode = "specimen" | "waterfall" | "glyphs"

const MIN_SIZE = 14
const MAX_SIZE = 72
const WATERFALL_SIZES = [12, 14, 16, 20, 24, 32, 48, 64] as const
const DEFAULT_SAMPLE = "The quick brown fox jumps over the lazy dog."
const PARAGRAPH_SAMPLE =
  "Typography is the craft of endowing human language with a durable visual form. Good letterforms balance rhythm, proportion, and legibility across headlines, dense paragraphs, and UI controls alike — 0123456789."

const GLYPH_GROUPS: { label: string; chars: string[] }[] = [
  { label: "Uppercase", chars: Array.from("ABCDEFGHIJKLMNOPQRSTUVWXYZ") },
  { label: "Lowercase", chars: Array.from("abcdefghijklmnopqrstuvwxyz") },
  { label: "Digits", chars: Array.from("0123456789") },
  {
    label: "Punctuation & Symbols",
    chars: Array.from("!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~"),
  },
]

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B"
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function fontExtension(fileName: string): string {
  const dot = fileName.lastIndexOf(".")
  return dot >= 0 ? fileName.slice(dot + 1).toUpperCase() : "FONT"
}

function decodeBase64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64)
  const buffer = new ArrayBuffer(binary.length)
  const bytes = new Uint8Array(buffer)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

function unicodeLabel(ch: string): string {
  const cp = ch.codePointAt(0) ?? 0
  return `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`
}

export function FontViewer({
  repoUrl,
  filePath,
  path,
  fileName,
  size,
}: FontViewerProps) {
  const reactId = useId()
  const [mode, setMode] = useState<FontViewMode>("specimen")
  const [fontSize, setFontSize] = useState(36)
  const [sampleText, setSampleText] = useState(DEFAULT_SAMPLE)
  const [loadedFamily, setLoadedFamily] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [copiedGlyph, setCopiedGlyph] = useState<string | null>(null)

  const ext = useMemo(() => fontExtension(fileName), [fileName])

  useEffect(() => {
    let live = true
    let activeFace: FontFace | null = null
    setLoading(true)
    setError(null)
    setLoadedFamily(null)

    const safeId = reactId.replace(/[^a-zA-Z0-9_-]/g, "")
    const familyName = `codecity-font-${safeId}-${Date.now().toString(36)}`

    void readBinaryFileBase64({ repoUrl, filePath, path })
      .then(async (base64) => {
        if (!live) return
        const bytes = decodeBase64ToBytes(base64)
        const face = new FontFace(familyName, bytes)
        const loaded = await face.load()
        if (!live) return
        document.fonts.add(loaded)
        activeFace = loaded
        setLoadedFamily(familyName)
      })
      .catch((err) => {
        if (live) {
          setError(err instanceof Error ? err.message : String(err))
        }
      })
      .finally(() => {
        if (live) setLoading(false)
      })

    return () => {
      live = false
      if (activeFace) {
        try {
          document.fonts.delete(activeFace)
        } catch {
          // Ignore cleanup errors if already removed
        }
      }
    }
  }, [repoUrl, filePath, path, reactId])

  const copyGlyph = (ch: string) => {
    void navigator.clipboard.writeText(ch).then(() => {
      setCopiedGlyph(ch)
      window.setTimeout(() => {
        setCopiedGlyph((curr) => (curr === ch ? null : curr))
      }, 1200)
    })
  }

  const fontStyle = loadedFamily ? { fontFamily: `"${loadedFamily}", sans-serif` } : undefined
  const activeSample = sampleText.trim() || DEFAULT_SAMPLE

  const controls = (
    <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
      <div className="flex min-w-0 items-center gap-2">
        <Chip variant="caption" color="purple" className="shrink-0 py-0 text-[10.5px] uppercase">
          {ext}
        </Chip>
        {size !== undefined && (
          <Counter color="neutral" className="shrink-0 tabular-nums">
            {formatBytes(size)}
          </Counter>
        )}

        <div className="flex items-center gap-1.5 pl-1">
          <BuiButton
            variant="quiet"
            size="xs"
            iconOnly
            leadingIcon={MinusIcon}
            disabled={fontSize <= MIN_SIZE}
            onClick={() => setFontSize((s) => Math.max(MIN_SIZE, s - 2))}
            aria-label="Decrease font size"
            className="size-6"
          />
          <input
            type="range"
            min={MIN_SIZE}
            max={MAX_SIZE}
            step={1}
            value={fontSize}
            onChange={(e) => setFontSize(Number(e.target.value))}
            aria-label="Preview font size"
            className="h-1.5 w-24 cursor-pointer accent-primary"
          />
          <BuiButton
            variant="quiet"
            size="xs"
            iconOnly
            leadingIcon={PlusIcon}
            disabled={fontSize >= MAX_SIZE}
            onClick={() => setFontSize((s) => Math.min(MAX_SIZE, s + 2))}
            aria-label="Increase font size"
            className="size-6"
          />
          <span className="w-9 text-[11.5px] tabular-nums text-text-secondary">
            {fontSize}px
          </span>
        </div>
      </div>

      <SegmentedControl
        aria-label="Font preview mode"
        variant="solid"
        selectedKeys={new Set([mode])}
        onSelectionChange={(keys) => {
          const first = [...keys][0]
          if (first === "specimen" || first === "waterfall" || first === "glyphs") {
            setMode(first)
          }
        }}
      >
        <SegmentedControlItem id="specimen" className="h-6 px-2.5 text-[12px]">
          Specimen
        </SegmentedControlItem>
        <SegmentedControlItem id="waterfall" className="h-6 px-2.5 text-[12px]">
          Waterfall
        </SegmentedControlItem>
        <SegmentedControlItem id="glyphs" className="h-6 px-2.5 text-[12px]">
          Glyphs
        </SegmentedControlItem>
      </SegmentedControl>
    </div>
  )

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--bg) text-(--cream)">
      <ViewerBarSlot
        fallback={
          <div className="flex h-9.5 shrink-0 items-center justify-between gap-2 border-b border-(--border-pixel) bg-(--bg-deep)/40 px-3">
            <AppIcon icon={TextAaIcon} className="size-4 shrink-0 text-primary" />
            {controls}
          </div>
        }
      >
        {controls}
      </ViewerBarSlot>

      <div className="min-h-0 flex-1 overflow-auto p-5 scroll-thin">
        {error ? (
          <div className="flex items-start gap-2.5 rounded-[12px] border border-(--sev-high)/25 bg-(--sev-high)/10 p-4 text-[13px] text-(--sev-high)">
            <AppIcon icon={TriangleAlertIcon} className="mt-0.5 size-4 shrink-0" />
            <span>Failed to load font: {error}</span>
          </div>
        ) : loading ? (
          <p className="p-4 text-[12.5px] text-(--muted)">Loading font binary…</p>
        ) : mode === "specimen" ? (
          <div className="mx-auto flex max-w-4xl flex-col gap-5">
            {/* Editable pangram input */}
            <div className="rounded-[14px] border border-separator-border bg-background-primary-default p-4">
              <div className="mb-2 flex items-center justify-between gap-2">
                <label
                  htmlFor={`font-sample-${reactId}`}
                  className="text-[11.5px] font-medium text-text-tertiary"
                >
                  Preview text
                </label>
                {sampleText !== DEFAULT_SAMPLE && (
                  <BuiButton
                    variant="quiet"
                    size="xs"
                    onClick={() => setSampleText(DEFAULT_SAMPLE)}
                    className="h-6 px-2 text-[11px]"
                  >
                    Reset
                  </BuiButton>
                )}
              </div>
              <input
                id={`font-sample-${reactId}`}
                type="text"
                value={sampleText}
                onChange={(e) => setSampleText(e.target.value)}
                placeholder={DEFAULT_SAMPLE}
                className="w-full rounded-[8px] border border-separator-border bg-background-secondary-default px-3 py-2 text-[13px] text-text-primary outline-none transition-colors focus:border-primary"
              />

              {/* Large display sample */}
              <div
                style={{ ...fontStyle, fontSize: `${fontSize}px`, lineHeight: 1.25 }}
                className="mt-5 break-words text-text-primary"
              >
                {activeSample}
              </div>
            </div>

            {/* Paragraph sample */}
            <div className="rounded-[14px] border border-separator-border bg-background-primary-default p-5">
              <div className="mb-2 text-[11.5px] font-medium text-text-tertiary">
                Paragraph · 16px
              </div>
              <p
                style={{ ...fontStyle, fontSize: "16px", lineHeight: 1.7 }}
                className="text-text-primary"
              >
                {PARAGRAPH_SAMPLE}
              </p>
            </div>

            {/* Quick character overview */}
            <div className="rounded-[14px] border border-separator-border bg-background-primary-default p-5">
              <div className="mb-2.5 text-[11.5px] font-medium text-text-tertiary">
                Character Set
              </div>
              <div
                style={{ ...fontStyle, fontSize: "22px", lineHeight: 1.6 }}
                className="flex flex-col gap-1.5 break-all text-text-primary"
              >
                <div>ABCDEFGHIJKLMNOPQRSTUVWXYZ</div>
                <div>abcdefghijklmnopqrstuvwxyz</div>
                <div>0123456789 !@#$%^&amp;*()_+-=[]&#123;&#125;;:&apos;&quot;,.&lt;&gt;/?</div>
              </div>
            </div>
          </div>
        ) : mode === "waterfall" ? (
          <div className="mx-auto max-w-4xl overflow-hidden rounded-[14px] border border-separator-border bg-background-primary-default divide-y divide-separator-border">
            {WATERFALL_SIZES.map((sz) => (
              <div key={sz} className="flex items-baseline gap-4 px-5 py-3.5">
                <span className="w-11 shrink-0 text-[11.5px] font-medium tabular-nums text-text-tertiary">
                  {sz}px
                </span>
                <div
                  style={{ ...fontStyle, fontSize: `${sz}px`, lineHeight: 1.3 }}
                  className="min-w-0 flex-1 truncate text-text-primary"
                  title={activeSample}
                >
                  {activeSample}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="mx-auto flex max-w-4xl flex-col gap-5">
            {GLYPH_GROUPS.map((group) => (
              <section key={group.label}>
                <div className="mb-2.5 flex items-center gap-2">
                  <h3 className="text-[12px] font-medium text-text-secondary">{group.label}</h3>
                  <Counter color="neutral" className="tabular-nums">
                    {group.chars.length}
                  </Counter>
                </div>
                <div className="grid grid-cols-4 gap-2 sm:grid-cols-6 md:grid-cols-8 lg:grid-cols-10">
                  {group.chars.map((ch) => {
                    const isCopied = copiedGlyph === ch
                    return (
                      <button
                        key={ch}
                        type="button"
                        onClick={() => copyGlyph(ch)}
                        title={`Copy "${ch}" (${unicodeLabel(ch)})`}
                        className="group relative flex h-20 cursor-pointer flex-col items-center justify-center rounded-[10px] border border-separator-border bg-background-primary-default transition-colors hover:border-primary/60 hover:bg-background-secondary-default"
                      >
                        <span
                          style={{ ...fontStyle, fontSize: "28px", lineHeight: 1.1 }}
                          className="text-text-primary"
                        >
                          {ch}
                        </span>
                        <span className="mt-1.5 flex items-center gap-0.5 text-[10px] tabular-nums text-text-tertiary">
                          {isCopied ? (
                            <>
                              <AppIcon icon={CheckIcon} className="size-2.5 text-(--sev-ok)" />
                              <span className="text-(--sev-ok)">Copied</span>
                            </>
                          ) : (
                            unicodeLabel(ch)
                          )}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
