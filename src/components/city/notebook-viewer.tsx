"use client"

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react"
import ReactMarkdown from "react-markdown"
import rehypeHighlight from "rehype-highlight"
import rehypeRaw from "rehype-raw"
import rehypeSanitize, { defaultSchema } from "rehype-sanitize"
import remarkGfm from "remark-gfm"
import { AppIcon } from "@/components/ui/app-icon"
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  EyeIcon,
  EyeOffIcon,
  ListIcon,
  NotebookIcon,
  SearchIcon,
  TriangleAlertIcon,
  XIcon,
} from "@/components/ui/icons"
import { Button as BuiButton } from "@/components/base/buttons/button"
import { Chip } from "@/components/base/badges/chip"
import { SearchField } from "@/components/base/search-field/search-field"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/base/segmented-control/segmented-control"
import { JsonViewer } from "./json-viewer"
import { MarkdownPreview } from "./markdown-preview"
import { ViewerBarSlot } from "./viewer-bar"

export interface NotebookViewerProps {
  source: string
  fileName?: string
  displayPath?: string
  filePath?: string
  absolutePath?: string
  repoUrl?: string
  onOpenRelativeFile?: (relativePath: string) => void
}

export type NotebookCellType = "code" | "markdown" | "raw"

export interface NotebookOutput {
  outputType: "stream" | "execute_result" | "display_data" | "error" | string
  name?: "stdout" | "stderr" | string
  text?: string
  executionCount?: number | null
  data?: Record<string, unknown>
  ename?: string
  evalue?: string
  traceback?: string[]
}

export interface NotebookAttachment {
  mime: string
  base64: string
}

export interface NotebookCell {
  index: number
  id: string
  cellType: NotebookCellType
  source: string
  executionCount: number | null
  outputs: NotebookOutput[]
  attachments: Record<string, NotebookAttachment>
}

export interface NotebookHeading {
  cellIndex: number
  level: number
  text: string
}

export interface ParsedNotebook {
  cells: NotebookCell[]
  kernelName: string
  language: string
  languageVersion: string | null
  nbformatVersion: string
  codeCount: number
  markdownCount: number
  rawCount: number
  outline: NotebookHeading[]
}

export interface AnsiSegment {
  text: string
  color?: string
  bold?: boolean
  dim?: boolean
}

const ANSI_COLORS: Record<number, string> = {
  30: "var(--muted)",
  31: "var(--sev-high)",
  32: "var(--sev-ok)",
  33: "var(--sev-med)",
  34: "var(--sev-low)",
  35: "var(--syn-keyword)",
  36: "var(--syn-type)",
  37: "var(--cream)",
  90: "var(--dim)",
  91: "var(--sev-high)",
  92: "var(--sev-ok)",
  93: "var(--sev-med)",
  94: "var(--sev-low)",
  95: "var(--syn-keyword)",
  96: "var(--syn-type)",
  97: "var(--cream)",
}

const SAFE_RASTER_MIMES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const
const MAX_STREAM_PREVIEW_LINES = 40
const LONG_CODE_CELL_LINES = 50

const NB_HTML_SANITIZE_SCHEMA = {
  ...defaultSchema,
  tagNames: Array.from(
    new Set([
      ...(defaultSchema.tagNames ?? []),
      "table",
      "thead",
      "tbody",
      "tfoot",
      "tr",
      "th",
      "td",
      "colgroup",
      "col",
      "caption",
      "div",
      "span",
      "p",
      "br",
      "strong",
      "em",
      "code",
      "pre",
      "sub",
      "sup",
      "mark",
    ])
  ),
  attributes: {
    ...defaultSchema.attributes,
    "*": [...(defaultSchema.attributes?.["*"] ?? []), "align", "className"],
    table: [...(defaultSchema.attributes?.table ?? []), "align", "border"],
    th: [...(defaultSchema.attributes?.th ?? []), "align", "valign", "colSpan", "rowSpan", "width", "scope"],
    td: [...(defaultSchema.attributes?.td ?? []), "align", "valign", "colSpan", "rowSpan", "width"],
    col: ["span", "width"],
  },
}

const CODE_HIGHLIGHT_PLUGINS = [rehypeHighlight]
const HTML_REMARK_PLUGINS = [remarkGfm]
const HTML_REHYPE_PLUGINS = [rehypeRaw, [rehypeSanitize, NB_HTML_SANITIZE_SCHEMA]] as Parameters<typeof ReactMarkdown>[0]["rehypePlugins"]

