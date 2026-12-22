"use client"

import { useMemo, useRef, useState } from "react"
import { Counter } from "@/components/base/badges/counter"
import { Button } from "@/components/base/buttons/button"
import { AppIcon } from "@/components/ui/app-icon"
import { CheckIcon, ChevronDownIcon, ChevronRightIcon, CopyIcon, TriangleAlertIcon } from "@/components/ui/icons"
import { cn } from "@codecity/ui/lib/utils"
import {
  childAt,
  childCount,
  countRows,
  isContainer,
  isOpen,
  openOneLevel,
  pathText,
  rowAt,
  searchRows,
  setOpen,
  valueAt,
  type JsonPath,
  type JsonRow,
  type JsonValue,
  type OpenNode,
} from "@/lib/json-tree"
import { useDebounced } from "@/lib/use-debounced"
import { LogViewer } from "./log-viewer"
import { ViewerMessage, ViewerSearch, ViewerToolbar } from "./viewer-bar"
import { VirtualList } from "./virtual-list"

const ROW_HEIGHT = 26
/** Searching a bigger document waits for a pause in typing. */
const SLOW_SEARCH_CHARS = 200_000

const typeName = (value: JsonValue) => (value === null ? "null" : Array.isArray(value) ? "array" : typeof value)

function preview(value: JsonValue): string {
  const counted = (count: number, noun: string) => `${count.toLocaleString()} ${noun}${count === 1 ? "" : "s"}`
  if (Array.isArray(value)) return `[${counted(value.length, "item")}]`
  if (isContainer(value)) return `{${counted(childCount(value), "key")}}`
  if (typeof value !== "string") return String(value)
  return JSON.stringify(value.length > 200 ? `${value.slice(0, 200)}…` : value)
}

function valueColor(value: JsonValue): string {
  switch (typeName(value)) {
    case "string":
      return "text-(--syn-string)"
    case "number":
      return "text-(--syn-number)"
    case "boolean":
      return "text-(--syn-function)"
    default:
      return "text-(--muted)"
  }
}

const asText = (value: JsonValue) => (typeof value === "string" ? value : JSON.stringify(value, null, 2))
const samePath = (a: JsonPath, b: JsonPath) => a.length === b.length && a.every((index, i) => index === b[i])

/** A JSON document as a tree, with the selected value's contents beside it. */
export function JsonViewer({ source, onChange }: { source: string; onChange?: (next: string) => void }) {
  const parsed = useMemo<{ data: JsonValue } | { error: string }>(() => {
    try {
      return { data: JSON.parse(source) as JsonValue }
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) }
    }
  }, [source])

  if ("error" in parsed) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <p
          role="alert"
          className="flex shrink-0 items-center gap-2 border-b border-(--border-pixel) bg-(--sev-high)/10 px-4 py-2 text-[12.5px] text-(--sev-high)"
        >
          <AppIcon icon={TriangleAlertIcon} className="size-4 shrink-0" />
          Not valid JSON: {parsed.error}
        </p>
        <LogViewer source={{ text: source }} fileName="JSON" levels={false} />
      </div>
    )
  }
  return (
    <JsonTree
      root={parsed.data}
      slowSearch={source.length > SLOW_SEARCH_CHARS}
      onChange={onChange}
    />
  )
}

