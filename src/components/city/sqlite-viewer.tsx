"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { Counter } from "@/components/base/badges/counter"
import { Button } from "@/components/base/buttons/button"
import { AppIcon } from "@/components/ui/app-icon"
import { CodeXmlIcon, DatabaseIcon, TableIcon } from "@/components/ui/icons"
import { useRowChunks } from "@/lib/row-chunks"
import {
  countSqliteRows,
  listSqliteTables,
  openSqliteRows,
  readSqliteRows,
  type FileTarget,
  type SqliteCell,
  type SqliteSelection,
  type SqliteTableInfo,
} from "@/lib/tauri"
import { useDebounced } from "@/lib/use-debounced"
import { DataGrid, widthFor, type GridSort } from "./data-grid"
import { GoToRow } from "./go-to-row"
import { ViewerMessage, ViewerSearch, ViewerToolbar } from "./viewer-bar"
import type { VirtualListHandle } from "./virtual-list"

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Browses the tables of a SQLite file, however many rows they hold. */
export function SqliteViewer({ repoUrl, filePath, path }: FileTarget) {
  const file = useMemo(() => ({ repoUrl, filePath, path }), [repoUrl, filePath, path])
  const [tables, setTables] = useState<SqliteTableInfo[] | null>(null)
  const [counts, setCounts] = useState<Record<string, number>>({})
  const [table, setTable] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    setTables(null)
    setCounts({})
    setTable(null)
    setError(null)
    const load = async () => {
      const found = await listSqliteTables(file)
      if (!live) return
      setTables(found)
      setTable(found[0]?.name ?? null)
      // One at a time, so a big file is not read from many places at once.
      for (const { name } of found) {
        const rows = await countSqliteRows(file, name).catch(() => null)
        if (!live) return
        if (rows !== null) setCounts((all) => ({ ...all, [name]: rows }))
      }
    }
    load().catch((e: unknown) => live && setError(errorText(e)))
    return () => {
      live = false
    }
  }, [file])

  if (error) return <ViewerMessage error>{error}</ViewerMessage>
  if (!tables) return <ViewerMessage>Opening database…</ViewerMessage>

  return (
    <div className="flex h-full min-h-0 bg-(--bg) text-(--cream)">
      <aside className="flex w-[210px] shrink-0 flex-col border-r border-(--border-pixel) bg-(--bg-deep)/40">
        <div className="flex h-10 shrink-0 items-center justify-between border-b border-(--border-pixel) px-3">
          <span className="inline-flex items-center gap-1.5 text-[12px] font-medium">
            <AppIcon icon={DatabaseIcon} className="size-3.5 text-(--muted)" />
            Tables
          </span>
          <Counter>{tables.length}</Counter>
        </div>
        <nav aria-label="Tables" className="min-h-0 flex-1 overflow-y-auto p-1.5 scroll-thin">
          {tables.map(({ name }) => (
            <button
              key={name}
              type="button"
              aria-current={name === table ? "true" : undefined}
              title={name}
              onClick={() => setTable(name)}
              className={`flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[12px] transition-colors ${
                name === table
                  ? "bg-(--bg-on) font-medium text-(--cream)"
                  : "text-(--cream-dark) hover:bg-(--bg-raised) hover:text-(--cream)"
              }`}
            >
              <AppIcon icon={TableIcon} className="size-3.5 shrink-0 text-(--muted)" />
              <span className="min-w-0 flex-1 truncate">{name}</span>
              <span className="shrink-0 text-[10.5px] tabular-nums text-(--muted)">
                {counts[name]?.toLocaleString()}
              </span>
            </button>
          ))}
        </nav>
      </aside>
      {table === null ? (
        <ViewerMessage>This database has no tables.</ViewerMessage>
      ) : (
        <TableRows key={table} file={file} table={table} counted={counts[table]} sql={tables.find((t) => t.name === table)?.sql ?? null} />
      )}
    </div>
  )
}

interface TableRowsProps {
  file: FileTarget
  table: string
  /** Rows in the whole table, once the list on the left knows. */
  counted: number | undefined
  sql: string | null
}