function joinText(value: unknown): string {
  if (typeof value === "string") return value
  if (Array.isArray(value)) {
    return value.map((item) => (typeof item === "string" ? item : "")).join("")
  }
  return ""
}

function asNumberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

function parseAttachments(raw: unknown): Record<string, NotebookAttachment> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {}
  const out: Record<string, NotebookAttachment> = {}
  for (const [key, entry] of Object.entries(raw as Record<string, unknown>)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue
    for (const mime of SAFE_RASTER_MIMES) {
      const b64 = joinText((entry as Record<string, unknown>)[mime]).replace(/\s+/g, "")
      if (b64) {
        out[key] = { mime, base64: b64 }
        break
      }
    }
  }
  return out
}

function parseOutputs(raw: unknown): NotebookOutput[] {
  if (!Array.isArray(raw)) return []
  const out: NotebookOutput[] = []
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue
    const rec = item as Record<string, unknown>
    const outputType = typeof rec.output_type === "string" ? rec.output_type : "display_data"
    if (outputType === "stream") {
      out.push({
        outputType,
        name: typeof rec.name === "string" ? rec.name : "stdout",
        text: joinText(rec.text),
      })
    } else if (outputType === "error") {
      const tb = Array.isArray(rec.traceback)
        ? rec.traceback.map((l) => (typeof l === "string" ? l : "")).filter(Boolean)
        : []
      out.push({
        outputType,
        ename: typeof rec.ename === "string" ? rec.ename : "Error",
        evalue: typeof rec.evalue === "string" ? rec.evalue : "",
        traceback: tb,
      })
    } else {
      const data =
        rec.data && typeof rec.data === "object" && !Array.isArray(rec.data)
          ? (rec.data as Record<string, unknown>)
          : rec.text !== undefined
            ? { "text/plain": rec.text }
            : {}
      out.push({
        outputType,
        executionCount: asNumberOrNull(rec.execution_count ?? rec.prompt_number),
        data,
      })
    }
  }
  return out
}

function extractMarkdownHeadings(source: string, cellIndex: number): NotebookHeading[] {
  const headings: NotebookHeading[] = []
  let inFence = false
  for (const line of source.split(/\r?\n/)) {
    if (/^\s*(?:```|~~~)/.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    const match = /^\s{0,3}(#{1,3})\s+(.+?)\s*#*$/.exec(line)
    if (match) {
      headings.push({
        cellIndex,
        level: match[1].length,
        text: match[2].replace(/[`*_~]/g, "").trim(),
      })
    }
  }
  return headings
}

