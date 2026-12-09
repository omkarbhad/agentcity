"use client"

import { useEffect, useMemo, useState } from "react"
import { ChevronLeftIcon, ChevronRightIcon, CodeXmlIcon, DatabaseIcon, TableIcon } from "@/components/ui/icons"
import { AppIcon } from "@/components/ui/app-icon"
import { Button as BuiButton } from "@/components/base/buttons/button"
import { Counter } from "@/components/base/badges/counter"
import { SearchField } from "@/components/base/search-field/search-field"
import { ViewerBarSlot } from "./viewer-bar"
import { inspectSqliteFile, type SqliteInspectResult } from "@/lib/tauri"

const PAGE_SIZE = 100

function formatCell(v: unknown): string {
  if (v === null || v === undefined) return "NULL"
  if (typeof v === "string") return v
  return String(v)
}

export function SqliteViewer({
  repoUrl,
  filePath,
  path,
}: {
  repoUrl?: string
  filePath?: string
  path?: string
}) {
  const [data, setData] = useState<SqliteInspectResult | null>(null)
  const [table, setTable] = useState<string | undefined>(undefined)
  const [offset, setOffset] = useState(0)
  const [query, setQuery] = useState("")
  const [showSchema, setShowSchema] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setTable(undefined)
    setOffset(0)
    setQuery("")
  }, [repoUrl, filePath, path])

  useEffect(() => {
    let live = true
    setLoading(true)
    setError(null)
    void inspectSqliteFile({ repoUrl, filePath, path, table, limit: PAGE_SIZE, offset })
      .then((res) => {
        if (!live) return
        setData(res)
        if (!table && res.activeTable) setTable(res.activeTable)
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
  }, [repoUrl, filePath, path, table, offset])

  const activeTableInfo = useMemo(
    () => data?.tables.find((t) => t.name === data.activeTable) ?? null,
    [data]
  )

  const filteredRows = useMemo(() => {
    const rows = data?.rows ?? []
    const needle = query.trim().toLowerCase()
    if (!needle) return rows
    return rows.filter((r) => r.some((cell) => formatCell(cell).toLowerCase().includes(needle)))
  }, [data?.rows, query])

  if (error) {
    return (
      <div className="p-6 text-[13px] text-(--sev-high)">
        {error}
      </div>
    )
  }

  return (
    <div className="flex h-full min-h-0 bg-(--bg) text-(--cream)">
      {/* Tables sidebar */}
      <aside className="flex w-[210px] shrink-0 flex-col border-r border-(--border-pixel) bg-(--bg-deep)/40">
        <div className="flex h-10 shrink-0 items-center justify-between border-b border-(--border-pixel) px-3">
          <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-(--cream)">
            <AppIcon icon={DatabaseIcon} className="size-3.5 text-primary" />
            Tables
          </span>
          <Counter color="neutral">{data?.tables.length ?? 0}</Counter>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-1.5 scroll-thin">
          {(data?.tables ?? []).map((t) => {
            const active = t.name === data?.activeTable
            return (
              <button
                key={t.name}
                type="button"
                onClick={() => {
                  setTable(t.name)
                  setOffset(0)
                }}
                className={`flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[12px] transition-colors ${
                  active
                    ? "bg-(--bg-on) font-medium text-(--cream)"
                    : "text-(--cream-dark) hover:bg-(--bg-raised) hover:text-(--cream)"
                }`}
              >
                <AppIcon icon={TableIcon} className="size-3.5 shrink-0 text-(--muted)" />
                <span className="min-w-0 flex-1 truncate font-mono">{t.name}</span>
                {t.rowCount >= 0 && (
                  <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-(--muted)">
                    {t.rowCount.toLocaleString()}
                  </span>
                )}
              </button>
            )
          })}
          {!loading && (data?.tables.length ?? 0) === 0 && (
            <p className="px-2 py-4 text-[12px] text-(--muted)">No tables found.</p>
          )}
        </div>
      </aside>

      {/* Main rows + schema area */}
      <div className="flex min-w-0 flex-1 flex-col">
        <ViewerBarSlot
          fallback={
            <div className="flex h-9.5 shrink-0 items-center justify-between gap-2 border-b border-(--border-pixel) bg-(--bg-deep)/30 px-3">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <SearchField
                  aria-label="Filter loaded rows"
                  placeholder="Filter rows…"
                  size="small"
                  shape="pill"
                  value={query}
                  onChange={setQuery}
                  className="min-w-[110px] max-w-[200px] flex-1"
                  fieldClassName="!h-7 !text-[11.5px]"
                />
                {data?.activeTable && (
                  <Counter color="neutral">
                    {data.totalRows.toLocaleString()} rows
                  </Counter>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                {activeTableInfo?.sql && (
                  <BuiButton
                    variant={showSchema ? "primary" : "secondary"}
                    size="xs"
                    onClick={() => setShowSchema((v) => !v)}
                  >
                    <AppIcon icon={CodeXmlIcon} className="size-3" />
                    Schema
                  </BuiButton>
                )}
                <BuiButton
                  variant="secondary"
                  size="xs"
                  disabled={offset <= 0 || loading}
                  onClick={() => setOffset((o) => Math.max(0, o - PAGE_SIZE))}
                  aria-label="Previous page"
                >
                  <AppIcon icon={ChevronLeftIcon} className="size-3.5" />
                </BuiButton>
                <span className="font-mono text-[11px] tabular-nums text-(--muted)">
                  {offset + 1}–{Math.min(offset + PAGE_SIZE, data?.totalRows ?? 0)}
                </span>
                <BuiButton
                  variant="secondary"
                  size="xs"
                  disabled={!data || offset + PAGE_SIZE >= data.totalRows || loading}
                  onClick={() => setOffset((o) => o + PAGE_SIZE)}
                  aria-label="Next page"
                >
                  <AppIcon icon={ChevronRightIcon} className="size-3.5" />
                </BuiButton>
              </div>
            </div>
          }
        >
          <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <SearchField
                aria-label="Filter loaded rows"
                placeholder="Filter rows…"
                size="small"
                shape="pill"
                value={query}
                onChange={setQuery}
                className="min-w-[110px] max-w-[200px] flex-1"
                fieldClassName="!h-7 !text-[11.5px]"
              />
              {data?.activeTable && (
                <Counter color="neutral">
                  {data.totalRows.toLocaleString()} rows
                </Counter>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {activeTableInfo?.sql && (
                <BuiButton
                  variant={showSchema ? "primary" : "secondary"}
                  size="xs"
                  onClick={() => setShowSchema((v) => !v)}
                >
                  <AppIcon icon={CodeXmlIcon} className="size-3" />
                  Schema
                </BuiButton>
              )}
              <BuiButton
                variant="secondary"
                size="xs"
                disabled={offset <= 0 || loading}
                onClick={() => setOffset((o) => Math.max(0, o - PAGE_SIZE))}
                aria-label="Previous page"
              >
                <AppIcon icon={ChevronLeftIcon} className="size-3.5" />
              </BuiButton>
              <span className="font-mono text-[11px] tabular-nums text-(--muted)">
                {offset + 1}–{Math.min(offset + PAGE_SIZE, data?.totalRows ?? 0)}
              </span>
              <BuiButton
                variant="secondary"
                size="xs"
                disabled={!data || offset + PAGE_SIZE >= data.totalRows || loading}
                onClick={() => setOffset((o) => o + PAGE_SIZE)}
                aria-label="Next page"
              >
                <AppIcon icon={ChevronRightIcon} className="size-3.5" />
              </BuiButton>
            </div>
          </div>
        </ViewerBarSlot>

        {showSchema && activeTableInfo?.sql && (
          <pre className="shrink-0 overflow-x-auto border-b border-(--border-pixel) bg-(--bg-card) p-3 font-mono text-[11.5px] leading-relaxed text-(--cream-dark)">
            {activeTableInfo.sql}
          </pre>
        )}

        <div className="min-h-0 flex-1 overflow-auto scroll-thin">
          {loading && !data ? (
            <p className="p-6 text-[12.5px] text-(--muted)">Inspecting database…</p>
          ) : data && data.columns.length > 0 ? (
            <table className="w-full border-collapse text-left text-[12px]">
              <thead className="sticky top-0 z-10 bg-(--bg-card) text-[11px] font-semibold text-(--cream-dark)">
                <tr className="border-b border-(--border-pixel)">
                  {data.columns.map((col) => (
                    <th
                      key={col}
                      className="whitespace-nowrap border-r border-(--border-pixel)/60 px-3 py-2 font-mono last:border-r-0"
                    >
                      {col}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-(--border-pixel)/50 font-mono text-[11.5px]">
                {filteredRows.map((row, rIdx) => (
                  <tr key={rIdx} className="hover:bg-(--bg-card)/60">
                    {row.map((cell, cIdx) => {
                      const isNull = cell === null || cell === undefined
                      const isNum = typeof cell === "number"
                      const text = formatCell(cell)
                      return (
                        <td
                          key={cIdx}
                          title={text}
                          className={`max-w-[300px] truncate border-r border-(--border-pixel)/50 px-3 py-1.5 last:border-r-0 ${
                            isNull
                              ? "italic text-(--dim)"
                              : isNum
                                ? "tabular-nums text-(--syn-number)"
                                : "text-(--cream-dark)"
                          }`}
                        >
                          {text}
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="p-6 text-[12.5px] text-(--muted)">Select a table to browse its rows.</p>
          )}
        </div>
      </div>
    </div>
  )
}