function TableRows({ file, table, counted, sql }: TableRowsProps) {
  const [query, setQuery] = useState("")
  const [sort, setSort] = useState<GridSort | null>(null)
  const [showSchema, setShowSchema] = useState(false)
  const [columns, setColumns] = useState<{ name: string; width: number }[]>([])
  const [opened, setOpened] = useState<{ key: string; total: number; truncated: boolean } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const grid = useRef<VirtualListHandle>(null)

  const settledQuery = useDebounced(query.trim())
  const selection = useMemo<SqliteSelection>(
    () => ({ table, query: settledQuery, sort: sort ?? undefined }),
    [table, settledQuery, sort],
  )
  const key = JSON.stringify(selection)

  const rows = useRowChunks<SqliteCell[]>(async (offset, limit) => {
    const page = await readSqliteRows(file, selection, offset, limit)
    // Keep the first widths, so columns do not jump while scrolling or searching.
    setColumns((current) =>
      current.length > 0
        ? current
        : page.columns.map((name, i) => ({
            name,
            width: widthFor(name, page.rows.map((row) => String(row[i] ?? "NULL"))),
          })),
    )
    return page.rows
  }, key)

  useEffect(() => {
    let live = true
    setError(null)
    openSqliteRows(file, selection)
      .then((result) => live && setOpened({ key, ...result }))
      .catch((e: unknown) => live && setError(errorText(e)))
    return () => {
      live = false
    }
  }, [file, selection, key])

  const ready = opened?.key === key ? opened : null
  // The first rows of a whole table show at once, before it has been counted.
  const isWhole = settledQuery === "" && sort === null
  const canRead = ready !== null || isWhole
  useEffect(() => {
    if (canRead) rows.want(0, 1)
  }, [rows, canRead])
  const total = ready?.total ?? (isWhole ? counted : undefined)
  const count = total ?? rows.loadedFromStart
  const failure = error ?? rows.error

  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <ViewerToolbar>
        <ViewerSearch
          aria-label="Search the whole table"
          placeholder="Search table…"
          value={query}
          onChange={setQuery}
          isLoading={query.trim() !== "" && !ready && !failure}
          className="w-[180px]"
        />
        <Counter className="shrink-0 tabular-nums">
          {total !== undefined ? `${ready?.truncated ? "First " : ""}${total.toLocaleString()} rows` : canRead ? "Counting…" : "Searching…"}
        </Counter>
        <span className="flex-1" />
        <GoToRow count={count} onGo={(row) => grid.current?.showRow(row)} />
        {sql && (
          <Button
            variant={showSchema ? "primary" : "secondary"}
            size="xs"
            aria-pressed={showSchema}
            onClick={() => setShowSchema((shown) => !shown)}
          >
            <AppIcon icon={CodeXmlIcon} className="size-3" />
            Schema
          </Button>
        )}
      </ViewerToolbar>

      {showSchema && sql && (
        <pre className="max-h-[40%] shrink-0 overflow-auto border-b border-(--border-pixel) bg-(--bg-card) p-3 font-mono text-[11.5px] leading-relaxed text-(--cream-dark) scroll-thin">
          {sql}
        </pre>
      )}

      {failure ? (
        <ViewerMessage error>{failure}</ViewerMessage>
      ) : columns.length === 0 ? (
        <ViewerMessage>Reading rows…</ViewerMessage>
      ) : (
        <div className="relative min-h-0 flex-1">
          <DataGrid
            resetKey={key}
            ref={grid}
            label={`Rows of ${table}`}
            columns={columns.map(({ name, width }) => ({ id: name, label: name, width }))}
            rowCount={count}
            cell={(row, column) => {
              const cells = rows.at(row)
              return cells && <Cell value={cells[column]} />
            }}
            sort={sort}
            onSort={setSort}
            // Until the length is known the list grows as you scroll.
            onRows={(first, end) => rows.want(first, total === undefined && end >= count && !rows.reachedEnd ? end + 1 : end)}
          />
          {ready?.total === 0 && (
            <div className="pointer-events-none absolute inset-0 flex">
              <ViewerMessage>{settledQuery ? "No rows match." : "This table is empty."}</ViewerMessage>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function Cell({ value }: { value: SqliteCell | undefined }) {
  if (value === null || value === undefined) return <span className="italic text-(--dim)">NULL</span>
  const text = String(value)
  return (
    <span title={text} className={`truncate ${typeof value === "number" ? "tabular-nums text-(--syn-number)" : ""}`}>
      {text}
    </span>
  )
}