export function parseNotebook(source: string): ParsedNotebook | { error: string } {
  let raw: unknown
  try {
    raw = JSON.parse(source)
  } catch (err) {
    return {
      error: err instanceof Error ? `Invalid notebook JSON: ${err.message}` : "Invalid notebook JSON.",
    }
  }

  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { error: "Notebook root must be a JSON object." }
  }

  const doc = raw as Record<string, unknown>
  const nbformat = typeof doc.nbformat === "number" ? doc.nbformat : 4
  const nbformatMinor = typeof doc.nbformat_minor === "number" ? doc.nbformat_minor : 0

  let rawCells: unknown[] | null = null
  if (Array.isArray(doc.cells)) {
    rawCells = doc.cells
  } else if (Array.isArray(doc.worksheets) && doc.worksheets[0] && typeof doc.worksheets[0] === "object") {
    const ws = doc.worksheets[0] as Record<string, unknown>
    if (Array.isArray(ws.cells)) {
      rawCells = ws.cells
    }
  }

  if (!rawCells) {
    return { error: "Missing `cells` array (or `worksheets[0].cells` for nbformat v3)." }
  }

  const metadata =
    doc.metadata && typeof doc.metadata === "object" && !Array.isArray(doc.metadata)
      ? (doc.metadata as Record<string, unknown>)
      : {}
  const kernelspec =
    metadata.kernelspec && typeof metadata.kernelspec === "object" && !Array.isArray(metadata.kernelspec)
      ? (metadata.kernelspec as Record<string, unknown>)
      : {}
  const langInfo =
    metadata.language_info && typeof metadata.language_info === "object" && !Array.isArray(metadata.language_info)
      ? (metadata.language_info as Record<string, unknown>)
      : {}

  const rawLanguage =
    (typeof langInfo.name === "string" && langInfo.name.trim()) ||
    (typeof kernelspec.language === "string" && kernelspec.language.trim()) ||
    "python"
  const kernelName =
    (typeof kernelspec.display_name === "string" && kernelspec.display_name.trim()) ||
    (typeof kernelspec.name === "string" && kernelspec.name.trim()) ||
    rawLanguage
  const languageVersion =
    typeof langInfo.version === "string" && langInfo.version.trim()
      ? langInfo.version.trim()
      : null

  const cells: NotebookCell[] = []
  const outline: NotebookHeading[] = []
  let codeCount = 0
  let markdownCount = 0
  let rawCount = 0

  rawCells.forEach((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return
    const rec = entry as Record<string, unknown>
    const rawType = typeof rec.cell_type === "string" ? rec.cell_type : "code"
    const cellType: NotebookCellType =
      rawType === "markdown" || rawType === "heading"
        ? "markdown"
        : rawType === "raw"
          ? "raw"
          : "code"

    // nbformat v3 uses `input` for code cells and `prompt_number` for execution count
    let cellSource =
      rec.source !== undefined ? joinText(rec.source) : joinText(rec.input)
    if (rawType === "heading" && typeof rec.level === "number") {
      const hashes = "#".repeat(Math.min(6, Math.max(1, rec.level)))
      cellSource = `${hashes} ${cellSource}`
    }

    if (cellType === "code") codeCount++
    else if (cellType === "markdown") {
      markdownCount++
      outline.push(...extractMarkdownHeadings(cellSource, index))
    } else {
      rawCount++
    }

    cells.push({
      index,
      id: typeof rec.id === "string" && rec.id ? rec.id : `cell-${index}`,
      cellType,
      source: cellSource,
      executionCount: asNumberOrNull(rec.execution_count ?? rec.prompt_number),
      outputs: cellType === "code" ? parseOutputs(rec.outputs) : [],
      attachments: parseAttachments(rec.attachments),
    })
  })

  return {
    cells,
    kernelName,
    language: rawLanguage.toLowerCase(),
    languageVersion,
    nbformatVersion: `v${nbformat}.${nbformatMinor}`,
    codeCount,
    markdownCount,
    rawCount,
    outline,
  }
}

export function renderAnsiSegments(input: string): AnsiSegment[] {
  const cleaned = input
    // Strip OSC sequences and non-SGR CSI sequences
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, "")
    .replace(/\u001b\[[0-9;?]*[A-LN-Za-ln-z]/g, "")
  const segments: AnsiSegment[] = []
  const re = /\u001b\[([0-9;]*)m/g
  let lastIndex = 0
  let color: string | undefined
  let bold = false
  let dim = false

  let match: RegExpExecArray | null
  while ((match = re.exec(cleaned)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ text: cleaned.slice(lastIndex, match.index), color, bold, dim })
    }
    const codes = match[1] ? match[1].split(";").map((n) => Number.parseInt(n, 10)) : [0]
    for (let i = 0; i < codes.length; i++) {
      const code = codes[i]
      if (Number.isNaN(code) || code === 0) {
        color = undefined
        bold = false
        dim = false
      } else if (code === 1) {
        bold = true
      } else if (code === 2) {
        dim = true
      } else if (code === 22) {
        bold = false
        dim = false
      } else if (code === 39) {
        color = undefined
      } else if (ANSI_COLORS[code]) {
        color = ANSI_COLORS[code]
      } else if (code === 38 && codes[i + 1] === 5) {
        i += 2
      } else if (code === 38 && codes[i + 1] === 2) {
        i += 4
      }
    }
    lastIndex = re.lastIndex
  }

  if (lastIndex < cleaned.length) {
    segments.push({ text: cleaned.slice(lastIndex), color, bold, dim })
  }
  return segments.length > 0 ? segments : [{ text: "" }]
}

export function sanitizeNotebookSvg(rawSvg: string): string {
  const sanitized = rawSvg
    .replace(/<script\b[\s\S]*?<\/script>/gi, "")
    .replace(/<foreignObject\b[\s\S]*?<\/foreignObject>/gi, "")
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/(href|xlink:href)\s*=\s*(?:"\s*javascript:[^"]*"|'\s*javascript:[^']*')/gi, "")
    .trim()
  if (!/^<svg[\s>]/i.test(sanitized)) return ""
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sanitized)}`
}

function dynamicCodeFence(code: string, lang: string): string {
  let maxRun = 2
  const matches = code.match(/`+/g)
  if (matches) {
    for (const m of matches) {
      if (m.length > maxRun) maxRun = m.length
    }
  }
  const fence = "`".repeat(maxRun + 1)
  return `${fence}${lang || "text"}\n${code}\n${fence}`
}

