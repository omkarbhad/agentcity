"use client"

import { useCallback, useMemo, useState } from "react"
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  SearchIcon,
  TriangleAlertIcon,
  XIcon,
} from "@/components/ui/icons"
import { AppIcon } from "@/components/ui/app-icon"
import { cn } from "@codecity/ui/lib/utils"

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }

const MAX_TREE_BYTES = 5 * 1024 * 1024
const ARRAY_PAGE_SIZE = 200

function valueType(v: JsonValue): "object" | "array" | "string" | "number" | "boolean" | "null" {
  if (v === null) return "null"
  if (Array.isArray(v)) return "array"
  return typeof v as "object" | "string" | "number" | "boolean"
}

function formatPreview(v: JsonValue, maxLen = 120): string {
  const t = valueType(v)
  if (t === "null") return "null"
  if (t === "boolean" || t === "number") return String(v)
  if (t === "string") {
    const s = v as string
    const clipped = s.length > maxLen ? `${s.slice(0, maxLen)}…` : s
    return `"${clipped}"`
  }
  if (t === "array") return `[${(v as JsonValue[]).length} items]`
  return `{${Object.keys(v as Record<string, JsonValue>).length} keys}`
}

function valueColorClass(v: JsonValue): string {
  switch (valueType(v)) {
    case "string":
      return "text-(--syn-string)"
    case "number":
      return "text-(--syn-number)"
    case "boolean":
      return "text-(--syn-function)"
    case "null":
      return "text-(--muted) italic"
    default:
      return "text-(--muted)"
  }
}

function pathSegment(parent: string, key: string | number): string {
  if (typeof key === "number") return `${parent}[${key}]`
  if (/^[A-Za-z_$][\w$]*$/.test(key)) return `${parent}.${key}`
  return `${parent}[${JSON.stringify(key)}]`
}

function getByPath(root: JsonValue, path: string): JsonValue | undefined {
  if (path === "$") return root
  // Parse segments produced by `pathSegment`
  const rest = path.slice(1)
  const tokens: (string | number)[] = []
  let i = 0
  while (i < rest.length) {
    if (rest[i] === ".") {
      i++
      let end = i
      while (end < rest.length && rest[end] !== "." && rest[end] !== "[") end++
      tokens.push(rest.slice(i, end))
      i = end
    } else if (rest[i] === "[") {
      const close = rest.indexOf("]", i)
      if (close === -1) return undefined
      const inner = rest.slice(i + 1, close)
      if (inner.startsWith('"')) {
        try {
          tokens.push(JSON.parse(inner) as string)
        } catch {
          return undefined
        }
      } else {
        tokens.push(Number(inner))
      }
      i = close + 1
    } else {
      return undefined
    }
  }
  let cur: JsonValue = root
  for (const tok of tokens) {
    if (cur === null || typeof cur !== "object") return undefined
    if (Array.isArray(cur)) {
      if (typeof tok !== "number" || tok < 0 || tok >= cur.length) return undefined
      cur = cur[tok]
    } else {
      const obj = cur as Record<string, JsonValue>
      if (!(String(tok) in obj)) return undefined
      cur = obj[String(tok)]
    }
  }
  return cur
}

function matchesSearch(key: string | number | null, value: JsonValue, needle: string): boolean {
  if (!needle) return true
  if (key !== null && String(key).toLowerCase().includes(needle)) return true
  if (value === null) return "null".includes(needle)
  if (typeof value !== "object") return String(value).toLowerCase().includes(needle)
  if (Array.isArray(value)) {
    return value.some((item, idx) => matchesSearch(idx, item, needle))
  }
  return Object.entries(value).some(([k, v]) => matchesSearch(k, v, needle))
}

interface JsonViewerProps {
  source: string
  editable?: boolean
  onChange?: (next: string) => void
}

/**
 * Split-pane JSON Viewer inspired by jsonviewer.stack.hu, styled in CodeCity's
 * native dark/light design system: collapsible tree on the left, Name/Value
 * property inspector on the right, plus search, JSONPath, Format, and Copy.
 */
