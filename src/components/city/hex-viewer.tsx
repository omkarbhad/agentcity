"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CodeXmlIcon,
  CopyIcon,
  TriangleAlertIcon,
} from "@/components/ui/icons"
import { AppIcon } from "@/components/ui/app-icon"
import { Button as BuiButton } from "@/components/base/buttons/button"
import { Chip } from "@/components/base/badges/chip"
import { Counter } from "@/components/base/badges/counter"
import { inspectHexFile } from "@/lib/tauri"
import { ViewerBarSlot } from "./viewer-bar"

export interface HexViewerProps {
  repoUrl?: string
  filePath?: string
  path?: string
  fileName?: string
}

type HexInspectData = Awaited<ReturnType<typeof inspectHexFile>>

const CHUNK_SIZE = 4096
const BYTES_PER_ROW = 16
const COLUMN_HEADERS = Array.from({ length: BYTES_PER_ROW }, (_, i) =>
  i.toString(16).toUpperCase().padStart(2, "0"),
)

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B"
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

function toHexByte(b: number): string {
  return (b & 0xff).toString(16).toUpperCase().padStart(2, "0")
}

function toHexOffset(n: number): string {
  return n.toString(16).toUpperCase().padStart(8, "0")
}

function toPrintableAscii(b: number): string {
  return b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : "."
}