function outputSearchText(output: NotebookOutput): string {
  if (output.text) return output.text
  if (output.ename || output.evalue) {
    return `${output.ename ?? ""} ${output.evalue ?? ""} ${(output.traceback ?? []).join("\n")}`
  }
  if (output.data) {
    return joinText(output.data["text/plain"]) || joinText(output.data["text/markdown"])
  }
  return ""
}

function AnsiBlock({
  text,
  tone = "default",
}: {
  text: string
  tone?: "default" | "stderr" | "error"
}) {
  const [expanded, setExpanded] = useState(false)
  const lines = useMemo(() => text.split(/\r?\n/), [text])
  const truncated = lines.length > MAX_STREAM_PREVIEW_LINES && !expanded
  const visibleText = truncated ? lines.slice(0, MAX_STREAM_PREVIEW_LINES).join("\n") : text
  const segments = useMemo(() => renderAnsiSegments(visibleText), [visibleText])

  return (
    <div
      className={
        tone === "stderr" || tone === "error"
          ? "border-t border-(--sev-high)/25 bg-(--sev-high)/8 px-3.5 py-2.5"
          : "border-t border-(--border-pixel) bg-(--bg-deep)/60 px-3.5 py-2.5"
      }
    >
      <pre className="overflow-x-auto whitespace-pre-wrap break-words font-mono text-[12px] leading-[1.55] text-(--cream) scroll-thin">
        {segments.map((seg, i) => (
          <span
            key={i}
            style={{
              color: seg.color,
              fontWeight: seg.bold ? 600 : undefined,
              opacity: seg.dim ? 0.72 : undefined,
            }}
          >
            {seg.text}
          </span>
        ))}
      </pre>
      {lines.length > MAX_STREAM_PREVIEW_LINES && (
        <BuiButton
          variant="secondary"
          size="xs"
          onClick={() => setExpanded((v) => !v)}
          className="mt-2 text-[11px]"
        >
          {expanded ? "Show fewer lines" : `Show all ${lines.length.toLocaleString()} lines`}
        </BuiButton>
      )}
    </div>
  )
}

