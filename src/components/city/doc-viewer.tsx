"use client"

import { useEffect, useState } from "react"
import { CheckIcon, CopyIcon, FileDocIcon, FileZipIcon } from "@/components/ui/icons"
import { AppIcon } from "@/components/ui/app-icon"
import { Chip } from "@/components/base/badges/chip"
import { Counter } from "@/components/base/badges/counter"
import { Button as BuiButton } from "@/components/base/buttons/button"
import { inspectDocumentFile, type DocumentInspectResult } from "@/lib/tauri"
import { ArchiveViewer } from "./archive-viewer"
import { SpeakButton } from "./speak-button"
import { ViewerBarSlot } from "./viewer-bar"

function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 B"
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function DocViewer({
  repoUrl,
  filePath,
  path,
  displayPath,
}: {
  repoUrl?: string
  filePath?: string
  path?: string
  displayPath?: string
}) {
  const [data, setData] = useState<DocumentInspectResult | null>(null)
  const [activeSheet, setActiveSheet] = useState(0)
  const [inspectZip, setInspectZip] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [copiedText, setCopiedText] = useState(false)
  const [copiedPath, setCopiedPath] = useState(false)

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
        <div className="flex h-9 shrink-0 items-center justify-between border-b border-(--border-pixel) bg-(--bg-card)/60 px-3 text-[12px]">
          <span className="text-(--muted)">Inspecting underlying Office archive contents</span>
          <BuiButton variant="secondary" size="xs" onClick={() => setInspectZip(false)}>
            Back to document view
          </BuiButton>
        </div>
        <div className="min-h-0 flex-1">
          <ArchiveViewer repoUrl={repoUrl} filePath={filePath} path={path} />
        </div>
      </div>
    )
  }

  if (error) {
    return <div className="p-6 text-[13px] text-(--sev-high)">{error}</div>
  }

  const sheet = data?.sheets[activeSheet]

  const controls = (
    <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
      <div className="flex min-w-0 items-center gap-1.5">
        {data && (
          <Chip variant="caption" color="neutral" className="py-0 text-[10.5px] uppercase">
            {data.format}
          </Chip>
        )}
        {data && (
          <span className="shrink-0 font-mono text-[11px] tabular-nums text-(--muted)">
            {formatBytes(data.fileSize)}
          </span>
        )}
        {data && data.sheets.length > 0 && (
          <Counter color="neutral">
            {data.sheets.length} {data.sheets.length === 1 ? "sheet" : "sheets"}
          </Counter>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {data && data.plainText.trim().length > 0 && (
          <BuiButton
            variant="secondary"
            size="xs"
            onClick={() => {
              void navigator.clipboard.writeText(data.plainText).then(() => {
                setCopiedText(true)
                window.setTimeout(() => setCopiedText(false), 1500)
              })
            }}
          >
            <AppIcon icon={copiedText ? CheckIcon : CopyIcon} className={copiedText ? "size-3 text-(--sev-ok)" : "size-3"} />
            {copiedText ? "Copied" : "Copy text"}
          </BuiButton>
        )}
        {isZipBacked && (
          <BuiButton variant="secondary" size="xs" onClick={() => setInspectZip(true)} title="Browse inner XML/media files">
            <AppIcon icon={FileZipIcon} className="size-3" />
            Contents
          </BuiButton>
        )}
      </div>
    </div>
  )

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--bg) text-(--cream)">
      <ViewerBarSlot
        fallback={
          <div className="flex h-9.5 shrink-0 items-center justify-between gap-2 border-b border-(--border-pixel) bg-(--bg-deep)/40 px-3">
            <AppIcon icon={FileDocIcon} className="size-4 shrink-0 text-primary" />
            {controls}
            <div className="flex shrink-0 items-center gap-1.5">
              {data && data.plainText.trim().length > 0 && (
                <SpeakButton text={data.plainText} fileKey={pathToCopy || "doc"} />
              )}
              {pathToCopy && (
                <BuiButton
                  variant="secondary"
                  size="xs"
                  onClick={() => {
                    void navigator.clipboard.writeText(pathToCopy).then(() => {
                      setCopiedPath(true)
                      window.setTimeout(() => setCopiedPath(false), 1500)
                    })
                  }}
                  title="Copy file path"
                >
                  <AppIcon icon={copiedPath ? CheckIcon : CopyIcon} className={copiedPath ? "size-3 text-(--sev-ok)" : "size-3"} />
                  {copiedPath ? "Copied" : "Copy path"}
                </BuiButton>
              )}
            </div>
          </div>
        }
      >
        {controls}
      </ViewerBarSlot>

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
          <div className="min-w-0">
            {sheet.rows.length === 0 ? (
              <p className="p-6 text-[12.5px] text-(--muted)">This sheet is empty.</p>
            ) : (
              <table className="w-full border-collapse text-left text-[12px]">
                <thead className="sticky top-0 z-10 bg-(--bg-card) text-[11px] font-semibold text-(--cream-dark)">
                  <tr className="border-b border-(--border-pixel)">
                    <th className="w-10 border-r border-(--border-pixel)/60 px-2.5 py-2 text-right font-mono text-(--dim)">#</th>
                    {sheet.rows[0].map((col, idx) => (
                      <th
                        key={idx}
                        className="whitespace-nowrap border-r border-(--border-pixel)/60 px-3 py-2 last:border-r-0"
                      >
                        {col || `Col ${idx + 1}`}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-(--border-pixel)/50 font-mono text-[11.5px]">
                  {sheet.rows.slice(1).map((row, rIdx) => (
                    <tr key={rIdx} className="hover:bg-(--bg-card)/60">
                      <td className="border-r border-(--border-pixel)/50 px-2.5 py-1.5 text-right tabular-nums text-(--dim)">
                        {rIdx + 1}
                      </td>
                      {sheet.rows[0].map((_, cIdx) => (
                        <td
                          key={cIdx}
                          title={row[cIdx] ?? ""}
                          className="max-w-[320px] truncate border-r border-(--border-pixel)/50 px-3 py-1.5 text-(--cream-dark) last:border-r-0"
                        >
                          {row[cIdx] || <span className="text-(--dim)">—</span>}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {sheet.truncated && (
              <p className="px-4 py-3 text-[11.5px] text-(--muted)">Showing first 500 rows of this sheet.</p>
            )}
          </div>
        ) : data && data.blocks.length > 0 ? (
          <article className="mx-auto max-w-[820px] space-y-3.5 px-8 py-8 font-sans">
            {data.blocks.map((block, idx) => {
              if (block.kind === "slide") {
                return (
                  <div
                    key={idx}
                    className="mt-6 flex items-center gap-2 border-b border-(--border-pixel) pb-1.5 first:mt-0"
                  >
                    <Chip variant="caption" color="neutral" className="py-0 text-[11px]">
                      {block.text}
                    </Chip>
                  </div>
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
                  <div key={idx} className="my-4 overflow-x-auto rounded-[8px] border border-(--border-pixel)">
                    <table className="w-full border-collapse text-[13px]">
                      <thead className="bg-(--bg-card)">
                        <tr className="border-b border-(--border-pixel)">
                          {block.rows[0].map((cell, cIdx) => (
                            <th
                              key={cIdx}
                              className="border-r border-(--border-pixel) px-3 py-2 text-left font-semibold text-(--md-heading) last:border-r-0"
                            >
                              {cell}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-(--border-pixel)">
                        {block.rows.slice(1).map((row, rIdx) => (
                          <tr key={rIdx} className="even:bg-(--bg-card)/35">
                            {row.map((cell, cIdx) => (
                              <td
                                key={cIdx}
                                className="border-r border-(--border-pixel) px-3 py-2 text-(--md-prose) last:border-r-0"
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