function JsonTree({
  root,
  slowSearch,
  onChange,
}: {
  root: JsonValue
  slowSearch: boolean
  onChange?: (next: string) => void
}) {
  const [query, setQuery] = useState("")
  const [open, setOpenNodes] = useState<OpenNode | null>(() => setOpen(null, [], true))
  const [selectedPath, setSelectedPath] = useState<JsonPath>([])
  const [copied, setCopied] = useState<string | null>(null)
  const copyTimer = useRef(0)

  const settledQuery = useDebounced(query.trim(), slowSearch ? 300 : 0)
  const found = useMemo(() => (settledQuery ? searchRows(root, settledQuery) : null), [root, settledQuery])

  // An edit can remove the selected value; fall back to the whole document.
  const selectedValue = valueAt(root, selectedPath)
  const path = selectedValue === undefined ? [] : selectedPath
  const selected = selectedValue === undefined ? root : selectedValue

  const count = found ? found.rows.length : countRows(root, open)
  const toggle = (at: JsonPath) => setOpenNodes((current) => setOpen(current, at, !isOpen(current, at)))
  const openChild = (index: number) => {
    const child = [...path, index]
    setSelectedPath(child)
    setOpenNodes((current) => setOpen(current, isContainer(childAt(selected, index).value) ? child : path, true))
  }
  const copy = (id: string, text: string) =>
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(id)
      window.clearTimeout(copyTimer.current)
      copyTimer.current = window.setTimeout(() => setCopied(null), 1500)
    })

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-(--bg)">
      <ViewerToolbar>
        <ViewerSearch
          aria-label="Search JSON"
          placeholder="Search JSON…"
          value={query}
          onChange={setQuery}
          className="w-[180px]"
        />
        {found && (
          <Counter color="neutral" className="shrink-0 tabular-nums">
            {found.truncated ? "First " : ""}
            {(count - 1).toLocaleString()} rows
          </Counter>
        )}
        <Button variant="secondary" size="xs" disabled={found !== null} onClick={() => setOpenNodes(openOneLevel(root))}>
          Expand
        </Button>
        <Button variant="secondary" size="xs" disabled={found !== null} onClick={() => setOpenNodes(setOpen(null, [], true))}>
          Collapse
        </Button>
        <span className="flex-1" />
        {onChange && (
          <>
            <Button variant="secondary" size="xs" title="Indent with 2 spaces" onClick={() => onChange(JSON.stringify(root, null, 2))}>
              Format
            </Button>
            <Button variant="secondary" size="xs" title="Put on one line" onClick={() => onChange(JSON.stringify(root))}>
              Minify
            </Button>
          </>
        )}
        <CopyButton label="Copy JSON" copied={copied === "all"} onClick={() => copy("all", JSON.stringify(root, null, 2))} />
      </ViewerToolbar>

      <div className="flex min-h-0 flex-1">
        <VirtualList
          role="tree"
          aria-label="JSON tree"
          count={count}
          rowHeight={ROW_HEIGHT}
          resetKey={settledQuery}
          className="w-[55%] min-w-[240px] border-r border-(--border-pixel) py-1.5"
        >
          {(index) => {
            const row = found ? found.rows[index] : rowAt(root, open, index)
            return (
              <TreeRow
                key={index}
                row={row}
                open={found !== null || isOpen(open, row.path)}
                selected={samePath(row.path, path)}
                onSelect={() => setSelectedPath(row.path)}
                onToggle={found ? undefined : () => toggle(row.path)}
              />
            )
          }}
        </VirtualList>

        <section aria-label="Selected value" className="flex min-w-0 flex-1 flex-col bg-(--bg-deep)/30">
          <header className="flex h-9 shrink-0 items-center gap-1.5 border-b border-(--border-pixel) px-3">
            <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-(--cream)" title={pathText(root, path)}>
              {pathText(root, path)}
            </span>
            <span className="shrink-0 text-[11px] text-(--muted)">{typeName(selected)}</span>
            <CopyButton label="Path" copied={copied === "path"} onClick={() => copy("path", pathText(root, path))} />
            <CopyButton label="Value" copied={copied === "value"} onClick={() => copy("value", asText(selected))} />
          </header>
          {!isContainer(selected) ? (
            <pre
              className={cn(
                "min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words p-4 font-mono text-[12.5px] leading-relaxed scroll-thin",
                valueColor(selected),
              )}
            >
              {String(selected)}
            </pre>
          ) : childCount(selected) === 0 ? (
            <ViewerMessage>Empty {typeName(selected)}.</ViewerMessage>
          ) : (
            <VirtualList
              role="list"
              aria-label="Contents"
              count={childCount(selected)}
              rowHeight={ROW_HEIGHT}
              resetKey={path.join(".")}
              className="flex-1"
            >
              {(index) => {
                const child = childAt(selected, index)
                return (
                  <button
                    key={index}
                    type="button"
                    onClick={() => openChild(index)}
                    style={{ height: ROW_HEIGHT }}
                    className="flex w-full items-center border-b border-(--border-pixel)/50 text-left font-mono text-[12px] hover:bg-(--bg-card)"
                  >
                    <span className="w-[38%] shrink-0 truncate px-3 text-(--cream)" title={String(child.key)}>
                      {child.key}
                    </span>
                    <span className={cn("min-w-0 flex-1 truncate px-3", valueColor(child.value))}>{preview(child.value)}</span>
                  </button>
                )
              }}
            </VirtualList>
          )}
        </section>
      </div>
    </div>
  )
}

function CopyButton({ label, copied, onClick }: { label: string; copied: boolean; onClick: () => void }) {
  return (
    <Button variant="quiet" size="xs" onClick={onClick} className="shrink-0">
      <AppIcon icon={copied ? CheckIcon : CopyIcon} className="size-3" />
      {copied ? "Copied" : label}
    </Button>
  )
}

function TreeRow({
  row,
  open,
  selected,
  onSelect,
  onToggle,
}: {
  row: JsonRow
  open: boolean
  selected: boolean
  onSelect: () => void
  onToggle?: () => void
}) {
  const nested = isContainer(row.value)
  return (
    <div
      role="treeitem"
      aria-level={row.path.length + 1}
      aria-selected={selected}
      aria-expanded={nested ? open : undefined}
      onClick={onSelect}
      onDoubleClick={nested ? onToggle : undefined}
      style={{ height: ROW_HEIGHT, paddingLeft: 8 + row.path.length * 14 }}
      className={cn(
        "flex cursor-pointer items-center gap-1.5 pr-2 font-mono text-[12.5px]",
        selected ? "bg-(--bg-on)" : "hover:bg-(--bg-card)",
      )}
    >
      {nested && childCount(row.value) > 0 ? (
        <button
          type="button"
          aria-label={open ? "Close" : "Open"}
          disabled={!onToggle}
          onClick={(event) => {
            event.stopPropagation()
            onToggle?.()
          }}
          className="flex size-4 shrink-0 items-center justify-center rounded text-(--muted) hover:text-(--cream)"
        >
          <AppIcon icon={open ? ChevronDownIcon : ChevronRightIcon} className="size-3" />
        </button>
      ) : (
        <span className="size-4 shrink-0" />
      )}
      <span
        className={cn(
          "max-w-[60%] shrink-0 truncate",
          typeof row.key === "number" ? "text-(--syn-number)" : row.key === null ? "text-(--cream)" : "text-(--syn-property)",
        )}
      >
        {row.key ?? "JSON"}
      </span>
      <span className={cn("min-w-0 truncate", valueColor(row.value))}>{preview(row.value)}</span>
    </div>
  )
}