function RichDataOutput({
  output,
}: {
  output: NotebookOutput
}) {
  const data = output.data ?? {}
  const execBadge =
    output.outputType === "execute_result" ? (
      <span className="shrink-0 font-mono text-[10.5px] text-(--muted)">
        Out [{output.executionCount ?? " "}]:
      </span>
    ) : null

  for (const mime of SAFE_RASTER_MIMES) {
    const raw = data[mime]
    if (raw !== undefined) {
      const b64 = joinText(raw).replace(/\s+/g, "")
      if (b64) {
        return (
          <div className="border-t border-(--border-pixel) bg-(--bg-deep)/40 px-3.5 py-3">
            {execBadge && <div className="mb-1.5">{execBadge}</div>}
            <div className="inline-block max-w-full overflow-hidden rounded-[8px] border border-(--border-pixel) bg-white p-2">
              <img
                src={`data:${mime};base64,${b64}`}
                alt="Notebook output plot"
                className="block max-h-[520px] max-w-full object-contain"
              />
            </div>
          </div>
        )
      }
    }
  }

  if (data["image/svg+xml"] !== undefined) {
    const svgUri = sanitizeNotebookSvg(joinText(data["image/svg+xml"]))
    if (svgUri) {
      return (
        <div className="border-t border-(--border-pixel) bg-(--bg-deep)/40 px-3.5 py-3">
          {execBadge && <div className="mb-1.5">{execBadge}</div>}
          <div className="inline-block max-w-full overflow-hidden rounded-[8px] border border-(--border-pixel) bg-white p-2">
            <img
              src={svgUri}
              alt="Notebook SVG output"
              className="block max-h-[520px] max-w-full object-contain"
            />
          </div>
        </div>
      )
    }
  }

  if (data["text/html"] !== undefined) {
    const html = joinText(data["text/html"]).trim()
    if (html) {
      return (
        <div className="border-t border-(--border-pixel) bg-(--bg-deep)/40 px-3.5 py-2.5">
          {execBadge && <div className="mb-1.5">{execBadge}</div>}
          <div className="cc-nb-html overflow-x-auto scroll-thin text-[12.5px] text-(--cream)">
            <ReactMarkdown
              remarkPlugins={HTML_REMARK_PLUGINS}
              rehypePlugins={HTML_REHYPE_PLUGINS}
            >
              {html}
            </ReactMarkdown>
          </div>
        </div>
      )
    }
  }

  if (data["application/json"] !== undefined) {
    const jsonText =
      typeof data["application/json"] === "string"
        ? data["application/json"]
        : JSON.stringify(data["application/json"], null, 2)
    return (
      <div className="border-t border-(--border-pixel) bg-(--bg-deep)/40 px-3.5 py-2.5">
        {execBadge && <div className="mb-1.5">{execBadge}</div>}
        <div className="h-[260px] overflow-hidden rounded-[8px] border border-(--border-pixel)">
          <JsonViewer source={jsonText} editable={false} />
        </div>
      </div>
    )
  }

  if (data["text/markdown"] !== undefined) {
    const md = joinText(data["text/markdown"]).trim()
    if (md) {
      return (
        <div className="border-t border-(--border-pixel) bg-(--bg-deep)/40 px-3.5 py-2.5">
          {execBadge && <div className="mb-1.5">{execBadge}</div>}
          <MarkdownPreview source={md} compact />
        </div>
      )
    }
  }

  if (data["text/latex"] !== undefined) {
    const latex = joinText(data["text/latex"]).trim()
    if (latex) {
      return (
        <div className="border-t border-(--border-pixel) bg-(--bg-deep)/40 px-3.5 py-2.5">
          {execBadge && <div className="mb-1.5">{execBadge}</div>}
          <pre className="overflow-x-auto whitespace-pre-wrap font-mono text-[12px] text-(--cream-dark)">
            {latex}
          </pre>
        </div>
      )
    }
  }

  const plain = joinText(data["text/plain"])
  if (plain) {
    return (
      <div className="border-t border-(--border-pixel) bg-(--bg-deep)/60">
        {execBadge && (
          <div className="px-3.5 pt-2">{execBadge}</div>
        )}
        <AnsiBlock text={plain} />
      </div>
    )
  }

  return null
}

function NotebookOutputList({ outputs }: { outputs: NotebookOutput[] }) {
  if (outputs.length === 0) return null
  return (
    <div>
      {outputs.map((output, idx) => {
        if (output.outputType === "stream") {
          const text = output.text ?? ""
          if (!text) return null
          return (
            <AnsiBlock
              key={idx}
              text={text}
              tone={output.name === "stderr" ? "stderr" : "default"}
            />
          )
        }
        if (output.outputType === "error") {
          const header = `${output.ename ?? "Error"}: ${output.evalue ?? ""}`.trim()
          const body = (output.traceback ?? []).join("\n")
          return (
            <AnsiBlock
              key={idx}
              text={body ? `${header}\n${body}` : header}
              tone="error"
            />
          )
        }
        return <RichDataOutput key={idx} output={output} />
      })}
    </div>
  )
}

const MarkdownCellView = memo(function MarkdownCellView({
  cell,
  filePath,
  absolutePath,
  repoUrl,
  onOpenRelativeFile,
}: {
  cell: NotebookCell
  filePath?: string
  absolutePath?: string
  repoUrl?: string
  onOpenRelativeFile?: (relativePath: string) => void
}) {
  const segments = useMemo(() => {
    const src = cell.source
    const hasAttachments = Object.keys(cell.attachments).length > 0
    if (!hasAttachments || !src.includes("attachment:")) {
      return [{ kind: "md" as const, value: src }]
    }
    const out: Array<
      | { kind: "md"; value: string }
      | { kind: "img"; alt: string; src: string }
    > = []
    const re = /!\[([^\]]*)\]\(attachment:([^)\s]+)\)/g
    let last = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(src)) !== null) {
      if (m.index > last) {
        out.push({ kind: "md", value: src.slice(last, m.index) })
      }
      const att = cell.attachments[m[2]]
      if (att) {
        out.push({
          kind: "img",
          alt: m[1] || m[2],
          src: `data:${att.mime};base64,${att.base64}`,
        })
      } else {
        out.push({ kind: "md", value: m[0] })
      }
      last = re.lastIndex
    }
    if (last < src.length) {
      out.push({ kind: "md", value: src.slice(last) })
    }
    return out
  }, [cell.attachments, cell.source])

  if (!cell.source.trim()) return null

  return (
    <div id={`nb-cell-${cell.index}`} className="scroll-mt-14 px-1 py-1">
      {segments.map((seg, i) =>
        seg.kind === "img" ? (
          <div
            key={i}
            className="my-2 inline-block max-w-full overflow-hidden rounded-[8px] border border-(--border-pixel) bg-white p-2"
          >
            <img
              src={seg.src}
              alt={seg.alt}
              className="block max-h-[520px] max-w-full object-contain"
            />
          </div>
        ) : seg.value.trim() ? (
          <MarkdownPreview
            key={i}
            source={seg.value}
            compact
            filePath={filePath}
            absolutePath={absolutePath}
            repoUrl={repoUrl}
            onOpenRelativeFile={onOpenRelativeFile}
          />
        ) : null
      )}
    </div>
  )
})

