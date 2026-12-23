"use client"

import { useEffect, useMemo, useState } from "react"
import { ChevronLeftIcon } from "@/components/ui/icons"
import { Counter } from "@/components/base/badges/counter"
import { Button } from "@/components/base/buttons/button"
import { inspectDocumentFile, type DocumentInspectResult, type FileTarget } from "@/lib/tauri"
import { formatBytes } from "@/lib/format-bytes"
import { ArchiveViewer } from "./archive-viewer"
import { SpeakButton } from "./speak-button"
import { DataGrid, widthFor, type GridColumn } from "./data-grid"
import { ViewerToolbar, ViewerMessage } from "./viewer-bar"

/** One spreadsheet sheet; its first row names the columns. */
function Sheet({ sheet }: { sheet: DocumentInspectResult["sheets"][number] }) {
  const columns = useMemo<GridColumn[]>(() => {
    const sample = sheet.rows.slice(0, 100)
    const count = Math.max(0, ...sample.map((row) => row.length))
    return Array.from({ length: count }, (_, i) => {
      const label = sheet.rows[0][i] || `Column ${i + 1}`
      return { id: String(i), label, width: widthFor(label, sample.map((row) => row[i] ?? "")) }
    })
  }, [sheet])
  if (sheet.rows.length === 0) return <ViewerMessage>This sheet is empty.</ViewerMessage>
  return (
    <DataGrid
      label={sheet.name}
      columns={columns}
      rowCount={sheet.rows.length - 1}
      cell={(row, column) => {
        const value = sheet.rows[row + 1]?.[column]
        return value ? <span className="truncate" title={value}>{value}</span> : <span className="text-(--dim)">-</span>
      }}
    />
  )
}

