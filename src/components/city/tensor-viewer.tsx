"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  CopyIcon,
  LayersIcon,
  TriangleAlertIcon,
} from "@/components/ui/icons"
import { AppIcon } from "@/components/ui/app-icon"
import { Button as BuiButton } from "@/components/base/buttons/button"
import { Chip, type ChipColor } from "@/components/base/badges/chip"
import { Counter } from "@/components/base/badges/counter"
import { SearchField } from "@/components/base/search-field/search-field"
import { inspectTensorFile } from "@/lib/tauri"
import { ViewerBarSlot } from "./viewer-bar"

export interface TensorViewerProps {
  repoUrl?: string
  filePath?: string
  path?: string
  displayPath?: string
}

type TensorInspectData = Awaited<ReturnType<typeof inspectTensorFile>>
type TensorEntry = TensorInspectData["tensors"][number]
type SortKey = "name" | "shape" | "dtype" | "elements" | "byteSize"

const PAGE_SIZE = 100

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B"
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

function formatCompactCount(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0"
  if (value >= 1e12) return `${(value / 1e12).toFixed(2)}T`
  if (value >= 1e9) return `${(value / 1e9).toFixed(1)}B`
  if (value >= 1e6) return `${(value / 1e6).toFixed(1)}M`
  if (value >= 1e3) return `${(value / 1e3).toFixed(1)}K`
  return value.toLocaleString()
}

function formatShape(shape: number[]): string {
  if (!shape || shape.length === 0) return "[]"
  return `[${shape.join(", ")}]`
}

function dtypeChipColor(dtype: string): ChipColor {
  const upper = dtype.trim().toUpperCase()
  if (/^(F64|F32|FLOAT64|FLOAT32|FLOAT|DOUBLE)/.test(upper)) return "blue"
  if (/^(BF16|F16|FLOAT16|BFLOAT16|HALF)/.test(upper)) return "cyan"
  if (/^(Q|IQ|NF|FP8|F8|MXFP)/.test(upper)) return "orange"
  if (/^(I8|I16|I32|I64|U8|U16|U32|U64|INT|UINT|BYTE)/.test(upper)) return "purple"
  if (/^(BOOL|UTF8|STRING|STR|BINARY|LIST|STRUCT)/.test(upper)) return "lime"
  return "neutral"
}

function isColumnarFormat(format: string): boolean {
  return /parquet|arrow|feather|ipc|orc/i.test(format)
}

