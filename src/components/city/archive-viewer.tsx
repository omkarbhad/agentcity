"use client"

import { useEffect, useMemo, useState } from "react"
import { RiFileZipLine } from "@remixicon/react"
import { Chip } from "@/components/base/badges/chip"
import { Counter } from "@/components/base/badges/counter"
import { SearchField } from "@/components/base/search-field/search-field"
import { FileIcon } from "./file-icons"
import { inspectArchiveFile, type ArchiveInspectResult } from "@/lib/tauri"

function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 B"
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

export function ArchiveViewer({
  repoUrl,
  filePath,
  path,
}: {
  repoUrl?: string
  filePath?: string
  path?: string
}) {
  const [data, setData] = useState<ArchiveInspectResult | null>(null)
  const [query, setQuery] = useState("")
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    setLoading(true)
    setError(null)
    void inspectArchiveFile({ repoUrl, filePath, path })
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

  const filtered = useMemo(() => {
    const entries = data?.entries ?? []
    const needle = query.trim().toLowerCase()
    if (!needle) return entries
    return entries.filter((e) => e.name.toLowerCase().includes(needle))
  }, [data?.entries, query])

  if (error) {
    return <div className="p-6 text-[13px] text-(--sev-high)">{error}</div>
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--bg) text-(--cream)">
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-(--border-pixel) bg-(--bg-deep)/40 px-3">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <RiFileZipLine className="size-4 shrink-0 text-primary" />
          {data && (
            <Chip variant="caption" color="neutral" className="py-0 text-[10.5px] uppercase">
              {data.format}
            </Chip>
          )}
          <SearchField
            aria-label="Filter archive entries"
            placeholder="Filter archive entries…"
            size="small"
            shape="pill"
            value={query}
            onChange={setQuery}
            className="min-w-[120px] max-w-[220px] flex-1"
            fieldClassName="!h-7 !text-[11.5px]"
          />
          {data && (
            <Counter color="neutral">
              {data.totalEntries.toLocaleString()} {data.totalEntries === 1 ? "entry" : "entries"}
            </Counter>
          )}
        </div>
        {data && (
          <div className="shrink-0 font-mono text-[11px] tabular-nums text-(--muted)">
            {formatBytes(data.fileSize)} → {formatBytes(data.totalUncompressed)}
          </div>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-auto scroll-thin">
        {loading ? (
          <p className="p-6 text-[12.5px] text-(--muted)">Inspecting archive…</p>
        ) : data?.textPreview ? (
          <div className="p-4">
            <p className="mb-2 text-[11.5px] text-(--muted)">
              Decompressed preview{data.truncated ? " (first 256 KB)" : ""}:
            </p>
            <pre className="overflow-x-auto rounded-xl border border-(--border-pixel) bg-(--bg-card) p-4 font-mono text-[12px] leading-relaxed text-(--cream-dark)">
              {data.textPreview}
            </pre>
          </div>
        ) : (
          <div className="divide-y divide-(--border-pixel)/50">
            {filtered.map((entry, idx) => {
              const leaf = entry.name.replace(/\/$/, "").split("/").pop() ?? entry.name
              return (
                <div
                  key={`${entry.name}-${idx}`}
                  className="flex h-8 items-center gap-2.5 px-4 text-[12px] hover:bg-(--bg-card)/60"
                >
                  <FileIcon name={leaf} folder={entry.isDir} className="!size-3.5 shrink-0" />
                  <span className="min-w-0 flex-1 truncate font-mono text-(--cream-dark)">
                    {entry.name}
                  </span>
                  {!entry.isDir && (
                    <span className="shrink-0 font-mono text-[11px] tabular-nums text-(--muted)">
                      {formatBytes(entry.size)}
                    </span>
                  )}
                </div>
              )
            })}
            {data?.truncated && (
              <p className="px-4 py-3 text-[11.5px] text-(--muted)">
                Showing first {data.entries.length.toLocaleString()} of {data.totalEntries.toLocaleString()} entries.
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