export function JsonViewer({ source, editable = false, onChange }: JsonViewerProps) {
  const [forceLarge, setForceLarge] = useState(false)
  const [query, setQuery] = useState("")
  const [selectedPath, setSelectedPath] = useState("$")
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(["$"]))
  const [arrayLimits, setArrayLimits] = useState<Record<string, number>>({})
  const [copiedKey, setCopiedKey] = useState<string | null>(null)

  const tooLarge = source.length > MAX_TREE_BYTES && !forceLarge

  const parsed = useMemo<{ ok: true; data: JsonValue } | { ok: false; error: string } | null>(() => {
    if (tooLarge) return null
    try {
      return { ok: true, data: JSON.parse(source) as JsonValue }
    } catch (e: unknown) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  }, [source, tooLarge])

  const copy = useCallback((id: string, text: string) => {
    void navigator.clipboard.writeText(text)
    setCopiedKey(id)
    setTimeout(() => setCopiedKey((cur) => (cur === id ? null : cur)), 1500)
  }, [])

  const toggleExpand = useCallback((path: string) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }, [])

  const expandOneLevel = useCallback(() => {
    if (!parsed || !parsed.ok) return
    const next = new Set<string>(["$"])
    const root = parsed.data
    if (root && typeof root === "object") {
      if (Array.isArray(root)) {
        root.slice(0, 50).forEach((_, i) => next.add(pathSegment("$", i)))
      } else {
        Object.keys(root).slice(0, 100).forEach((k) => next.add(pathSegment("$", k)))
      }
    }
    setExpanded(next)
  }, [parsed])

  const collapseAll = useCallback(() => {
    setExpanded(new Set(["$"]))
  }, [])

  if (tooLarge) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
        <p className="text-[13.5px] font-medium text-(--cream)">
          Large JSON file ({(source.length / (1024 * 1024)).toFixed(1)} MB)
        </p>
        <p className="max-w-md text-[12.5px] text-(--muted)">
          Tree view is paused above 5 MB to keep the app responsive. Switch to Source/Text view or load the tree anyway.
        </p>
        <button
          type="button"
          onClick={() => setForceLarge(true)}
          className="h-8 rounded-[8px] border border-(--border-light) bg-(--bg-card) px-3.5 text-[12.5px] font-medium text-(--cream) transition-colors hover:bg-(--bg-raised)"
        >
          Load tree anyway
        </button>
      </div>
    )
  }

  if (!parsed || !parsed.ok) {
    return (
      <div className="mx-auto max-w-[820px] space-y-4 px-8 py-6">
        <div className="flex items-start gap-2.5 rounded-[10px] border border-[color-mix(in_srgb,var(--sev-high)_30%,transparent)] bg-[color-mix(in_srgb,var(--sev-high)_10%,transparent)] px-4 py-3 text-[13px] text-(--sev-high)">
          <AppIcon icon={TriangleAlertIcon} className="mt-0.5 size-4 shrink-0" />
          <div className="min-w-0">
            <div className="font-medium">Invalid JSON</div>
            <div className="mt-0.5 font-mono text-[12px] opacity-90">{parsed?.error ?? "Unable to parse JSON."}</div>
          </div>
        </div>
        <pre className="overflow-x-auto rounded-[10px] border border-(--border-pixel) bg-(--bg-deep) p-4 font-mono text-[12.5px] leading-[1.65] text-(--cream-dark)">
          <code>{source}</code>
        </pre>
      </div>
    )
  }

  const rootData = parsed.data
  const needle = query.trim().toLowerCase()
  const selectedVal = getByPath(rootData, selectedPath) ?? rootData
  const effectiveSelectedPath = getByPath(rootData, selectedPath) !== undefined ? selectedPath : "$"

  const renderTreeNode = (keyLabel: string | number | null, value: JsonValue, nodePath: string, depth: number): React.ReactNode => {
    if (needle && depth > 0 && !matchesSearch(keyLabel, value, needle)) {
      return null
    }

    const t = valueType(value)
    const isContainer = t === "object" || t === "array"
    const isOpen = needle.length > 0 || expanded.has(nodePath)
    const isSelected = effectiveSelectedPath === nodePath

    const childEntries: [string | number, JsonValue][] =
      t === "array"
        ? (value as JsonValue[]).map((item, idx) => [idx, item])
        : t === "object"
          ? Object.entries(value as Record<string, JsonValue>)
          : []

    const limit = arrayLimits[nodePath] ?? ARRAY_PAGE_SIZE
    const visibleChildren = childEntries.slice(0, limit)
    const remaining = childEntries.length - visibleChildren.length

    return (
      <div key={nodePath}>
        <div
          role="treeitem"
          aria-selected={isSelected}
          aria-expanded={isContainer ? isOpen : undefined}
          onClick={() => setSelectedPath(nodePath)}
          onDoubleClick={() => isContainer && toggleExpand(nodePath)}
          style={{ paddingLeft: `${8 + depth * 14}px` }}
          className={cn(
            "group flex h-7 cursor-pointer items-center gap-1.5 rounded-[6px] pr-2 font-mono text-[12.5px] transition-colors",
            isSelected
              ? "bg-(--bg-raised) text-(--cream)"
              : "text-(--cream-dark) hover:bg-(--bg-card) hover:text-(--cream)"
          )}
        >
          {isContainer ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                toggleExpand(nodePath)
              }}
              aria-label={isOpen ? "Collapse" : "Expand"}
              className="flex size-4 shrink-0 items-center justify-center rounded text-(--dim) hover:text-(--cream)"
            >
              <AppIcon icon={isOpen ? ChevronDownIcon : ChevronRightIcon} className="size-3" />
            </button>
          ) : (
            <span className="size-4 shrink-0" />
          )}

          {/* Type glyph */}
          <span
            className={cn(
              "shrink-0 text-[11px] font-semibold",
              t === "object"
                ? "text-(--syn-keyword)"
                : t === "array"
                  ? "text-(--syn-function)"
                  : "text-(--dim)"
            )}
          >
            {t === "object" ? "{}" : t === "array" ? "[]" : "•"}
          </span>

          {/* Key name */}
          <span
            className={cn(
              "shrink-0",
              keyLabel === null
                ? "font-semibold text-(--cream)"
                : typeof keyLabel === "number"
                  ? "text-(--syn-number)"
                  : "text-(--syn-property)"
            )}
          >
            {keyLabel === null ? "JSON" : typeof keyLabel === "number" ? `[${keyLabel}]` : keyLabel}
          </span>

          {isContainer ? (
            <span className="truncate text-[11.5px] text-(--muted)">
              {t === "array" ? `(${childEntries.length})` : `{${childEntries.length}}`}
            </span>
          ) : (
            <>
              <span className="text-(--dim)">:</span>
              <span className={cn("min-w-0 truncate", valueColorClass(value))}>
                {formatPreview(value, 80)}
              </span>
            </>
          )}
        </div>

        {isContainer && isOpen && childEntries.length > 0 && (
          <div>
            {visibleChildren.map(([k, v]) => renderTreeNode(k, v, pathSegment(nodePath, k), depth + 1))}
            {remaining > 0 && (
              <button
                type="button"
                onClick={() =>
                  setArrayLimits((prev) => ({ ...prev, [nodePath]: (prev[nodePath] ?? ARRAY_PAGE_SIZE) + ARRAY_PAGE_SIZE }))
                }
                style={{ paddingLeft: `${28 + (depth + 1) * 14}px` }}
                className="flex h-7 w-full items-center text-left text-[11.5px] text-(--md-link) hover:underline"
              >
                Show {Math.min(remaining, ARRAY_PAGE_SIZE)} more ({remaining} remaining)…
              </button>
            )}
          </div>
        )}
      </div>
    )
  }

  // Right-pane inspector entries (jsonviewer.stack.hu Name | Value table)
  const selectedType = valueType(selectedVal)
  const inspectorRows: [string | number, JsonValue][] =
    selectedType === "array"
      ? (selectedVal as JsonValue[]).slice(0, 500).map((v, i) => [i, v])
      : selectedType === "object"
        ? Object.entries(selectedVal as Record<string, JsonValue>).slice(0, 500)
        : []

  const toolbarBtn =
    "flex h-6.5 shrink-0 items-center gap-1 whitespace-nowrap rounded-[6px] border border-(--border-pixel) bg-(--bg-card) px-2 text-[11.5px] font-medium text-(--cream-dark) transition-colors hover:bg-(--bg-raised) hover:text-(--cream)"

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-(--bg)">
      {/* Top toolbar: search, expand/collapse, format/minify, copy */}
      <div className="flex h-10 shrink-0 items-center gap-1.5 overflow-hidden border-b border-(--border-pixel) bg-(--bg-deep)/40 px-2.5">
        <div className="relative flex min-w-[100px] max-w-[210px] flex-1 items-center">
          <AppIcon icon={SearchIcon} className="pointer-events-none absolute left-2 size-3.5 text-(--dim)" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search keys or values…"
            aria-label="Search JSON"
            className="h-6.5 w-full rounded-[6px] border border-(--border-pixel) bg-(--bg) pr-6 pl-7 text-[12px] text-(--cream) placeholder:text-(--dim) focus:border-(--border-light) focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label="Clear search"
              className="absolute right-1.5 flex size-4 items-center justify-center text-(--muted) hover:text-(--cream)"
            >
              <AppIcon icon={XIcon} className="size-3" />
            </button>
          )}
        </div>

        <button type="button" onClick={expandOneLevel} className={toolbarBtn}>
          Expand
        </button>
        <button type="button" onClick={collapseAll} className={toolbarBtn}>
          Collapse
        </button>

        <div className="min-w-0 flex-1" />

        {editable && onChange && (
          <>
            <button
              type="button"
              onClick={() => onChange(JSON.stringify(rootData, null, 2))}
              className={toolbarBtn}
              title="Pretty-print with 2 spaces"
            >
              Format
            </button>
            <button
              type="button"
              onClick={() => onChange(JSON.stringify(rootData))}
              className={toolbarBtn}
              title="Compact to single line"
            >
              Minify
            </button>
          </>
        )}

        <button
          type="button"
          onClick={() => copy("all", JSON.stringify(rootData, null, 2))}
          className={toolbarBtn}
        >
          <AppIcon icon={copiedKey === "all" ? CheckIcon : CopyIcon} className="size-3" />
          <span>{copiedKey === "all" ? "Copied" : "Copy JSON"}</span>
        </button>
      </div>

      {/* Split body: Tree (left) + Name/Value Property Inspector (right) */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left: JSON Tree */}
        <div
          role="tree"
          aria-label="JSON tree"
          className="min-h-0 w-[55%] min-w-[240px] overflow-auto border-r border-(--border-pixel) p-2 scroll-thin"
        >
          {renderTreeNode(null, rootData, "$", 0)}
        </div>

        {/* Right: Property Inspector (Name | Value) */}
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-(--bg-deep)/30">
          {/* Selected path & copy bar */}
          <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-(--border-pixel) px-3">
            <span className="min-w-0 truncate font-mono text-[11.5px] text-(--cream)" title={effectiveSelectedPath}>
              {effectiveSelectedPath}
            </span>
            <div className="flex shrink-0 items-center gap-1">
              <span className="rounded-[5px] border border-(--border-pixel) bg-(--bg-card) px-1.5 py-0.5 text-[10.5px] font-medium text-(--muted)">
                {selectedType}
              </span>
              <button
                type="button"
                onClick={() => copy("path", effectiveSelectedPath)}
                title="Copy JSONPath"
                className="flex h-6 items-center gap-1 rounded-[5px] px-1.5 text-[11px] text-(--muted) hover:bg-(--bg-raised) hover:text-(--cream)"
              >
                <AppIcon icon={copiedKey === "path" ? CheckIcon : CopyIcon} className="size-3" />
                <span>{copiedKey === "path" ? "Copied" : "Path"}</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  copy(
                    "val",
                    typeof selectedVal === "string" ? selectedVal : JSON.stringify(selectedVal, null, 2)
                  )
                }
                title="Copy selected value"
                className="flex h-6 items-center gap-1 rounded-[5px] px-1.5 text-[11px] text-(--muted) hover:bg-(--bg-raised) hover:text-(--cream)"
              >
                <AppIcon icon={copiedKey === "val" ? CheckIcon : CopyIcon} className="size-3" />
                <span>{copiedKey === "val" ? "Copied" : "Value"}</span>
              </button>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-auto scroll-thin">
            {selectedType === "object" || selectedType === "array" ? (
              inspectorRows.length === 0 ? (
                <p className="p-4 text-[12.5px] text-(--muted)">Empty {selectedType}.</p>
              ) : (
                <table className="w-full border-collapse font-mono text-[12px]">
                  <thead className="sticky top-0 bg-(--bg-card)">
                    <tr className="border-b border-(--border-pixel) text-left text-[11px] font-semibold text-(--muted)">
                      <th className="w-[38%] border-r border-(--border-pixel) px-3 py-1.5">Name</th>
                      <th className="px-3 py-1.5">Value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {inspectorRows.map(([k, v]) => {
                      const childPath = pathSegment(effectiveSelectedPath, k)
                      const childIsContainer = v !== null && typeof v === "object"
                      return (
                        <tr
                          key={String(k)}
                          onClick={() => {
                            setSelectedPath(childPath)
                            if (childIsContainer) {
                              setExpanded((prev) => new Set(prev).add(effectiveSelectedPath).add(childPath))
                            }
                          }}
                          className="group cursor-pointer border-b border-(--border-pixel) transition-colors hover:bg-(--bg-card)"
                        >
                          <td className="max-w-[180px] truncate border-r border-(--border-pixel) px-3 py-1.5 text-(--cream)" title={String(k)}>
                            {typeof k === "number" ? `[${k}]` : k}
                          </td>
                          <td className="px-3 py-1.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className={cn("min-w-0 truncate", valueColorClass(v))} title={formatPreview(v, 300)}>
                                {formatPreview(v, 140)}
                              </span>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  copy(childPath, typeof v === "string" ? v : JSON.stringify(v, null, 2))
                                }}
                                aria-label={`Copy ${k}`}
                                className="flex size-5 shrink-0 items-center justify-center rounded text-(--muted) opacity-0 transition-opacity hover:bg-(--bg-raised) hover:text-(--cream) group-hover:opacity-100"
                              >
                                <AppIcon icon={copiedKey === childPath ? CheckIcon : CopyIcon} className="size-3" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              )
            ) : (
              <div className="p-4">
                <pre className={cn("whitespace-pre-wrap break-all rounded-[8px] border border-(--border-pixel) bg-(--bg) p-3 font-mono text-[12.5px] leading-[1.65]", valueColorClass(selectedVal))}>
                  {selectedVal === null ? "null" : String(selectedVal)}
                </pre>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
