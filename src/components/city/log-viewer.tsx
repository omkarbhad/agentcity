"use client"

import { useEffect, useRef, useState } from "react"
import { Chip, type ChipColor } from "@/components/base/badges/chip"
import { Counter } from "@/components/base/badges/counter"
import { Button } from "@/components/base/buttons/button"
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control"
import { AppIcon } from "@/components/ui/app-icon"
import { CheckIcon, CopyIcon, XIcon } from "@/components/ui/icons"
import { logLevel, useTextRows, type LogLevel, type TextSource } from "@/lib/text-rows"
import { useDebounced } from "@/lib/use-debounced"
import { GoToRow } from "./go-to-row"
import { ViewerMessage, ViewerSearch, ViewerToolbar } from "./viewer-bar"
import { VirtualList, type VirtualListHandle } from "./virtual-list"

const ROW_HEIGHT = 22

const LEVELS: Record<LogLevel, { label: string; chip: ChipColor; row: string }> = {
  error: { label: "Error", chip: "rose", row: "bg-status-rose-background/35" },
  warn: { label: "Warn", chip: "orange", row: "bg-status-orange-background/30" },
  info: { label: "Info", chip: "blue", row: "" },
  debug: { label: "Debug", chip: "neutral", row: "" },
}

/** Lines of text, however many: a log with its levels, or any text file too big for the editor. */
export function LogViewer({
  source,
  fileName,
  levels = true,
}: {
  source: TextSource
  fileName: string
  levels?: boolean
}) {
  const [query, setQuery] = useState("")
  const [level, setLevel] = useState<LogLevel | "all">("all")
  const [open, setOpen] = useState<{ row: number; text: string } | null>(null)
  const [copied, setCopied] = useState(false)
  const [widest, setWidest] = useState(0)
  const list = useRef<VirtualListHandle>(null)

  const settledQuery = useDebounced(query.trim(), "file" in source ? 300 : 0)
  const rows = useTextRows(source, { query: settledQuery, level: level === "all" ? undefined : level })
  const count = rows.count ?? 0
  const resetKey = `${settledQuery}\n${level}`
  const numberWidth = `${Math.max(4, String(rows.total ?? 0).length) + 2}ch`

  // Lines do not wrap, so the list is as wide as the longest line seen so far.
  const noteWidths = (first: number, end: number) => {
    rows.want(first, end)
    let longest = widest
    for (let i = first; i < end; i++) longest = Math.max(longest, Math.min(2_000, rows.at(i)?.text.length ?? 0))
    if (longest > widest) setWidest(longest)
  }

  // A line on disk may have been clipped for the list; the panel shows all of it.
  const { read } = rows
  const openLine = (row: number, text: string) => {
    if (open?.row === row) return setOpen(null)
    setOpen({ row, text })
    read([row]).then(([full]) => setOpen((now) => (now?.row === row ? { row, text: full } : now)), () => {})
  }

  const copy = (text: string) =>
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    })

  useEffect(() => setOpen(null), [resetKey])

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--bg) text-(--cream)">
      <ViewerToolbar>
        <ViewerSearch
          aria-label="Filter lines"
          placeholder="Filter lines…"
          value={query}
          onChange={setQuery}
          isLoading={rows.count === null && rows.error === null}
        />
        {levels && (
          <SegmentedControl
            aria-label="Filter by log level"
            variant="solid"
            selectedKeys={new Set([level])}
            onSelectionChange={(keys) => setLevel([...keys][0] as LogLevel | "all")}
          >
            {(["all", "error", "warn", "info", "debug"] as const).map((id) => (
              <SegmentedControlItem key={id} id={id} className="h-6 px-2 text-[11.5px]">
                {id === "all" ? "All" : LEVELS[id].label}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        )}
        <Counter color="neutral" className="shrink-0 tabular-nums">
          {rows.count === null
            ? "Counting…"
            : count === rows.total
              ? `${count.toLocaleString()} lines`
              : `${rows.truncated ? "First " : ""}${count.toLocaleString()} / ${(rows.total ?? 0).toLocaleString()}`}
        </Counter>
        <span className="flex-1" />
        <GoToRow name="line" count={count} onGo={(row) => list.current?.showRow(row)} />
        {rows.all && (
          <Button
            variant="quiet"
            size="xs"
            disabled={count === 0}
            onClick={() => copy(rows.all!.map((line) => line.text).join("\n"))}
          >
            <AppIcon icon={copied ? CheckIcon : CopyIcon} className={copied ? "size-3.5 text-(--sev-ok)" : "size-3.5"} />
            {copied ? "Copied" : "Copy lines"}
          </Button>
        )}
      </ViewerToolbar>

      {rows.error ? (
        <ViewerMessage error>{rows.error}</ViewerMessage>
      ) : rows.count === null ? (
        <ViewerMessage>{settledQuery || level !== "all" ? "Searching…" : "Counting lines…"}</ViewerMessage>
      ) : count === 0 ? (
        <ViewerMessage>{rows.total === 0 ? `${fileName} is empty.` : "No lines match."}</ViewerMessage>
      ) : (
        <VirtualList
          ref={list}
          role="list"
          aria-label={fileName}
          count={count}
          rowHeight={ROW_HEIGHT}
          resetKey={resetKey}
          contentWidth={`${widest + 24}ch`}
          onRows={noteWidths}
          className="flex-1 font-mono text-[12px]"
        >
          {(index) => {
            const line = rows.at(index)
            const lineLevel = levels && line ? logLevel(line.text) : null
            return (
              <div
                key={index}
                role="listitem"
                onClick={line && (() => openLine(line.row, line.text))}
                className={`flex cursor-pointer items-center gap-2.5 pr-3 hover:bg-(--bg-card) ${
                  line && open?.row === line.row ? "bg-(--bg-on)" : lineLevel ? LEVELS[lineLevel].row : ""
                }`}
                style={{ height: ROW_HEIGHT }}
              >
                <span
                  className="shrink-0 select-none text-right text-[11px] tabular-nums text-(--muted)"
                  style={{ width: numberWidth }}
                >
                  {line && line.row + 1}
                </span>
                {levels && (
                  <span className="w-12 shrink-0">
                    {lineLevel && (
                      <Chip
                        variant="caption"
                        color={LEVELS[lineLevel].chip}
                        className="w-full justify-center py-0 text-[10.5px]"
                      >
                        {LEVELS[lineLevel].label}
                      </Chip>
                    )}
                  </span>
                )}
                {line ? (
                  <span className="whitespace-pre text-(--cream-dark)">{line.text.slice(0, 2_000)}</span>
                ) : (
                  <span className="h-2 w-1/3 rounded-full bg-(--bg-raised)" />
                )}
              </div>
            )
          }}
        </VirtualList>
      )}

      {open && (
        <section
          aria-label={`Line ${open.row + 1}`}
          className="flex max-h-[45%] shrink-0 flex-col border-t border-(--border-pixel) bg-(--bg-card)"
        >
          <header className="flex h-9 shrink-0 items-center gap-2 px-3 text-[12px] text-(--muted)">
            <span className="flex-1 tabular-nums">Line {(open.row + 1).toLocaleString()}</span>
            <Button variant="quiet" size="xs" onClick={() => copy(open.text)}>
              <AppIcon icon={copied ? CheckIcon : CopyIcon} className="size-3.5" />
              {copied ? "Copied" : "Copy"}
            </Button>
            <Button variant="quiet" size="xs" iconOnly aria-label="Close line" leadingIcon={XIcon} onClick={() => setOpen(null)} />
          </header>
          <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words px-3 pb-3 font-mono text-[12px] leading-relaxed text-(--cream) scroll-thin">
            {open.text}
          </pre>
        </section>
      )}
    </div>
  )
}
