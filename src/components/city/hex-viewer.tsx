"use client"

import { useRef, useState } from "react"
import { Chip } from "@/components/base/badges/chip"
import { Counter } from "@/components/base/badges/counter"
import { Button } from "@/components/base/buttons/button"
import { AppIcon } from "@/components/ui/app-icon"
import { CheckIcon, CopyIcon } from "@/components/ui/icons"
import { cn } from "@codecity/ui/lib/utils"
import { formatBytes } from "@/lib/format-bytes"
import { useRowChunks } from "@/lib/row-chunks"
import { inspectHexFile, type FileTarget } from "@/lib/tauri"
import { GoToRow } from "./go-to-row"
import { ViewerMessage, ViewerToolbar } from "./viewer-bar"
import { VirtualList, type VirtualListHandle } from "./virtual-list"

const PER_ROW = 16
const ROW_HEIGHT = 22
const COLUMNS = Array.from({ length: PER_ROW }, (_, i) => i)

const hex = (value: number, digits: number) => value.toString(16).toUpperCase().padStart(digits, "0")
const printable = (byte: number) => byte >= 0x20 && byte <= 0x7e
const asciiOf = (byte: number) => (printable(byte) ? String.fromCharCode(byte) : ".")

/** The bytes of any file, from the first to the last. */
export function HexViewer({ fileName, ...file }: FileTarget & { fileName?: string }) {
  const [info, setInfo] = useState<{ size: number; label: string | null } | null>(null)
  const [hovered, setHovered] = useState<number | null>(null)
  const [copied, setCopied] = useState(false)
  const list = useRef<VirtualListHandle>(null)
  const shown = useRef({ first: 0, end: 0 })

  const key = JSON.stringify([file.repoUrl, file.filePath, file.path])
  const rows = useRowChunks<number[]>(async (offset, limit) => {
    const read = await inspectHexFile({ ...file, offset: offset * PER_ROW, length: limit * PER_ROW })
    setInfo({ size: read.fileSize, label: read.magicLabel })
    return Array.from({ length: Math.ceil(read.bytes.length / PER_ROW) }, (_, i) =>
      read.bytes.slice(i * PER_ROW, (i + 1) * PER_ROW),
    )
  }, key)

  // The size comes with the first bytes, so one row is asked for before it is known.
  const count = info ? Math.ceil(info.size / PER_ROW) : 1
  const hoveredByte = hovered === null ? undefined : rows.at(Math.floor(hovered / PER_ROW))?.[hovered % PER_ROW]

  const copyShown = () => {
    const lines: string[] = []
    for (let row = shown.current.first; row < shown.current.end; row++) {
      const bytes = rows.at(row)
      if (!bytes) continue
      const half = (from: number) =>
        bytes.slice(from, from + 8).map((byte) => hex(byte, 2)).join(" ").padEnd(23)
      lines.push(`${hex(row * PER_ROW, 8)}  ${half(0)}  ${half(8)}  |${bytes.map(asciiOf).join("")}|`)
    }
    void navigator.clipboard.writeText(lines.join("\n")).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    })
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--bg) text-(--cream)">
      <ViewerToolbar>
        {info?.label && (
          <Chip variant="caption" color="cyan" className="shrink-0 py-0 text-[10.5px]">
            {info.label}
          </Chip>
        )}
        {info && (
          <Counter color="neutral" className="shrink-0 tabular-nums" title={`${info.size.toLocaleString()} bytes`}>
            {formatBytes(info.size)}
          </Counter>
        )}
        <span className="flex-1" />
        <GoToRow
          name="offset"
          from={0}
          count={info?.size ?? 0}
          onGo={(offset) => list.current?.showRow(Math.floor(offset / PER_ROW))}
        />
        <Button variant="quiet" size="xs" disabled={!info || info.size === 0} title="Copy the rows on screen" onClick={copyShown}>
          <AppIcon icon={copied ? CheckIcon : CopyIcon} className={copied ? "size-3.5 text-(--sev-ok)" : "size-3.5"} />
          {copied ? "Copied" : "Copy view"}
        </Button>
      </ViewerToolbar>

      {rows.error && !info ? (
        <ViewerMessage error>{rows.error}</ViewerMessage>
      ) : info?.size === 0 ? (
        <ViewerMessage>{fileName ?? "This file"} is empty.</ViewerMessage>
      ) : (
        <VirtualList
          ref={list}
          role="list"
          aria-label={`Bytes of ${fileName ?? "file"}`}
          count={count}
          rowHeight={ROW_HEIGHT}
          resetKey={key}
          contentWidth={700}
          headerHeight={28}
          header={
            <div className="flex h-full select-none items-center border-b border-(--border-pixel) bg-(--bg-card) px-4 font-mono text-[11px] text-(--muted)">
              <span className="w-[92px] shrink-0">Offset</span>
              {COLUMNS.map((column) => (
                <span key={column} className={cn("w-[26px] shrink-0 text-center", column === 8 && "ml-3")}>
                  {hex(column, 2)}
                </span>
              ))}
              <span className="ml-5">ASCII</span>
            </div>
          }
          onRows={(first, end) => {
            shown.current = { first, end }
            rows.want(first, end)
          }}
          onMouseLeave={() => setHovered(null)}
          className="flex-1 font-mono text-[12px]"
        >
          {(row) => {
            const bytes = rows.at(row)
            const start = row * PER_ROW
            return (
              <div
                key={row}
                role="listitem"
                className="flex items-center px-4 hover:bg-(--bg-card)"
                style={{ height: ROW_HEIGHT }}
              >
                <span className="w-[92px] shrink-0 select-none text-(--muted)">{hex(start, 8)}</span>
                {COLUMNS.map((column) => {
                  const byte = bytes?.[column]
                  return (
                    <span
                      key={column}
                      onMouseEnter={() => setHovered(byte === undefined ? null : start + column)}
                      className={cn(
                        "w-[26px] shrink-0 rounded-[3px] text-center",
                        column === 8 && "ml-3",
                        hovered === start + column
                          ? "bg-primary text-primary-foreground"
                          : byte === 0
                            ? "text-(--dim)"
                            : "text-(--cream)",
                      )}
                    >
                      {byte === undefined ? "" : hex(byte, 2)}
                    </span>
                  )
                })}
                <span className="ml-5 flex">
                  {bytes?.map((byte, column) => (
                    <span
                      key={column}
                      onMouseEnter={() => setHovered(start + column)}
                      className={cn(
                        "w-[9px] text-center",
                        hovered === start + column
                          ? "bg-primary text-primary-foreground"
                          : printable(byte)
                            ? "text-(--cream-dark)"
                            : "text-(--dim)",
                      )}
                    >
                      {asciiOf(byte)}
                    </span>
                  ))}
                </span>
              </div>
            )
          }}
        </VirtualList>
      )}

      <footer className="flex h-8 shrink-0 items-center gap-4 border-t border-(--border-pixel) px-4 text-[11.5px] tabular-nums text-(--muted)">
        {hovered !== null && hoveredByte !== undefined ? (
          <>
            <Fact name="Offset" value={`0x${hex(hovered, 8)} (${hovered.toLocaleString()})`} />
            <Fact name="Hex" value={`0x${hex(hoveredByte, 2)}`} />
            <Fact name="Decimal" value={String(hoveredByte)} />
            <Fact name="Character" value={printable(hoveredByte) ? String.fromCharCode(hoveredByte) : "none"} />
          </>
        ) : (
          (rows.error ?? "Point at a byte to see its offset and value")
        )}
      </footer>
    </div>
  )
}

function Fact({ name, value }: { name: string; value: string }) {
  return (
    <span>
      {name} <span className="text-(--cream)">{value}</span>
    </span>
  )
}