export function TensorViewer({
  repoUrl,
  filePath,
  path,
  displayPath,
}: TensorViewerProps) {
  const [data, setData] = useState<TensorInspectData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState("")
  const [sortKey, setSortKey] = useState<SortKey | null>(null)
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc")
  const [page, setPage] = useState(0)
  const [metaOpen, setMetaOpen] = useState(false)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    let live = true
    setLoading(true)
    setError(null)
    setData(null)
    setQuery("")
    setPage(0)
    setMetaOpen(false)

    void inspectTensorFile({ repoUrl, filePath, path })
      .then((res) => {
        if (live) setData(res)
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
  }, [repoUrl, filePath, path])

  useEffect(() => {
    setPage(0)
  }, [query, sortKey, sortDir])

  const columnar = data ? isColumnarFormat(data.format) : false
  const itemLabel = columnar ? "Columns" : "Tensors"
  const itemSingular = columnar ? "column" : "tensor"
  const itemPlural = columnar ? "columns" : "tensors"
  const totalLabel = columnar ? "Total Rows" : "Total Parameters"

  const filtered = useMemo(() => {
    const list = data?.tensors ?? []
    const needle = query.trim().toLowerCase()
    const base = needle
      ? list.filter(
          (t) =>
            t.name.toLowerCase().includes(needle) ||
            t.dtype.toLowerCase().includes(needle) ||
            formatShape(t.shape).includes(needle),
        )
      : list

    if (!sortKey) return base
    return [...base].sort((a, b) => {
      let cmp = 0
      switch (sortKey) {
        case "name":
          cmp = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })
          break
        case "dtype":
          cmp = a.dtype.localeCompare(b.dtype, undefined, { sensitivity: "base" })
          break
        case "shape":
          cmp = a.shape.length - b.shape.length || a.elements - b.elements
          break
        case "elements":
          cmp = a.elements - b.elements
          break
        case "byteSize":
          cmp = a.byteSize - b.byteSize
          break
      }
      return sortDir === "asc" ? cmp : -cmp
    })
  }, [data?.tensors, query, sortKey, sortDir])

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const safePage = Math.min(page, totalPages - 1)
  const startOffset = safePage * PAGE_SIZE
  const pageRows = filtered.slice(startOffset, startOffset + PAGE_SIZE)

  const toggleSort = useCallback(
    (key: SortKey) => {
      if (sortKey !== key) {
        setSortKey(key)
        setSortDir(key === "elements" || key === "byteSize" ? "desc" : "asc")
      } else if (sortDir === "asc") {
        setSortDir("desc")
      } else {
        setSortKey(null)
      }
    },
    [sortKey, sortDir],
  )

  const copyJson = useCallback(() => {
    if (!data) return
    const payload = {
      path: displayPath ?? filePath ?? path ?? undefined,
      format: data.format,
      fileSize: data.fileSize,
      tensorCount: data.tensorCount,
      totalParams: data.totalParams,
      truncated: data.truncated,
      metadata: data.metadata,
      tensors: filtered,
    }
    void navigator.clipboard.writeText(JSON.stringify(payload, null, 2)).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    })
  }, [data, displayPath, filePath, path, filtered])

  const controls = (
    <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
      <div className="flex min-w-0 items-center gap-2">
        <SearchField
          aria-label={`Filter ${itemPlural}`}
          placeholder={`Filter ${itemPlural}…`}
          size="small"
          shape="pill"
          value={query}
          onChange={setQuery}
          className="w-[172px] shrink-0"
          fieldClassName="!h-7 !text-[12px]"
        />
        {data && (
          <Counter
            color="neutral"
            className="shrink-0 tabular-nums"
            title={`${filtered.length.toLocaleString()} of ${data.tensorCount.toLocaleString()} ${itemPlural}`}
          >
            {query.trim()
              ? `${filtered.length.toLocaleString()} / ${data.tensorCount.toLocaleString()}`
              : `${data.tensorCount.toLocaleString()} ${data.tensorCount === 1 ? itemSingular : itemPlural}`}
          </Counter>
        )}
        {data && (
          <Chip variant="caption" color="blue" className="shrink-0 py-0 text-[10.5px] uppercase">
            {data.format}
          </Chip>
        )}
      </div>

      <BuiButton
        variant="quiet"
        size="xs"
        disabled={!data}
        onClick={copyJson}
        className="h-7 shrink-0 gap-1.5 rounded-2lg px-2 text-[12px] font-medium text-text-secondary hover:text-text-primary"
      >
        <AppIcon icon={copied ? CheckIcon : CopyIcon} className={copied ? "size-3.5 text-(--sev-ok)" : "size-3.5"} />
        {copied ? "Copied" : "Copy JSON"}
      </BuiButton>
    </div>
  )

  if (error) {
    return (
      <div className="flex h-full min-h-0 flex-col bg-(--bg) text-(--cream)">
        <ViewerBarSlot
          fallback={
            <div className="flex h-9.5 shrink-0 items-center gap-2 border-b border-(--border-pixel) bg-(--bg-deep)/40 px-3">
              <AppIcon icon={LayersIcon} className="size-4 shrink-0 text-primary" />
              {controls}
            </div>
          }
        >
          {controls}
        </ViewerBarSlot>
        <div className="flex items-start gap-2.5 p-6 text-[13px] text-(--sev-high)">
          <AppIcon icon={TriangleAlertIcon} className="mt-0.5 size-4 shrink-0" />
          <span>{error}</span>
        </div>
      </div>
    )
  }

  const columns: { key: SortKey; label: string; align?: "right" }[] = [
    { key: "name", label: "Name" },
    { key: "shape", label: "Shape" },
    { key: "dtype", label: "Dtype" },
    { key: "elements", label: "Elements", align: "right" },
    { key: "byteSize", label: "Size", align: "right" },
  ]

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--bg) text-(--cream)">
      <ViewerBarSlot
        fallback={
          <div className="flex h-9.5 shrink-0 items-center justify-between gap-2 border-b border-(--border-pixel) bg-(--bg-deep)/40 px-3">
            <AppIcon icon={LayersIcon} className="size-4 shrink-0 text-primary" />
            {controls}
          </div>
        }
      >
        {controls}
      </ViewerBarSlot>

      <div className="min-h-0 flex-1 overflow-auto p-3 scroll-thin">
        {loading ? (
          <p className="p-4 text-[12.5px] text-(--muted)">Inspecting tensor file…</p>
        ) : !data ? (
          <p className="p-4 text-[12.5px] text-(--muted)">No tensor data available.</p>
        ) : (
          <div className="flex flex-col gap-3">
            {/* Summary stat strip */}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div className="rounded-[12px] border border-separator-border bg-background-primary-default px-3.5 py-2.5">
                <div className="text-[11px] font-medium text-text-tertiary">Format</div>
                <div className="mt-1 truncate text-[15px] font-semibold uppercase text-text-primary">
                  {data.format}
                </div>
              </div>
              <div className="rounded-[12px] border border-separator-border bg-background-primary-default px-3.5 py-2.5">
                <div className="text-[11px] font-medium text-text-tertiary">File Size</div>
                <div className="mt-1 text-[15px] font-semibold tabular-nums text-text-primary">
                  {formatBytes(data.fileSize)}
                </div>
              </div>
              <div className="rounded-[12px] border border-separator-border bg-background-primary-default px-3.5 py-2.5">
                <div className="text-[11px] font-medium text-text-tertiary">{itemLabel}</div>
                <div className="mt-1 text-[15px] font-semibold tabular-nums text-text-primary">
                  {data.tensorCount.toLocaleString()}
                </div>
              </div>
              <div className="rounded-[12px] border border-separator-border bg-background-primary-default px-3.5 py-2.5">
                <div className="text-[11px] font-medium text-text-tertiary">{totalLabel}</div>
                <div
                  className="mt-1 text-[15px] font-semibold tabular-nums text-text-primary"
                  title={data.totalParams.toLocaleString()}
                >
                  {formatCompactCount(data.totalParams)}
                </div>
              </div>
            </div>

            {/* Collapsible Metadata section */}
            {data.metadata.length > 0 && (
              <div className="overflow-hidden rounded-[12px] border border-separator-border bg-background-primary-default">
                <button
                  type="button"
                  onClick={() => setMetaOpen((v) => !v)}
                  aria-expanded={metaOpen}
                  className="flex w-full cursor-pointer items-center justify-between gap-2 px-3.5 py-2 text-left transition-colors hover:bg-background-secondary-default"
                >
                  <div className="flex items-center gap-2">
                    <AppIcon
                      icon={metaOpen ? ChevronDownIcon : ChevronRightIcon}
                      className="size-3.5 shrink-0 text-text-tertiary"
                    />
                    <span className="text-[12.5px] font-medium text-text-primary">Metadata</span>
                    <Counter color="neutral" className="tabular-nums">
                      {data.metadata.length}
                    </Counter>
                  </div>
                  <span className="text-[11.5px] text-text-tertiary">
                    {metaOpen ? "Hide" : "Show"}
                  </span>
                </button>
                {metaOpen && (
                  <div className="max-h-60 overflow-auto border-t border-separator-border scroll-thin">
                    <dl className="divide-y divide-separator-border/60">
                      {data.metadata.map((item, idx) => (
                        <div
                          key={`${item.key}-${idx}`}
                          className="grid grid-cols-1 gap-1 px-3.5 py-2 text-[12px] sm:grid-cols-[minmax(160px,260px)_1fr] sm:gap-3"
                        >
                          <dt className="truncate font-medium text-text-secondary" title={item.key}>
                            {item.key}
                          </dt>
                          <dd className="break-all text-text-primary">{item.value || "-"}</dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                )}
              </div>
            )}

            {/* Truncation warning */}
            {data.truncated && (
              <div className="flex items-center gap-2 rounded-[10px] border border-separator-border bg-background-secondary-default px-3 py-2 text-[12px] text-text-secondary">
                <AppIcon icon={TriangleAlertIcon} className="size-3.5 shrink-0 text-(--sev-med)" />
                <span>
                  Showing first{" "}
                  <strong className="font-medium tabular-nums text-text-primary">
                    {data.tensors.length.toLocaleString()}
                  </strong>{" "}
                  of{" "}
                  <strong className="font-medium tabular-nums text-text-primary">
                    {data.tensorCount.toLocaleString()}
                  </strong>{" "}
                  {itemPlural}.
                </span>
              </div>
            )}

            {/* Sortable BoardUI table */}
            {filtered.length === 0 ? (
              <div className="rounded-[14px] border border-separator-border bg-background-primary-default p-6 text-center text-[12.5px] text-text-tertiary">
                No {itemPlural} match &ldquo;{query}&rdquo;.
              </div>
            ) : (
              <div className="overflow-x-auto rounded-[14px] border border-separator-border bg-background-primary-default scroll-thin">
                <table className="bui-table bui-table-sm">
                  <thead>
                    <tr>
                      <th className="w-10 !px-2 text-right tabular-nums">#</th>
                      {columns.map((col) => {
                        const active = sortKey === col.key
                        return (
                          <th
                            key={col.key}
                            data-allows-sorting=""
                            onClick={() => toggleSort(col.key)}
                            aria-sort={
                              active ? (sortDir === "asc" ? "ascending" : "descending") : "none"
                            }
                            className={col.align === "right" ? "text-right" : undefined}
                          >
                            <span
                              className={`inline-flex items-center gap-1 ${
                                col.align === "right" ? "justify-end" : ""
                              }`}
                            >
                              <span>{col.label}</span>
                              {active ? (
                                <AppIcon
                                  icon={sortDir === "asc" ? ChevronUpIcon : ChevronDownIcon}
                                  className="size-3.5 text-primary"
                                />
                              ) : (
                                <AppIcon icon={ChevronDownIcon} className="size-3 opacity-30" />
                              )}
                            </span>
                          </th>
                        )
                      })}
                    </tr>
                  </thead>
                  <tbody>
                    {pageRows.map((tensor: TensorEntry, idx: number) => (
                      <tr key={`${tensor.name}-${startOffset + idx}`}>
                        <td className="w-10 !px-2 text-right text-[11.5px] tabular-nums text-text-tertiary">
                          {startOffset + idx + 1}
                        </td>
                        <td className="max-w-[360px] truncate text-[12.5px] font-medium text-text-primary" title={tensor.name}>
                          {tensor.name}
                        </td>
                        <td className="whitespace-nowrap text-[12.5px] tabular-nums text-text-secondary">
                          {formatShape(tensor.shape)}
                        </td>
                        <td className="whitespace-nowrap">
                          <Chip
                            variant="caption"
                            color={dtypeChipColor(tensor.dtype)}
                            className="py-0 text-[11px]"
                          >
                            {tensor.dtype}
                          </Chip>
                        </td>
                        <td className="whitespace-nowrap text-right text-[12.5px] tabular-nums text-text-secondary">
                          {tensor.elements.toLocaleString()}
                        </td>
                        <td className="whitespace-nowrap text-right text-[12.5px] tabular-nums text-text-secondary">
                          {formatBytes(tensor.byteSize)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Pagination Footer */}
      {!loading && data && filtered.length > 0 && (
        <div className="flex h-10 shrink-0 items-center justify-between gap-3 border-t border-separator-border px-4 text-[12px] text-text-tertiary">
          <div className="tabular-nums">
            Showing <strong className="font-medium text-text-primary">{startOffset + 1}</strong>–
            <strong className="font-medium text-text-primary">
              {Math.min(startOffset + pageRows.length, filtered.length)}
            </strong>{" "}
            of <strong className="font-medium text-text-primary">{filtered.length.toLocaleString()}</strong>{" "}
            {filtered.length === 1 ? itemSingular : itemPlural}
          </div>

          <div className="flex items-center gap-1">
            <BuiButton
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
