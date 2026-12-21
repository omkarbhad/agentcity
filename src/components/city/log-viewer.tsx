"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
} from "@/components/ui/icons"
import { AppIcon } from "@/components/ui/app-icon"
import { Chip, type ChipColor } from "@/components/base/badges/chip"
import { Counter } from "@/components/base/badges/counter"
import { Button as BuiButton } from "@/components/base/buttons/button"
import { SearchField } from "@/components/base/search-field/search-field"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/base/segmented-control/segmented-control"
import { ViewerBarSlot } from "./viewer-bar"

const PAGE_SIZE = 200

type LogLevel = "ERROR" | "WARN" | "INFO" | "DEBUG" | "OTHER"
type LevelFilter = "all" | "ERROR" | "WARN" | "INFO" | "DEBUG"

interface ParsedLogLine {
  lineNumber: number
  level: LogLevel
  timestamp: string | null
  message: string
  raw: string
}

const LEADING_TS_RE =
  /^\[?(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d{1,6})?(?:Z|[+-]\d{2}:?\d{2})?|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}(?:\.\d+)?|\d{2}:\d{2}:\d{2}(?:[.,]\d{1,6})?)\]?(?:\s+|$)/

const LEVEL_ERROR_RE = /\b(FATAL|CRITICAL|CRIT|PANIC|EMERG|ALERT|ERROR|ERR)\b/i
const LEVEL_WARN_RE = /\b(WARNING|WARN)\b/i
const LEVEL_INFO_RE = /\b(INFO|NOTICE)\b/i
const LEVEL_DEBUG_RE = /\b(DEBUG|TRACE|VERBOSE)\b/i

function detectLevel(line: string): LogLevel {
  // Prefer bracketed / structured prefix tokens first to reduce false positives in payload text
  const head = line.slice(0, 120)
  if (LEVEL_ERROR_RE.test(head)) return "ERROR"
  if (LEVEL_WARN_RE.test(head)) return "WARN"
  if (LEVEL_INFO_RE.test(head)) return "INFO"
  if (LEVEL_DEBUG_RE.test(head)) return "DEBUG"
  if (LEVEL_ERROR_RE.test(line)) return "ERROR"
  if (LEVEL_WARN_RE.test(line)) return "WARN"
  if (LEVEL_INFO_RE.test(line)) return "INFO"
  if (LEVEL_DEBUG_RE.test(line)) return "DEBUG"
  return "OTHER"
}

function parseLogLines(source: string): ParsedLogLine[] {
  const rawLines = source.split(/\r?\n/)
  // Trim single trailing empty line produced by POSIX trailing newline
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === "") {
    rawLines.pop()
  }

  return rawLines.map((raw, idx) => {
    const tsMatch = raw.match(LEADING_TS_RE)
    const timestamp = tsMatch ? tsMatch[1] : null
    const remainder = tsMatch ? raw.slice(tsMatch[0].length) : raw
    const level = detectLevel(remainder || raw)

    return {
      lineNumber: idx + 1,
      level,
      timestamp,
      message: remainder,
      raw,
    }
  })
}

function chipColorForLevel(level: LogLevel): ChipColor {
  switch (level) {
    case "ERROR":
      return "rose"
    case "WARN":
      return "orange"
    case "INFO":
      return "blue"
    case "DEBUG":
      return "neutral"
    default:
      return "soft"
  }
}

function levelLabel(level: LogLevel): string {
  switch (level) {
    case "ERROR":
      return "Error"
    case "WARN":
      return "Warn"
    case "INFO":
      return "Info"
    case "DEBUG":
      return "Debug"
    default:
      return "Other"
  }
}

