"use client"

import { useCallback, useMemo, useState } from "react"
import { CheckIcon, ChevronDownIcon, ChevronUpIcon, CopyIcon } from "@/components/ui/icons"
import { AppIcon } from "@/components/ui/app-icon"
import { Button as BuiButton } from "@/components/base/buttons/button"
import { Counter } from "@/components/base/badges/counter"
import { SearchField } from "@/components/base/search-field/search-field"
import { ViewerBarSlot } from "./viewer-bar"

const PAGE_SIZE = 200

function detectDelimiter(name: string, sample: string): string {
  const lower = name.toLowerCase()
  if (lower.endsWith(".tsv")) return "\t"
  if (lower.endsWith(".psv")) return "|"
  if (lower.endsWith(".ssv")) return ";"
  const firstLine = sample.split(/\r?\n/, 1)[0] ?? ""
  const candidates = [",", "\t", ";", "|"]
  let best = ","
  let bestCount = -1
  for (const d of candidates) {
    const count = firstLine.split(d).length - 1
    if (count > bestCount) {
      bestCount = count
      best = d
    }
  }
  return best
}

function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ""
  let inQuotes = false

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        cell += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === delimiter) {
      row.push(cell)
      cell = ""
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i++
      row.push(cell)
      if (row.length > 1 || row[0] !== "") rows.push(row)
      row = []
      cell = ""
    } else {
      cell += ch
    }
  }
  row.push(cell)
  if (row.length > 1 || row[0] !== "") rows.push(row)
  return rows
}

export function TableViewer({ source, fileName }: { source: string; fileName: string }) {
  const [query, setQuery] = useState("")
  const [sortCol, setSortCol] = useState<number | null>(null)
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc")
  const [limit, setLimit] = useState(PAGE_SIZE)
  const [copied, setCopied] = useState(false)

  const { headers, rows } = useMemo(() => {
    const delimiter = detectDelimiter(fileName, source)
    const parsed = parseDelimited(source, delimiter)
    if (parsed.length === 0) return { headers: [] as string[], rows: [] as string[][] }
    const cols = Math.max(...parsed.slice(0, 50).map((r) => r.length))
    const hdr = parsed[0].map((h, i) => h.trim() || `Column ${i + 1}`)
    while (hdr.length < cols) hdr.push(`Column ${hdr.length + 1}`)
    return { headers: hdr, rows: parsed.slice(1) }
  }, [source, fileName])

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const base = needle
      ? rows.filter((r) => r.some((cell) => cell.toLowerCase().includes(needle)))
      : rows
    if (sortCol === null) return base
    return [...base].sort((a, b) => {
      const av = a[sortCol] ?? ""
      const bv = b[sortCol] ?? ""
      const an = Number(av)
      const bn = Number(bv)
      const cmp =
        av !== "" && bv !== "" && !Number.isNaN(an) && !Number.isNaN(bn)
          ? an - bn
          : av.localeCompare(bv, undefined, { numeric: true, sensitivity: "base" })
      return sortDir === "asc" ? cmp : -cmp
    })
  }, [rows, query, sortCol, sortDir])

  const toggleSort = useCallback(
    (col: number) => {
      if (sortCol !== col) {
        setSortCol(col)
        setSortDir("asc")
      } else if (sortDir === "asc") {
        setSortDir("desc")
      } else {
        setSortCol(null)
      }
    },
    [sortCol, sortDir]
  )

  const copyAsJson = useCallback(() => {
    const objs = filtered.map((r) => {
      const o: Record<string, string> = {}
      headers.forEach((h, i) => {
        o[h] = r[i] ?? ""
      })
      return o
    })
    void navigator.clipboard.writeText(JSON.stringify(objs, null, 2)).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    })
  }, [filtered, headers])

  const visible = filtered.slice(0, limit)

  const controls = (
    <div className="flex shrink-0 items-center gap-2">
      <SearchField
        aria-label="Filter table rows"
        placeholder="Filter rows…"
        size="small"
        shape="pill"
        value={query}
        onChange={setQuery}
        className="w-[152px] shrink-0"
        fieldClassName="!h-7 !text-[11.5px]"
      />
      <Counter
        color="neutral"
        className="shrink-0"
        title={`${filtered.length.toLocaleString()} rows × ${headers.length} columns`}
      >
        {filtered.length.toLocaleString()} × {headers.length}
      </Counter>
      <BuiButton
        variant="quiet"
        size="xs"
        onClick={copyAsJson}
        className="h-7 shrink-0 gap-1.5 rounded-2lg px-2 text-[12px] font-medium text-text-secondary hover:text-text-primary"
      >
        <AppIcon icon={copied ? CheckIcon : CopyIcon} className={copied ? "size-3.5 text-(--sev-ok)" : "size-3.5"} />
        {copied ? "Copied" : "Copy JSON"}
      </BuiButton>
    </div>
  )

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--bg) text-(--cream)">
      <ViewerBarSlot
        fallback={
          <div className="flex h-9.5 shrink-0 items-center justify-between gap-2 border-b border-(--border-pixel) bg-(--bg-deep)/40 px-3">
            {controls}
          </div>
        }
      >
        {controls}
      </ViewerBarSlot>

      <div className="min-h-0 flex-1 overflow-auto scroll-thin">
        {headers.length === 0 ? (
          <p className="p-6 text-[12.5px] text-(--muted)">Empty table.</p>
        ) : (
          <table className="w-full border-collapse text-left text-[12px]">
            <thead className="sticky top-0 z-10 bg-(--bg-card) text-[11px] font-semibold text-(--cream-dark)">
              <tr className="border-b border-(--border-pixel)">
                <th className="w-10 border-r border-(--border-pixel)/60 px-2.5 py-2 text-right font-mono text-(--dim)">#</th>
                {headers.map((h, i) => (
                  <th
                    key={`${h}-${i}`}
                    onClick={() => toggleSort(i)}
                    className="cursor-pointer select-none whitespace-nowrap border-r border-(--border-pixel)/60 px-3 py-2 transition-colors hover:bg-(--bg-raised) hover:text-(--cream) last:border-r-0"
                  >
                    <span className="inline-flex items-center gap-1">
                      <span>{h}</span>
                      {sortCol === i && (
                        <AppIcon icon={sortDir === "asc" ? ChevronUpIcon : ChevronDownIcon} className="size-3.5 text-primary" />
                      )}
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-(--border-pixel)/50 font-mono text-[11.5px]">
              {visible.map((row, rIdx) => (
                <tr key={rIdx} className="hover:bg-(--bg-card)/60">
                  <td className="border-r border-(--border-pixel)/50 px-2.5 py-1.5 text-right tabular-nums text-(--dim)">
                    {rIdx + 1}
                  </td>
                  {headers.map((_, cIdx) => {
                    const val = row[cIdx] ?? ""
                    const isNum = val !== "" && !Number.isNaN(Number(val))
                    return (
                      <td
                        key={cIdx}
                        title={val}
                        className={`max-w-[320px] truncate border-r border-(--border-pixel)/50 px-3 py-1.5 last:border-r-0 ${
                          isNum ? "tabular-nums text-(--syn-number)" : "text-(--cream-dark)"
                        }`}
                      >
                        {val || <span className="text-(--dim)">—</span>}
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {filtered.length > visible.length && (
          <div className="flex justify-center border-t border-(--border-pixel) p-3">
            <BuiButton variant="secondary" size="xs" onClick={() => setLimit((n) => n + PAGE_SIZE)}>
              Load more ({(filtered.length - visible.length).toLocaleString()} remaining)
            </BuiButton>
          </div>
        )}
      </div>
    </div>
  )
}
