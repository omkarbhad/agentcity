"use client"

import { useEffect, useMemo, useState } from "react"
import { Chip, type ChipColor } from "@/components/base/badges/chip"
import { Counter } from "@/components/base/badges/counter"
import { Button } from "@/components/base/buttons/button"
import { AppIcon } from "@/components/ui/app-icon"
import { CheckIcon, CopyIcon } from "@/components/ui/icons"
import { formatBytes } from "@/lib/format-bytes"
import { inspectTensorFile, type FileTarget } from "@/lib/tauri"
import { DataGrid, widthFor, type GridColumn, type GridSort } from "./data-grid"
import { ViewerMessage, ViewerSearch, ViewerToolbar } from "./viewer-bar"

type TensorFile = Awaited<ReturnType<typeof inspectTensorFile>>
type Tensor = TensorFile["tensors"][number]

const formatShape = (shape: number[]) => `[${shape.join(", ")}]`

function compactCount(value: number): string {
  if (value >= 1e12) return `${(value / 1e12).toFixed(2)}T`
  if (value >= 1e9) return `${(value / 1e9).toFixed(1)}B`
  if (value >= 1e6) return `${(value / 1e6).toFixed(1)}M`
  if (value >= 1e3) return `${(value / 1e3).toFixed(1)}K`
  return value.toLocaleString()
}

function dtypeColor(dtype: string): ChipColor {
  const upper = dtype.trim().toUpperCase()
  if (/^(F64|F32|FLOAT64|FLOAT32|FLOAT|DOUBLE)/.test(upper)) return "blue"
  if (/^(BF16|F16|FLOAT16|BFLOAT16|HALF)/.test(upper)) return "cyan"
  if (/^(Q|IQ|NF|FP8|F8|MXFP)/.test(upper)) return "orange"
  if (/^(I8|I16|I32|I64|U8|U16|U32|U64|INT|UINT|BYTE)/.test(upper)) return "purple"
  if (/^(BOOL|UTF8|STRING|STR|BINARY|LIST|STRUCT)/.test(upper)) return "lime"
  return "neutral"
}

const COMPARE: Record<string, (a: Tensor, b: Tensor) => number> = {
  name: (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }),
  shape: (a, b) => a.shape.length - b.shape.length || a.elements - b.elements,
  dtype: (a, b) => a.dtype.localeCompare(b.dtype, undefined, { sensitivity: "base" }),
  elements: (a, b) => a.elements - b.elements,
  size: (a, b) => a.byteSize - b.byteSize,
}