/** A Word, PowerPoint, OpenDocument or RTF file as text, or a spreadsheet as a grid. */
export function DocViewer({
  repoUrl,
  filePath,
  path,
  displayPath,
}: FileTarget & { displayPath?: string }) {
  const [data, setData] = useState<DocumentInspectResult | null>(null)
  const [activeSheet, setActiveSheet] = useState(0)
  const [inspectZip, setInspectZip] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [copiedText, setCopiedText] = useState(false)

  useEffect(() => {
    let live = true
    setLoading(true)
    setError(null)
    setActiveSheet(0)
    setInspectZip(false)
    void inspectDocumentFile({ repoUrl, filePath, path })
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

  const isZipBacked = data ? ["docx", "xlsx", "pptx", "odt"].includes(data.format) : false
  const pathToCopy = displayPath ?? filePath ?? path ?? ""

  if (inspectZip) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <ViewerToolbar>
          <Button variant="quiet" size="xs" leadingIcon={ChevronLeftIcon} onClick={() => setInspectZip(false)}>
            Back to the document
          </Button>
        </ViewerToolbar>
        <div className="min-h-0 flex-1">
          <ArchiveViewer repoUrl={repoUrl} filePath={filePath} path={path} />
        </div>
      </div>
    )
  }

  if (error) {
    return <ViewerMessage error>{error}</ViewerMessage>
  }

  const sheet = data?.sheets[activeSheet]
  const hasText = sheet ? sheet.rows.length > 0 : Boolean(data?.plainText.trim())

  const controls = data && (
    <>
      <Counter>{formatBytes(data.fileSize)}</Counter>
      {data.sheets.length > 0 && (
        <Counter>
          {data.sheets.length} {data.sheets.length === 1 ? "sheet" : "sheets"}
        </Counter>
      )}
      {sheet && (
        <Counter>
          {sheet.truncated ? "First " : ""}
          {Math.max(0, sheet.rows.length - 1).toLocaleString()} rows
        </Counter>
      )}
      <span className="flex-1" />
      {isZipBacked && (
        <Button variant="quiet" size="xs" onClick={() => setInspectZip(true)} title="The XML and media files inside">
          Contents
        </Button>
      )}
      {hasText && (
        <Button
          variant="quiet"
          size="xs"
          onClick={() => {
            void navigator.clipboard.writeText(sheet ? sheet.rows.map((row) => row.join("\t")).join("\n") : data.plainText).then(() => {
              setCopiedText(true)
              window.setTimeout(() => setCopiedText(false), 1500)
            })
          }}
        >
          {copiedText ? "Copied" : "Copy text"}
        </Button>
      )}
      {data.plainText.trim() && <SpeakButton text={data.plainText} fileKey={pathToCopy || "doc"} />}
    </>
  )

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--bg) text-(--cream)">
      <ViewerToolbar>{controls}</ViewerToolbar>

      {/* Spreadsheet sheet tabs */}
      {data && data.sheets.length > 1 && (
        <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-(--border-pixel) bg-(--bg-deep)/20 px-3 py-1.5">
          {data.sheets.map((s, idx) => (
            <button
              key={`${s.name}-${idx}`}
              type="button"
              onClick={() => setActiveSheet(idx)}
              className={`h-6 shrink-0 rounded-md px-2.5 text-[12px] transition-colors ${
                idx === activeSheet
                  ? "bg-(--bg-raised) font-medium text-(--cream)"
                  : "text-(--muted) hover:bg-(--bg-card) hover:text-(--cream)"
              }`}
            >
              {s.name}
            </button>
          ))}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-auto scroll-thin">
        {loading ? (
          <p className="p-6 text-[12.5px] text-(--muted)">Reading document…</p>
        ) : sheet ? (
          <Sheet key={activeSheet} sheet={sheet} />
        ) : data && data.blocks.length > 0 ? (
          <article className="mx-auto max-w-[820px] space-y-3.5 px-8 py-8 font-sans">
            {data.blocks.map((block, idx) => {
              if (block.kind === "slide") {
                return (
                  <p
                    key={idx}
                    className="mt-6 border-b border-(--border-pixel) pb-1.5 text-[12px] text-(--muted) first:mt-0"
                  >
                    {block.text}
                  </p>
                )
              }
              if (block.kind === "heading") {
                const lvl = block.level ?? 2
                if (lvl === 1) {
                  return (
                    <h1 key={idx} className="mt-6 border-b border-(--border-pixel) pb-2 text-[1.75rem] font-semibold text-(--md-heading) first:mt-0">
                      {block.text}
                    </h1>
                  )
                }
                if (lvl === 2) {
                  return (
                    <h2 key={idx} className="mt-6 text-[1.3rem] font-semibold text-(--md-heading)">
                      {block.text}
                    </h2>
                  )
                }
                return (
                  <h3 key={idx} className="mt-4 text-[1.05rem] font-semibold text-(--md-heading)">
                    {block.text}
                  </h3>
                )
              }
              if (block.kind === "list_item") {
                return (
                  <div key={idx} className="flex gap-2.5 pl-3 text-[0.9375rem] leading-[1.68] text-(--md-prose)">
                    <span className="text-(--muted)">•</span>
                    <span>{block.text}</span>
                  </div>
                )
              }
              if (block.kind === "table" && block.rows && block.rows.length > 0) {
                return (
                  <div key={idx} className="my-4 overflow-x-auto border-y border-(--border-pixel)">
                    <table className="w-full border-collapse text-[13px]">
                      <thead>
                        <tr className="border-b border-(--border-pixel)">
                          {block.rows[0].map((cell, cIdx) => (
                            <th
                              key={cIdx}
                              className="px-3 py-2 text-left font-semibold text-(--md-heading) first:pl-0"
                            >
                              {cell}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-(--border-pixel)">
                        {block.rows.slice(1).map((row, rIdx) => (
                          <tr key={rIdx}>
                            {row.map((cell, cIdx) => (
                              <td
                                key={cIdx}
                                className="px-3 py-2 text-(--md-prose) first:pl-0"
                              >
                                {cell}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )
              }
              return (
                <p key={idx} className="text-[0.9375rem] leading-[1.68] text-(--md-prose)">
                  {block.text}
                </p>
              )
            })}
          </article>
        ) : (
          <p className="p-6 text-[12.5px] text-(--muted)">No readable text content found in this document.</p>
        )}
      </div>
    </div>
  )
}
