import { useEffect, useMemo, useState } from "react"
import { findRecords, openRecords, readRecords, type FileTarget, type RecordFilter } from "./tauri"
import { useRowChunks } from "./row-chunks"

/** Text rows are either already in memory or read from disk as they come on screen. */
export type TextSource = { text: string } | { file: FileTarget }

export type LogLevel = NonNullable<RecordFilter["level"]>

const LEVEL_RE =
  /\b(?:(FATAL|CRITICAL|CRIT|PANIC|EMERG|ALERT|ERROR|ERR)|(WARNING|WARN)|(INFO|NOTICE)|(DEBUG|TRACE|VERBOSE))\b/i

/** The first level word in a line decides its level; `records.rs` does the same for files on disk. */
export function logLevel(line: string): LogLevel | null {
  const match = LEVEL_RE.exec(line)
  if (!match) return null
  return match[1] ? "error" : match[2] ? "warn" : match[3] ? "info" : "debug"
}

/** A quote opens a cell only at its start, so a stray `5"` stays plain text. */
function opensCell(text: string, at: number): boolean {
  return at === 0 || ",;|\t\n\r".includes(text[at - 1])
}

/** Splits text into lines; with `quoted`, a line break inside a quoted cell does not end the row. */
export function splitRows(text: string, quoted: boolean): string[] {
  const body = text.startsWith("\uFEFF") ? text.slice(1) : text
  const rows: string[] = []
  let start = 0
  let inQuotes = false
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]
    if (ch === "\n" && !inQuotes) {
      rows.push(body.slice(start, body[i - 1] === "\r" ? Math.max(start, i - 1) : i))
      start = i + 1
    } else if (quoted && ch === '"') {
      if (!inQuotes) inQuotes = opensCell(body, i)
      else if (body[i + 1] === '"') i++
      else inQuotes = false
    }
  }
  if (start < body.length) rows.push(body.slice(start))
  return rows
}

export function splitCells(row: string, delimiter: string): string[] {
  const cells: string[] = []
  let cell = ""
  let inQuotes = false
  for (let i = 0; i < row.length; i++) {
    const ch = row[i]
    if (inQuotes) {
      if (ch !== '"') cell += ch
      else if (row[i + 1] === '"') {
        cell += '"'
        i++
      } else inQuotes = false
    } else if (ch === '"' && opensCell(row, i)) inQuotes = true
    else if (ch === delimiter) {
      cells.push(cell)
      cell = ""
    } else cell += ch
  }
  cells.push(cell)
  return cells
}

/** `splitCells` that remembers recent rows, since a grid asks for one cell at a time. */
export function cellSplitter(delimiter: string): (row: string) => string[] {
  const recent = new Map<string, string[]>()
  return (row) => {
    let cells = recent.get(row)
    if (!cells) {
      if (recent.size >= 500) recent.clear()
      cells = splitCells(row, delimiter)
      recent.set(row, cells)
    }
    return cells
  }
}

export interface TextRow {
  /** Position in the file, from 0. */
  row: number
  text: string
}

export interface TextRows {
  /** Rows that match the filter; null while the file is being counted or searched. */
  count: number | null
  /** Rows in the file, without the header. */
  total: number | null
  /** The first row, when `header` was asked for; null until it is read. */
  header: string | null
  /** Only the first million matches are listed. */
  truncated: boolean
  error: string | null
  at: (index: number) => TextRow | undefined
  want: (first: number, end: number) => void
  /** Full text of the given rows, by position in the file. */
  read: (rows: number[]) => Promise<string[]>
  /** Every matching row, when the text is in memory. */
  all: TextRow[] | null
}

interface Options {
  /** Rows can hold quoted line breaks, as in a CSV. */
  quoted?: boolean
  /** The first row is a header, not data. */
  header?: boolean
  /** Leaves out empty rows of text in memory. */
  skipBlank?: boolean
}

/** The rows of a text that match a filter, whether it is in memory or a file too big for it. */
export function useTextRows(source: TextSource, filter: RecordFilter, options: Options = {}): TextRows {
  const { quoted = false, skipBlank = false } = options
  const skip = options.header ? 1 : 0
  const text = "text" in source ? source.text : null
  const file = "file" in source ? source.file : null
  const fileKey = file ? JSON.stringify([file.repoUrl, file.filePath, file.path]) : ""
  const query = filter.query.trim()
  const { level } = filter
  const filtered = query !== "" || level !== undefined

  const inMemory = useMemo(() => {
    if (text === null) return null
    const rows = splitRows(text, quoted).map((text, row) => ({ row, text }))
    return skipBlank ? rows.filter((r) => r.text.trim() !== "") : rows
  }, [text, quoted, skipBlank])
  const body = useMemo(() => (inMemory && skip ? inMemory.slice(skip) : inMemory), [inMemory, skip])

  const all = useMemo(() => {
    if (!body || !filtered) return body
    const needle = query.toLowerCase()
    return body.filter((r) => (!level || logLevel(r.text) === level) && r.text.toLowerCase().includes(needle))
  }, [body, filtered, query, level])

  const [total, setTotal] = useState<number | null>(null)
  const [firstRow, setFirstRow] = useState<string | null>(null)
  const [matches, setMatches] = useState<{ rows: number[]; truncated: boolean } | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!file) return
    let live = true
    setTotal(null)
    setFirstRow(null)
    setError(null)
    const open = async () => {
      const opened = await openRecords(file, quoted)
      if (skip && live) setFirstRow((await readRecords(file, quoted, [0]))[0] ?? "")
      if (live) setTotal(opened.total)
    }
    open().catch((e: unknown) => live && setError(e instanceof Error ? e.message : String(e)))
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fileKey stands for file
  }, [fileKey, quoted, skip])

  const counted = total !== null
  useEffect(() => {
    setMatches(null)
    if (!file || !filtered || !counted) return
    let live = true
    findRecords(file, quoted, { query, level }, skip)
      .then((found) => live && setMatches(found))
      .catch((e: unknown) => live && setError(e instanceof Error ? e.message : String(e)))
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fileKey stands for file
  }, [fileKey, quoted, filtered, counted, query, level, skip])

  const count = all ? all.length : filtered ? (matches?.rows.length ?? null) : total === null ? null : Math.max(0, total - skip)

  const chunks = useRowChunks<TextRow>(
    async (offset, limit) => {
      if (!file || count === null) return []
      const size = Math.max(0, Math.min(limit, count - offset))
      const rows = Array.from({ length: size }, (_, i) => (matches ? matches.rows[offset + i] : skip + offset + i))
      const texts = rows.length > 0 ? await readRecords(file, quoted, rows) : []
      return rows.map((row, i) => ({ row, text: texts[i] }))
    },
    `${fileKey}:${quoted}:${skip}:${level}:${count}:${query}`,
  )

  return {
    count,
    total: body ? body.length : total === null ? null : Math.max(0, total - skip),
    header: skip === 0 ? null : inMemory ? (inMemory[0]?.text ?? "") : firstRow,
    truncated: matches?.truncated ?? false,
    error: error ?? chunks.error,
    at: (index) => (all ? all[index] : chunks.at(index)),
    want: (first, end) => {
      if (file && count !== null) chunks.want(first, Math.min(end, count))
    },
    read: async (rows) => {
      if (!file) {
        const wanted = new Map((inMemory ?? []).map((r) => [r.row, r.text]))
        return rows.map((row) => wanted.get(row) ?? "")
      }
      // One at a time: rows read together are clipped when they are long.
      const texts: string[] = []
      for (const row of rows) texts.push(...(await readRecords(file, quoted, [row])))
      return texts
    },
    all,
  }
}