export function HexViewer({ repoUrl, filePath, path, fileName }: HexViewerProps) {
  const [offset, setOffset] = useState(0)
  const [data, setData] = useState<HexInspectData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null)
  const [copied, setCopied] = useState(false)

  // Reset pagination when file changes
  useEffect(() => {
    setOffset(0)
    setHoveredIdx(null)
  }, [repoUrl, filePath, path])

  useEffect(() => {
    let live = true
    setLoading(true)
    setError(null)

    void inspectHexFile({ repoUrl, filePath, path, offset, length: CHUNK_SIZE })
      .then((res) => {
        if (live) {
          setData(res)
          setHoveredIdx(null)
        }
      })
      .catch((err) => {
        if (live) setError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (live) setLoading(false)
      })

    return () => {
      live = false
    }
  }, [repoUrl, filePath, path, offset])

  const totalPages = useMemo(() => {
    const size = data?.fileSize ?? 0
    return Math.max(1, Math.ceil(size / CHUNK_SIZE))
  }, [data?.fileSize])

  const currentPage = Math.floor(offset / CHUNK_SIZE)
  const canPrev = offset > 0
  const canNext = data !== null && offset + CHUNK_SIZE < data.fileSize

  const rows = useMemo(() => {
    const bytes = data?.bytes ?? []
    const baseOffset = data?.offset ?? offset
    const out: { rowOffset: number; startIndex: number; slice: number[] }[] = []
    for (let i = 0; i < bytes.length; i += BYTES_PER_ROW) {
      out.push({
        rowOffset: baseOffset + i,
        startIndex: i,
        slice: bytes.slice(i, i + BYTES_PER_ROW),
      })
    }
    return out
  }, [data?.bytes, data?.offset, offset])

  const copyHex = useCallback(() => {
    if (!data || data.bytes.length === 0) return
    const lines = rows.map((row) => {
      const left = row.slice.slice(0, 8).map(toHexByte).join(" ").padEnd(23, " ")
      const right = row.slice.slice(8, 16).map(toHexByte).join(" ").padEnd(23, " ")
      const ascii = row.slice.map(toPrintableAscii).join("")
      return `${toHexOffset(row.rowOffset)}  ${left}  ${right}  |${ascii}|`
    })
    void navigator.clipboard.writeText(lines.join("\n")).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    })
  }, [data, rows])

  const hoveredByte =
    hoveredIdx !== null && data && hoveredIdx < data.bytes.length
      ? data.bytes[hoveredIdx]
      : null

  const controls = (
    <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
      <div className="flex min-w-0 items-center gap-2">
        {data?.magicLabel && (
          <Chip variant="caption" color="cyan" className="shrink-0 py-0 text-[10.5px]">
            {data.magicLabel}
          </Chip>
        )}
        {data && (
          <Counter color="neutral" className="shrink-0 tabular-nums" title={`${data.fileSize.toLocaleString()} bytes`}>
            {formatBytes(data.fileSize)}
          </Counter>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <div className="flex items-center gap-1">
          <BuiButton
            variant="secondary"
            size="xs"
            disabled={!canPrev || loading}
            onClick={() => setOffset((o) => Math.max(0, o - CHUNK_SIZE))}
            className="h-7 gap-1 px-2 text-[11.5px]"
          >
            <AppIcon icon={ChevronLeftIcon} className="size-3" />
            Prev 4KB
          </BuiButton>
          <span className="px-1.5 text-[11.5px] tabular-nums text-text-secondary">
            {currentPage + 1} / {totalPages.toLocaleString()}
          </span>
          <BuiButton
            variant="secondary"
            size="xs"
            disabled={!canNext || loading}
            onClick={() => setOffset((o) => o + CHUNK_SIZE)}
            className="h-7 gap-1 px-2 text-[11.5px]"
          >
            Next 4KB
            <AppIcon icon={ChevronRightIcon} className="size-3" />
          </BuiButton>
        </div>

        <BuiButton
          variant="quiet"
          size="xs"
          disabled={!data || data.bytes.length === 0}
          onClick={copyHex}
          className="h-7 shrink-0 gap-1.5 rounded-2lg px-2 text-[12px] font-medium text-text-secondary hover:text-text-primary"
        >
          <AppIcon icon={copied ? CheckIcon : CopyIcon} className={copied ? "size-3.5 text-(--sev-ok)" : "size-3.5"} />
          {copied ? "Copied" : "Copy Hex"}
        </BuiButton>
      </div>
    </div>
  )

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--bg) text-(--cream)">
      <ViewerBarSlot
        fallback={
          <div className="flex h-9.5 shrink-0 items-center justify-between gap-2 border-b border-(--border-pixel) bg-(--bg-deep)/40 px-3">
            <AppIcon icon={CodeXmlIcon} className="size-4 shrink-0 text-primary" />
            {controls}
          </div>
        }
      >
        {controls}
      </ViewerBarSlot>

      <div className="min-h-0 flex-1 overflow-auto p-3 scroll-thin">
        {error ? (
          <div className="flex items-start gap-2.5 p-4 text-[13px] text-(--sev-high)">
            <AppIcon icon={TriangleAlertIcon} className="mt-0.5 size-4 shrink-0" />
            <span>{error}</span>
          </div>
        ) : loading && !data ? (
          <p className="p-4 text-[12.5px] text-(--muted)">Reading binary chunk…</p>
        ) : !data || data.bytes.length === 0 ? (
          <div className="rounded-[14px] border border-separator-border bg-background-primary-default p-6 text-center text-[12.5px] text-text-tertiary">
            {fileName ? `${fileName} is empty (0 bytes).` : "Empty file (0 bytes)."}
          </div>
        ) : (
          <div className="inline-block min-w-full overflow-x-auto rounded-[14px] border border-separator-border bg-background-primary-default scroll-thin">
            <div className="min-w-[660px] select-text px-4 py-3 font-mono text-[12px] leading-[1.65]">
              {/* Column Header */}
              <div className="mb-1.5 flex items-center border-b border-separator-border pb-1.5 text-[11px] font-semibold text-text-tertiary select-none">
                <span className="w-[78px] shrink-0">OFFSET</span>
                <div className="flex items-center">
                  <div className="grid grid-cols-8 gap-x-1">
                    {COLUMN_HEADERS.slice(0, 8).map((h) => (
                      <span key={h} className="w-[22px] text-center">
                        {h}
                      </span>
                    ))}
                  </div>
                  <span className="w-4 shrink-0" />
                  <div className="grid grid-cols-8 gap-x-1">
                    {COLUMN_HEADERS.slice(8, 16).map((h) => (
                      <span key={h} className="w-[22px] text-center">
                        {h}
                      </span>
                    ))}
                  </div>
                </div>
                <span className="ml-5 pl-4 border-l border-separator-border">ASCII</span>
              </div>

              {/* Byte Rows */}
              <div
                className="flex flex-col"
                onMouseLeave={() => setHoveredIdx(null)}
              >
                {rows.map((row) => (
                  <div
                    key={row.rowOffset}
                    className="flex items-center rounded-[4px] py-[1px] hover:bg-background-secondary-default/60"
                  >
                    <span className="w-[78px] shrink-0 text-text-tertiary select-none">
                      {toHexOffset(row.rowOffset)}
                    </span>

                    {/* Hex Bytes (two 8-byte groups) */}
                    <div className="flex items-center">
                      <div className="grid grid-cols-8 gap-x-1">
                        {Array.from({ length: 8 }, (_, col) => {
                          const byte = row.slice[col]
                          const absIdx = row.startIndex + col
                          if (byte === undefined) {
                            return <span key={col} className="w-[22px]" />
                          }
                          const isHovered = hoveredIdx === absIdx
                          return (
                            <span
                              key={col}
                              onMouseEnter={() => setHoveredIdx(absIdx)}
                              className={`w-[22px] rounded-[3px] text-center transition-colors ${
                                isHovered
                                  ? "bg-primary text-primary-foreground font-semibold"
                                  : byte === 0
                                    ? "text-text-tertiary/60"
                                    : "text-text-primary"
                              }`}
                            >
                              {toHexByte(byte)}
                            </span>
                          )
                        })}
                      </div>

                      <span className="w-4 shrink-0" />

                      <div className="grid grid-cols-8 gap-x-1">
                        {Array.from({ length: 8 }, (_, col) => {
                          const byteIdxInRow = col + 8
                          const byte = row.slice[byteIdxInRow]
                          const absIdx = row.startIndex + byteIdxInRow
                          if (byte === undefined) {
                            return <span key={col} className="w-[22px]" />
                          }
                          const isHovered = hoveredIdx === absIdx
                          return (
                            <span
                              key={col}
                              onMouseEnter={() => setHoveredIdx(absIdx)}
                              className={`w-[22px] rounded-[3px] text-center transition-colors ${
                                isHovered
                                  ? "bg-primary text-primary-foreground font-semibold"
                                  : byte === 0
                                    ? "text-text-tertiary/60"
                                    : "text-text-primary"
                              }`}
                            >
                              {toHexByte(byte)}
                            </span>
                          )
                        })}
                      </div>
                    </div>

                    {/* ASCII Column */}
                    <div className="ml-5 flex items-center border-l border-separator-border pl-4">
                      {row.slice.map((byte, col) => {
                        const absIdx = row.startIndex + col
                        const isHovered = hoveredIdx === absIdx
                        const printable = byte >= 0x20 && byte <= 0x7e
                        return (
                          <span
                            key={col}
                            onMouseEnter={() => setHoveredIdx(absIdx)}
                            className={`inline-block w-[9.5px] rounded-[2px] text-center transition-colors ${
                              isHovered
                                ? "bg-primary text-primary-foreground font-semibold"
                                : printable
                                  ? "text-text-primary"
                                  : "text-text-tertiary/50"
                            }`}
                          >
                            {toPrintableAscii(byte)}
                          </span>
                        )
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Inspector Status Footer */}
      {data && data.bytes.length > 0 && (
        <div className="flex h-9 shrink-0 items-center justify-between gap-3 border-t border-separator-border px-4 text-[12px] text-text-tertiary tabular-nums">
          <div className="flex items-center gap-3">
            <span>
              Bytes{" "}
              <strong className="font-medium text-text-primary">
                {data.offset.toLocaleString()}
              </strong>
              –
              <strong className="font-medium text-text-primary">
                {(data.offset + data.bytes.length - 1).toLocaleString()}
              </strong>{" "}
              of{" "}
              <strong className="font-medium text-text-primary">
                {data.fileSize.toLocaleString()}
              </strong>
            </span>
          </div>

          <div className="flex items-center gap-3">
            {hoveredByte !== null && hoveredIdx !== null ? (
              <>
                <span>
                  Offset{" "}
                  <strong className="font-medium text-text-primary">
                    0x{toHexOffset(data.offset + hoveredIdx)}
                  </strong>
                </span>
                <span>
                  Hex{" "}
                  <strong className="font-medium text-text-primary">
                    0x{toHexByte(hoveredByte)}
                  </strong>
                </span>
                <span>
                  Dec{" "}
                  <strong className="font-medium text-text-primary">
                    {hoveredByte}
                  </strong>
                </span>
                <span>
                  ASCII{" "}
                  <strong className="font-medium text-text-primary">
                    {hoveredByte >= 0x20 && hoveredByte <= 0x7e
                      ? `'${String.fromCharCode(hoveredByte)}'`
                      : "non-printable"}
                  </strong>
                </span>
              </>
            ) : (
              <span>Hover any byte to inspect offset and value</span>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