/** The tensors of a model file, or the columns of a Parquet file. */
export function TensorViewer({ repoUrl, filePath, path }: FileTarget) {
  const [file, setFile] = useState<TensorFile | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState("")
  const [sort, setSort] = useState<GridSort | null>(null)
  const [showMetadata, setShowMetadata] = useState(false)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    let live = true
    setFile(null)
    setError(null)
    inspectTensorFile({ repoUrl, filePath, path })
      .then((read) => live && setFile(read))
      .catch((e: unknown) => live && setError(e instanceof Error ? e.message : String(e)))
    return () => {
      live = false
    }
  }, [repoUrl, filePath, path])

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const found = (file?.tensors ?? []).filter((t) =>
      `${t.name}\n${t.dtype}\n${formatShape(t.shape)}`.toLowerCase().includes(needle),
    )
    if (!sort) return found
    const direction = sort.descending ? -1 : 1
    return [...found].sort((a, b) => direction * COMPARE[sort.column](a, b))
  }, [file, query, sort])

  const columns = useMemo<GridColumn[]>(() => {
    const sample = (file?.tensors ?? []).slice(0, 200)
    return [
      { id: "name", label: "Name", width: Math.max(220, widthFor("Name", sample.map((t) => t.name))) },
      { id: "shape", label: "Shape", width: widthFor("Shape", sample.map((t) => formatShape(t.shape))) },
      { id: "dtype", label: "Type", width: 96 },
      { id: "elements", label: "Elements", width: 130, align: "right" },
      { id: "size", label: "Size", width: 100, align: "right" },
    ]
  }, [file])

  if (error) return <ViewerMessage error>{error}</ViewerMessage>
  if (!file) return <ViewerMessage>Reading the file…</ViewerMessage>

  const isTable = /parquet|arrow|feather|ipc|orc/i.test(file.format)
  const noun = isTable ? "columns" : "tensors"

  const copyJson = () =>
    void navigator.clipboard.writeText(JSON.stringify({ ...file, tensors: rows }, null, 2)).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    })

  const cell = (row: number, column: number) => {
    const tensor = rows[row]
    if (!tensor) return undefined
    switch (columns[column].id) {
      case "name":
        return <span className="truncate text-(--cream)" title={tensor.name}>{tensor.name}</span>
      case "shape":
        return <span className="truncate tabular-nums">{formatShape(tensor.shape)}</span>
      case "dtype":
        return <Chip variant="caption" color={dtypeColor(tensor.dtype)} className="py-0 text-[11px]">{tensor.dtype}</Chip>
      case "elements":
        return <span className="tabular-nums">{tensor.elements.toLocaleString()}</span>
      default:
        return <span className="tabular-nums">{formatBytes(tensor.byteSize)}</span>
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--bg) text-(--cream)">
      <ViewerToolbar>
        <ViewerSearch
          aria-label={`Filter ${noun}`}
          placeholder={`Filter ${noun}…`}
          value={query}
          onChange={setQuery}
          className="w-[172px]"
        />
        <Counter color="neutral" className="shrink-0 tabular-nums">
          {query.trim() ? `${rows.length.toLocaleString()} / ` : file.truncated ? `First ${rows.length.toLocaleString()} of ` : ""}
          {file.tensorCount.toLocaleString()} {noun}
        </Counter>
        <Chip variant="caption" color="blue" className="shrink-0 py-0 text-[10.5px] uppercase">
          {file.format}
        </Chip>
        <span className="shrink-0 text-[11.5px] tabular-nums text-(--muted)" title={file.totalParams.toLocaleString()}>
          {compactCount(file.totalParams)} {isTable ? "rows" : "parameters"} · {formatBytes(file.fileSize)}
        </span>
        <span className="flex-1" />
        {file.metadata.length > 0 && (
          <Button variant="quiet" size="xs" aria-expanded={showMetadata} onClick={() => setShowMetadata((shown) => !shown)}>
            {showMetadata ? "Hide metadata" : `Metadata (${file.metadata.length})`}
          </Button>
        )}
        <Button variant="quiet" size="xs" onClick={copyJson}>
          <AppIcon icon={copied ? CheckIcon : CopyIcon} className={copied ? "size-3.5 text-(--sev-ok)" : "size-3.5"} />
          {copied ? "Copied" : "Copy JSON"}
        </Button>
      </ViewerToolbar>

      {showMetadata && (
        <dl className="max-h-[40%] shrink-0 overflow-auto border-b border-(--border-pixel) bg-(--bg-card) text-[12px] scroll-thin">
          {file.metadata.map((item, i) => (
            <div key={i} className="flex gap-3 border-b border-(--border-pixel)/50 px-4 py-1.5 last:border-0">
              <dt className="w-52 shrink-0 truncate text-(--muted)" title={item.key}>{item.key}</dt>
              <dd className="min-w-0 break-words text-(--cream-dark)">{item.value || "-"}</dd>
            </div>
          ))}
        </dl>
      )}

      {rows.length === 0 ? (
        <ViewerMessage>{query.trim() ? `No ${noun} match.` : `No ${noun} in this file.`}</ViewerMessage>
      ) : (
        <div className="min-h-0 flex-1">
          <DataGrid
            label={noun}
            columns={columns}
            rowCount={rows.length}
            cell={cell}
            sort={sort}
            onSort={setSort}
            resetKey={`${query}\n${sort?.column}\n${sort?.descending}`}
          />
        </div>
      )}
    </div>
  )
}