export function LogViewer({ source, fileName }: { source: string; fileName: string }) {
  const [query, setQuery] = useState("")
  const [levelFilter, setLevelFilter] = useState<LevelFilter>("all")
  const [page, setPage] = useState(0)
  const [copied, setCopied] = useState(false)

  const lines = useMemo(() => parseLogLines(source), [source])

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return lines.filter((entry) => {
      if (levelFilter !== "all" && entry.level !== levelFilter) return false
      if (!needle) return true
      return entry.raw.toLowerCase().includes(needle)
    })
  }, [lines, query, levelFilter])

  useEffect(() => {
    setPage(0)
  }, [source, fileName, query, levelFilter])

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const safePage = Math.min(page, totalPages - 1)
  const startOffset = safePage * PAGE_SIZE
  const pageRows = filtered.slice(startOffset, startOffset + PAGE_SIZE)

  const copyFiltered = useCallback(() => {
    const text = filtered.map((l) => l.raw).join("\n")
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    })
  }, [filtered])

  const controls = (
    <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
      <div className="flex min-w-0 items-center gap-2">
        <SearchField
          aria-label="Filter log lines"
          placeholder="Filter logs…"
          size="small"
          shape="pill"
          value={query}
          onChange={setQuery}
          className="w-[164px] shrink-0"
          fieldClassName="!h-7 !text-[12px]"
        />

        <SegmentedControl
          aria-label="Filter by log level"
          variant="solid"
          selectedKeys={new Set([levelFilter])}
          onSelectionChange={(keys) => {
            const first = [...keys][0]
            if (
              first === "all" ||
              first === "ERROR" ||
              first === "WARN" ||
              first === "INFO" ||
              first === "DEBUG"
            ) {
              setLevelFilter(first)
            }
          }}
        >
          <SegmentedControlItem id="all" className="h-6 px-2 text-[11.5px]">
            All
          </SegmentedControlItem>
          <SegmentedControlItem id="ERROR" className="h-6 px-2 text-[11.5px]">
            Error
          </SegmentedControlItem>
          <SegmentedControlItem id="WARN" className="h-6 px-2 text-[11.5px]">
            Warn
          </SegmentedControlItem>
          <SegmentedControlItem id="INFO" className="h-6 px-2 text-[11.5px]">
            Info
          </SegmentedControlItem>
          <SegmentedControlItem id="DEBUG" className="h-6 px-2 text-[11.5px]">
            Debug
          </SegmentedControlItem>
        </SegmentedControl>

        <Counter
          color="neutral"
          className="shrink-0 tabular-nums"
          title={`${filtered.length.toLocaleString()} of ${lines.length.toLocaleString()} lines`}
        >
          {filtered.length === lines.length
            ? `${lines.length.toLocaleString()} lines`
            : `${filtered.length.toLocaleString()} / ${lines.length.toLocaleString()}`}
        </Counter>
      </div>

      <BuiButton
        type="button"
        variant="quiet"
        size="xs"
        disabled={filtered.length === 0}
        onClick={copyFiltered}
        className="h-7 shrink-0 gap-1.5 rounded-2lg px-2 text-[12px] font-medium text-text-secondary hover:text-text-primary"
      >
        <AppIcon
          icon={copied ? CheckIcon : CopyIcon}
          className={copied ? "size-3.5 text-(--sev-ok)" : "size-3.5"}
        />
        {copied ? "Copied" : "Copy filtered"}
      </BuiButton>
    </div>
  )

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--bg) text-(--cream)">
      <ViewerBarSlot
        fallback={
          <div className="flex h-9.5 shrink-0 items-center justify-between gap-2 border-b border-(--border-pixel) bg-(--bg-deep)/40 px-3">
            {controls}
          </div>
        }
      >
        {controls}
      </ViewerBarSlot>

      <div className="min-h-0 flex-1 overflow-auto p-3 scroll-thin">
        {lines.length === 0 ? (
          <div className="flex h-40 items-center justify-center rounded-[14px] border border-separator-border bg-background-primary-default text-[13px] text-text-tertiary">
            Empty log file ({fileName}).
          </div>
        ) : filtered.length === 0 ? (
          <div className="flex h-40 items-center justify-center rounded-[14px] border border-separator-border bg-background-primary-default text-[13px] text-text-tertiary">
            No log lines match the current filter.
          </div>
        ) : (
          <div className="overflow-hidden rounded-[14px] border border-separator-border bg-background-primary-default">
            <div className="divide-y divide-separator-border/50">
              {pageRows.map((entry) => {
                const rowTint =
                  entry.level === "ERROR"
                    ? "bg-status-rose-background/35"
                    : entry.level === "WARN"
                      ? "bg-status-orange-background/30"
                      : "hover:bg-background-secondary-default/40"

                return (
                  <div
                    key={entry.lineNumber}
                    className={`flex items-start gap-2.5 px-3 py-1.5 transition-colors ${rowTint}`}
                  >
                    <span className="w-10 shrink-0 select-none pt-0.5 text-right text-[11px] tabular-nums text-text-tertiary">
                      {entry.lineNumber}
                    </span>

                    <div className="w-13 shrink-0 pt-0.5">
                      {entry.level !== "OTHER" ? (
                        <Chip
                          variant="caption"
                          color={chipColorForLevel(entry.level)}
                          className="w-full justify-center py-0 text-[10.5px]"
                        >
                          {levelLabel(entry.level)}
                        </Chip>
                      ) : (
                        <span className="block text-center text-[11px] text-text-tertiary">-</span>
                      )}
                    </div>

                    {entry.timestamp && (
                      <span className="shrink-0 pt-0.5 text-[11.5px] tabular-nums text-text-tertiary">
                        {entry.timestamp}
                      </span>
                    )}

                    <span className="min-w-0 flex-1 whitespace-pre-wrap break-words font-mono text-[12px] leading-[1.55] text-text-primary">
                      {entry.message || entry.raw || " "}
                    </span>
                  </div>
                )
              })}
            </div>
          </div>
        )}
      </div>

      {filtered.length > 0 && (
        <div className="flex h-10 shrink-0 items-center justify-between gap-3 border-t border-separator-border px-4 text-[12px] text-text-tertiary">
          <div className="tabular-nums">
            Showing <strong className="font-medium text-text-primary">{startOffset + 1}</strong>–
            <strong className="font-medium text-text-primary">
              {Math.min(startOffset + pageRows.length, filtered.length)}
            </strong>{" "}
            of <strong className="font-medium text-text-primary">{filtered.length.toLocaleString()}</strong> lines
          </div>

          <div className="flex items-center gap-1">
            <BuiButton
              type="button"
              variant="secondary"
              size="xs"
              iconOnly
              leadingIcon={ChevronLeftIcon}
              disabled={safePage === 0}
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              aria-label="Previous page"
              className="size-6.5"
            />
            <span className="px-1.5 text-[11.5px] tabular-nums text-text-secondary">
              {safePage + 1} / {totalPages}
            </span>
            <BuiButton
              type="button"
              variant="secondary"
              size="xs"
              iconOnly
              leadingIcon={ChevronRightIcon}
              disabled={safePage + 1 >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
              aria-label="Next page"
              className="size-6.5"
            />
          </div>
        </div>
      )}
    </div>
  )
}