const CodeCellView = memo(function CodeCellView({
  cell,
  language,
  showOutputs,
}: {
  cell: NotebookCell
  language: string
  showOutputs: boolean
}) {
  const lineCount = useMemo(() => (cell.source ? cell.source.split(/\r?\n/).length : 0), [cell.source])
  const [collapsed, setCollapsed] = useState(lineCount > LONG_CODE_CELL_LINES)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!copied) return
    const id = window.setTimeout(() => setCopied(false), 1500)
    return () => window.clearTimeout(id)
  }, [copied])

  const fenced = useMemo(() => dynamicCodeFence(cell.source, language), [cell.source, language])

  return (
    <section
      id={`nb-cell-${cell.index}`}
      className="scroll-mt-14 overflow-hidden rounded-[12px] border border-(--border-pixel) bg-(--bg)"
    >
      <header className="flex h-8 items-center justify-between gap-2 border-b border-(--border-pixel) bg-(--bg-card)/60 px-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="font-mono text-[11px] font-medium tabular-nums text-primary">
            In [{cell.executionCount ?? " "}]:
          </span>
          <span className="font-mono text-[10.5px] text-(--muted)">{language}</span>
          <span className="font-mono text-[10.5px] tabular-nums text-(--dim)">
            {lineCount} {lineCount === 1 ? "line" : "lines"}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {lineCount > LONG_CODE_CELL_LINES && (
            <BuiButton
              variant="quiet"
              size="xs"
              onClick={() => setCollapsed((v) => !v)}
              className="text-[11px] font-normal text-(--muted) hover:bg-(--bg-raised) hover:text-(--cream)"
            >
              <AppIcon icon={collapsed ? ChevronRightIcon : ChevronDownIcon} className="size-3" />
              <span>{collapsed ? "Expand" : "Collapse"}</span>
            </BuiButton>
          )}
          <BuiButton
            variant="quiet"
            size="xs"
            onClick={() => {
              void navigator.clipboard?.writeText(cell.source).then(() => setCopied(true))
            }}
            aria-label="Copy cell code"
            className="text-[11px] font-normal text-(--muted) hover:bg-(--bg-raised) hover:text-(--cream)"
          >
            <AppIcon
              icon={copied ? CheckIcon : CopyIcon}
              className={copied ? "size-3 text-(--sev-ok)" : "size-3"}
            />
            <span>{copied ? "Copied" : "Copy"}</span>
          </BuiButton>
        </div>
      </header>

      {!collapsed ? (
        <div className="cc-github-md cc-nb-code">
          <ReactMarkdown
            rehypePlugins={CODE_HIGHLIGHT_PLUGINS}
            components={{
              pre: ({ children }) => (
                <pre className="cc-md-pre overflow-x-auto px-3.5 py-3 font-mono text-[12.5px] leading-[1.6] text-(--cream) scroll-thin">
                  {children}
                </pre>
              ),
              code: ({ className, children }) => <code className={className}>{children}</code>,
            }}
          >
            {fenced}
          </ReactMarkdown>
        </div>
      ) : (
        <BuiButton
          variant="quiet"
          size="xs"
          onClick={() => setCollapsed(false)}
          className="h-auto w-full rounded-none border-b border-(--border-pixel) bg-(--bg-deep)/30 py-2 text-[11.5px] font-normal text-(--muted) hover:bg-(--bg-card) hover:text-(--cream)"
        >
          Show {lineCount} lines of {language} code
        </BuiButton>
      )}

      {showOutputs && <NotebookOutputList outputs={cell.outputs} />}
    </section>
  )
})

