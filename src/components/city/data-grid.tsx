"use client"

import { useState, type PointerEvent, type ReactNode, type Ref } from "react"
import { AppIcon } from "@/components/ui/app-icon"
import { ChevronDownIcon, ChevronUpIcon } from "@/components/ui/icons"
import { cn } from "@codecity/ui/lib/utils"
import { VirtualList, type VirtualListHandle } from "./virtual-list"

export interface GridSort {
  column: string
  descending: boolean
}

export interface GridColumn {
  /** Unique; also the name a sort refers to. */
  id: string
  label: ReactNode
  /** Starting width in pixels; the edge of a header can be dragged. */
  width: number
  align?: "right"
  /** Leaves this header plain in a grid that sorts. */
  unsortable?: boolean
}

interface DataGridProps {
  label: string
  columns: GridColumn[]
  rowCount: number
  /** Content of a cell; undefined while its row is loading. */
  cell: (row: number, column: number) => ReactNode | undefined
  /** The number shown beside a row; its position by default. */
  rowNumber?: (row: number) => number | undefined
  /** The largest number shown beside a row; the number of rows by default. */
  lastRowNumber?: number
  sort?: GridSort | null
  /** Leaves headers plain when missing. */
  onSort?: (sort: GridSort | null) => void
  onRows?: (first: number, end: number) => void
  /** The grid goes back to the top when this changes. */
  resetKey?: string
  selected?: (row: number) => boolean
  onRowClick?: (row: number) => void
  ref?: Ref<VirtualListHandle>
}

const ROW_HEIGHT = 28
const HEADER_HEIGHT = 32
const MIN_WIDTH = 48
const CHAR_WIDTH = 7.2

/** Column widths that fit a sample of the data, within reason. */
export function widthFor(name: string, sample: readonly string[]): number {
  const longest = sample.reduce((max, text) => Math.max(max, text.length), name.length + 3)
  return Math.round(Math.min(360, Math.max(96, longest * CHAR_WIDTH + 26)))
}

/** Ascending, then descending, then the original order. */
export function nextSort(sort: GridSort | null | undefined, column: string): GridSort | null {
  if (sort?.column !== column) return { column, descending: false }
  return sort.descending ? null : { column, descending: true }
}

/** A table of any length: only the rows on screen exist. */
export function DataGrid({
  label,
  columns,
  rowCount,
  cell,
  rowNumber = (row) => row + 1,
  lastRowNumber = rowCount,
  sort,
  onSort,
  onRows,
  resetKey,
  selected,
  onRowClick,
  ref,
}: DataGridProps) {
  const [resized, setResized] = useState<Record<string, number>>({})
  const numberWidth = Math.max(44, lastRowNumber.toLocaleString().length * CHAR_WIDTH + 18)
  const widths = columns.map((c) => resized[c.id] ?? c.width)
  const contentWidth = numberWidth + widths.reduce((sum, w) => sum + w, 0)

  const startResize = (event: PointerEvent<HTMLElement>, id: string, width: number) => {
    event.preventDefault()
    event.stopPropagation()
    const handle = event.currentTarget
    const from = event.clientX
    handle.setPointerCapture(event.pointerId)
    const move = (e: globalThis.PointerEvent) =>
      setResized((all) => ({ ...all, [id]: Math.max(MIN_WIDTH, width + e.clientX - from) }))
    const stop = () => {
      handle.removeEventListener("pointermove", move)
      handle.removeEventListener("pointerup", stop)
      handle.removeEventListener("pointercancel", stop)
    }
    handle.addEventListener("pointermove", move)
    handle.addEventListener("pointerup", stop)
    handle.addEventListener("pointercancel", stop)
  }

  const header = (
    <div
      role="row"
      className="flex h-full border-b border-(--border-pixel) bg-(--bg-card) text-[11.5px] font-medium text-(--cream-dark)"
    >
      <div
        role="columnheader"
        aria-label="Row"
        className="sticky left-0 z-10 shrink-0 border-r border-(--border-pixel) bg-(--bg-card)"
        style={{ width: numberWidth }}
      />
      {columns.map((column, i) => {
        const sortable = onSort && !column.unsortable
        const active = sort?.column === column.id
        const content = (
          <>
            <span className="truncate">{column.label}</span>
            {active && <AppIcon icon={sort.descending ? ChevronDownIcon : ChevronUpIcon} className="size-3 shrink-0" />}
          </>
        )
        const inner = cn("flex h-full w-full min-w-0 items-center gap-1 px-3", column.align === "right" && "justify-end")
        return (
          <div
            key={column.id}
            role="columnheader"
            aria-sort={sortable ? (active ? (sort.descending ? "descending" : "ascending") : "none") : undefined}
            className="relative shrink-0 border-r border-(--border-pixel)/60"
            style={{ width: widths[i] }}
          >
            {sortable ? (
              <button
                type="button"
                onClick={() => onSort(nextSort(sort, column.id))}
                className={cn(inner, "cursor-pointer outline-none hover:text-(--cream) focus-visible:ring-2 focus-visible:ring-border-focus-ring focus-visible:ring-inset")}
              >
                {content}
              </button>
            ) : (
              <div className={inner}>{content}</div>
            )}
            <span
              aria-hidden="true"
              onPointerDown={(e) => startResize(e, column.id, widths[i])}
              className="absolute inset-y-0 -right-1 z-10 w-2 cursor-col-resize hover:bg-primary/40"
            />
          </div>
        )
      })}
    </div>
  )

  return (
    <VirtualList
      ref={ref}
      role="grid"
      aria-label={label}
      aria-rowcount={rowCount + 1}
      aria-colcount={columns.length + 1}
      count={rowCount}
      rowHeight={ROW_HEIGHT}
      header={header}
      headerHeight={HEADER_HEIGHT}
      contentWidth={contentWidth}
      onRows={onRows}
      resetKey={resetKey}
      className="h-full"
    >
      {(row) => {
        const isSelected = selected?.(row) ?? false
        return (
          <div
            key={row}
            role="row"
            aria-rowindex={row + 2}
            aria-selected={selected ? isSelected : undefined}
            onClick={onRowClick && (() => onRowClick(row))}
            className={cn(
              "group flex border-b border-(--border-pixel)/50 text-[12px] text-(--cream-dark)",
              isSelected ? "bg-(--bg-on)" : "hover:bg-(--bg-card)",
              onRowClick && "cursor-pointer",
            )}
            style={{ height: ROW_HEIGHT }}
          >
            <div
              role="rowheader"
              className={cn(
                "sticky left-0 flex shrink-0 items-center justify-end border-r border-(--border-pixel) px-2 text-[11px] tabular-nums text-(--muted)",
                isSelected ? "bg-(--bg-on)" : "bg-(--bg) group-hover:bg-(--bg-card)",
              )}
              style={{ width: numberWidth }}
            >
              {rowNumber(row)?.toLocaleString()}
            </div>
            {columns.map((column, i) => (
              <div
                key={column.id}
                role="gridcell"
                className={cn(
                  "flex shrink-0 items-center border-r border-(--border-pixel)/40 px-3",
                  column.align === "right" && "justify-end",
                )}
                style={{ width: widths[i] }}
              >
                {cell(row, i) ?? <span className="h-2 w-2/3 rounded-full bg-(--bg-raised)" />}
              </div>
            ))}
          </div>
        )
      }}
    </VirtualList>
  )
}