export function NotebookViewer({
  source,
  displayPath,
  filePath,
  absolutePath,
  repoUrl,
  onOpenRelativeFile,
}: NotebookViewerProps) {
  const parsed = useMemo(() => parseNotebook(source), [source])
  const [filterType, setFilterType] = useState<"all" | "code" | "markdown">("all")
  const [query, setQuery] = useState("")
  const [showOutputs, setShowOutputs] = useState(true)
  const [outlineOpen, setOutlineOpen] = useState(false)
  const [copiedPath, setCopiedPath] = useState(false)
  const scrollContainerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!copiedPath) return
    const id = window.setTimeout(() => setCopiedPath(false), 1500)
    return () => window.clearTimeout(id)
  }, [copiedPath])

  const copyPath = useCallback(() => {
    if (!displayPath) return
    void navigator.clipboard?.writeText(displayPath).then(() => setCopiedPath(true))
  }, [displayPath])

  const jumpToCell = useCallback((cellIndex: number) => {
    setFilterType("all")
    setQuery("")
    setOutlineOpen(false)
    requestAnimationFrame(() => {
      const container = scrollContainerRef.current
      const el = container?.querySelector<HTMLElement>(`#nb-cell-${cellIndex}`)
      el?.scrollIntoView({ behavior: "smooth", block: "start" })
    })
  }, [])

  if ("error" in parsed) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <div className="flex max-w-md items-start gap-2.5 rounded-[12px] border border-(--sev-high)/30 bg-(--sev-high)/10 px-4 py-3 text-left text-[13px] text-(--sev-high)">
          <AppIcon icon={TriangleAlertIcon} className="mt-0.5 size-4 shrink-0" />
          <div>
            <p className="font-medium">Could not render notebook preview</p>
            <p className="mt-1 text-[12px] text-(--cream-dark)">{parsed.error}</p>
            <p className="mt-1.5 text-[11.5px] text-(--muted)">
              Switch to <strong>Source</strong> in the top bar to inspect the raw file.
            </p>
          </div>
        </div>
      </div>
    )
  }

  const trimmedQuery = query.trim().toLowerCase()
  const visibleCells = parsed.cells.filter((cell) => {
    if (filterType !== "all" && cell.cellType !== filterType) return false
    if (!trimmedQuery) return true
    if (cell.source.toLowerCase().includes(trimmedQuery)) return true
    return cell.outputs.some((o) => outputSearchText(o).toLowerCase().includes(trimmedQuery))
  })

  const kernelLabel = parsed.languageVersion
    ? `${parsed.kernelName} (${parsed.languageVersion})`
    : parsed.kernelName

  const toolbarControls = (
    <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
      <div className="flex min-w-0 items-center gap-1.5">
        <Chip variant="caption" color="orange" className="gap-1.5 py-0.5 text-[11px]">
          <AppIcon icon={NotebookIcon} className="size-3.5" />
          <span>{kernelLabel}</span>
        </Chip>
        <span className="hidden font-mono text-[11px] tabular-nums text-(--muted) lg:inline">
          {parsed.cells.length} {parsed.cells.length === 1 ? "cell" : "cells"}
          {" · "}
          {parsed.codeCount} code
          {" · "}
          {parsed.markdownCount} md
        </span>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <SegmentedControl
          aria-label="Filter notebook cells"
          variant="solid"
          selectedKeys={new Set([filterType])}
          onSelectionChange={(keys) => {
            const first = [...keys][0]
            if (first === "all" || first === "code" || first === "markdown") {
              setFilterType(first)
            }
          }}
        >
          <SegmentedControlItem id="all" className="h-6 px-2 text-[11.5px]">
            All
          </SegmentedControlItem>
          <SegmentedControlItem id="code" className="h-6 px-2 text-[11.5px]">
            Code
          </SegmentedControlItem>
          <SegmentedControlItem id="markdown" className="h-6 px-2 text-[11.5px]">
            Md
          </SegmentedControlItem>
        </SegmentedControl>

        <SearchField
          aria-label="Search notebook cells"
          placeholder="Search cells…"
          size="small"
          shape="pill"
          value={query}
          onChange={setQuery}
          className="w-36 shrink-0"
          fieldClassName="!h-7 !text-[11.5px]"
        />

        <BuiButton
          type="button"
          variant={showOutputs ? "secondary" : "quiet"}
          size="xs"
          onClick={() => setShowOutputs((v) => !v)}
          title={showOutputs ? "Hide cell outputs" : "Show cell outputs"}
        >
          <AppIcon icon={showOutputs ? EyeIcon : EyeOffIcon} className="size-3" />
          Outputs
        </BuiButton>

        {parsed.outline.length > 0 && (
          <div className="relative">
            <BuiButton
              type="button"
              variant="secondary"
              size="xs"
              onClick={() => setOutlineOpen((v) => !v)}
              aria-expanded={outlineOpen}
            >
              <AppIcon icon={ListIcon} className="size-3" />
              Outline
            </BuiButton>
            {outlineOpen && (
              <div className="absolute right-0 top-full z-30 mt-1.5 max-h-72 w-64 overflow-y-auto rounded-[12px] border border-(--border-pixel) bg-(--bg) p-1.5 shadow-(--shadow-lg) scroll-thin">
                <div className="px-2 py-1 text-[11px] font-medium text-(--muted)">
                  Sections ({parsed.outline.length})
                </div>
                {parsed.outline.map((h, i) => (
                  <BuiButton
                    key={`${h.cellIndex}-${i}`}
                    variant="quiet"
                    size="xs"
                    onClick={() => jumpToCell(h.cellIndex)}
                    style={{ paddingLeft: `${8 + (h.level - 1) * 10}px` }}
                    className="h-auto w-full justify-start rounded-[7px] py-1.5 pr-2 text-left text-[12px] font-normal text-(--cream-dark) hover:bg-(--bg-raised) hover:text-(--cream)"
                  >
                    <span className="truncate">{h.text}</span>
                  </BuiButton>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--bg) text-(--cream)">
      <ViewerBarSlot
        fallback={
          <div className="relative flex h-9.5 shrink-0 items-center justify-between gap-2 border-b border-(--border-pixel) bg-(--bg-deep)/50 px-3">
            {toolbarControls}
            {displayPath && (
              <BuiButton type="button" variant="secondary" size="xs" onClick={copyPath} title={displayPath}>
                <AppIcon
                  icon={copiedPath ? CheckIcon : CopyIcon}
                  className={copiedPath ? "size-3 text-(--sev-ok)" : "size-3"}
                />
                {copiedPath ? "Copied" : "Copy path"}
              </BuiButton>
            )}
          </div>
        }
      >
        {toolbarControls}
      </ViewerBarSlot>

      {/* Scrollable cells canvas */}
      <div ref={scrollContainerRef} className="min-h-0 flex-1 overflow-y-auto scroll-thin">
        <div className="mx-auto flex max-w-[860px] flex-col gap-3.5 px-6 py-5">
          {visibleCells.length === 0 ? (
            <p className="py-10 text-center text-[13px] text-(--muted)">
              {trimmedQuery || filterType !== "all"
                ? "No cells match the current filter."
                : "This notebook has no cells."}
            </p>
          ) : (
            visibleCells.map((cell) => {
              if (cell.cellType === "markdown") {
                return (
                  <MarkdownCellView
                    key={cell.id}
                    cell={cell}
                    filePath={filePath}
                    absolutePath={absolutePath}
                    repoUrl={repoUrl}
                    onOpenRelativeFile={onOpenRelativeFile}
                  />
                )
              }
              if (cell.cellType === "raw") {
                return (
                  <section
                    key={cell.id}
                    id={`nb-cell-${cell.index}`}
                    className="scroll-mt-14 overflow-hidden rounded-[10px] border border-(--border-pixel) bg-(--bg-deep)/40"
                  >
                    <header className="flex h-7 items-center border-b border-(--border-pixel) bg-(--bg-card)/50 px-3">
                      <span className="font-mono text-[10.5px] uppercase tracking-wider text-(--muted)">
                        Raw
                      </span>
                    </header>
                    <pre className="overflow-x-auto px-3.5 py-2.5 font-mono text-[12px] leading-relaxed text-(--cream-dark) scroll-thin">
                      {cell.source}
                    </pre>
                  </section>
                )
              }
              return (
                <CodeCellView
                  key={cell.id}
                  cell={cell}
                  language={parsed.language}
                  showOutputs={showOutputs}
                />
              )
            })
          )}
        </div>
      </div>
    </div>
  )
}
