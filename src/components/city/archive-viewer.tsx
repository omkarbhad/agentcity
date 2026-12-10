"use client"

import { useEffect, useMemo, useState } from "react"
import dynamic from "next/dynamic"
import CodeMirror, { EditorView, type Extension } from "@uiw/react-codemirror"
import { languages } from "@codemirror/language-data"
import { HighlightStyle, LanguageDescription, syntaxHighlighting } from "@codemirror/language"
import { tags as t } from "@lezer/highlight"
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon, CopyIcon, FileZipIcon, TriangleAlertIcon } from "@/components/ui/icons"
import { AppIcon } from "@/components/ui/app-icon"
import { Chip } from "@/components/base/badges/chip"
import { Counter } from "@/components/base/badges/counter"
import { Button as BuiButton } from "@/components/base/buttons/button"
import { SearchField } from "@/components/base/search-field/search-field"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/base/segmented-control/segmented-control"
import {
  inspectArchiveFile,
  readArchiveEntry,
  type ArchiveEntryContent,
  type ArchiveInspectResult,
} from "@/lib/tauri"
import { getFileKind, hasPreviewMode, isMediaKind, languageFilenameFor } from "./editor-utils"
import { FileIcon } from "./file-icons"
import { JsonViewer } from "./json-viewer"
import { JsonlViewer } from "./jsonl-viewer"
import { MarkdownPreview } from "./markdown-preview"
import { MediaViewer } from "./media-viewer"
import { MermaidDiagram } from "./mermaid-diagram"
import { NotebookViewer } from "./notebook-viewer"
import { PdfViewer } from "./pdf-viewer"
import { SpeakButton } from "./speak-button"
import { SqliteViewer } from "./sqlite-viewer"
import { TableViewer } from "./table-viewer"
import { ViewerBarProvider, ViewerBarSlot } from "./viewer-bar"
import { WebpageViewer } from "./webpage-viewer"

const LazyDocViewer = dynamic(
  () => import("./doc-viewer").then((m) => ({ default: m.DocViewer })),
  { ssr: false }
)

const LazyEpubViewer = dynamic(
  () => import("./epub-viewer").then((m) => ({ default: m.EpubViewer })),
  { ssr: false }
)

const archiveCodeTheme = EditorView.theme({
  "&": { height: "100%", backgroundColor: "var(--bg)", color: "var(--cream)", fontSize: "13px" },
  ".cm-scroller": { fontFamily: "var(--font-mono-stack)", lineHeight: "1.65" },
  ".cm-gutters": { backgroundColor: "var(--bg)", color: "var(--dim)", border: "none", paddingLeft: "6px" },
})

const archiveCodeSyntax = syntaxHighlighting(
  HighlightStyle.define([
    { tag: [t.keyword, t.modifier, t.controlKeyword, t.operatorKeyword], color: "var(--syn-keyword)" },
    { tag: [t.string, t.special(t.string), t.regexp], color: "var(--syn-string)" },
    { tag: [t.number, t.bool, t.null, t.atom], color: "var(--syn-number)" },
    { tag: [t.comment, t.lineComment, t.blockComment], color: "var(--syn-comment)", fontStyle: "italic" },
    { tag: [t.function(t.variableName), t.function(t.propertyName), t.macroName], color: "var(--syn-function)" },
    { tag: [t.typeName, t.className, t.namespace], color: "var(--syn-type)" },
    { tag: [t.propertyName, t.attributeName], color: "var(--syn-property)" },
    { tag: [t.tagName, t.heading], color: "var(--syn-tag)", fontWeight: "600" },
    { tag: [t.link, t.url], color: "var(--syn-string)", textDecoration: "underline" },
    { tag: [t.punctuation, t.operator], color: "var(--muted)" },
  ])
)

function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 B"
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

function ArchiveEntryView({
  archiveLabel,
  entry,
  onBack,
}: {
  archiveLabel: string
  entry: ArchiveEntryContent
  onBack: () => void
}) {
  const leaf = entry.name.split("/").pop() ?? entry.name
  const kind = getFileKind(leaf)
  const isMedia = isMediaKind(kind)
  const isDoc = kind === "document"
  const isEpub = kind === "epub"
  const isSqlite = kind === "sqlite"
  const isNestedArchive = kind === "archive"
  const hasPreview = !entry.isBinary && entry.text !== null && hasPreviewMode(kind)
  const [preview, setPreview] = useState(hasPreview)
  const [language, setLanguage] = useState<Extension[]>([])
  const [copiedPath, setCopiedPath] = useState(false)
  const [entryBarTarget, setEntryBarTarget] = useState<HTMLDivElement | null>(null)

  useEffect(() => {
    setPreview(hasPreview)
  }, [entry.name, hasPreview])

  useEffect(() => {
    let live = true
    setLanguage([])
    LanguageDescription.matchFilename(languages, languageFilenameFor(leaf))
      ?.load()
      .then((support) => live && setLanguage([support]))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [leaf])

  const extensions = useMemo(
    () => [archiveCodeTheme, archiveCodeSyntax, EditorView.lineWrapping, ...language],
    [language]
  )

  const fullDisplayPath = `${archiveLabel}!/${entry.name}`
  const copyPath = () => {
    void navigator.clipboard.writeText(fullDisplayPath).then(() => {
      setCopiedPath(true)
      window.setTimeout(() => setCopiedPath(false), 1500)
    })
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--bg) text-(--cream)">
      <div className="flex h-9.5 shrink-0 items-center justify-between gap-2 border-b border-(--border-pixel) bg-(--bg-deep)/40 px-3">
        <div className="flex min-w-0 shrink items-center gap-1.5">
          <BuiButton variant="secondary" size="xs" onClick={onBack} className="shrink-0 gap-1">
            <AppIcon icon={ChevronLeftIcon} className="size-3" />
            Archive
          </BuiButton>
          <AppIcon icon={ChevronRightIcon} className="size-3 shrink-0 text-(--dim)" />
          <FileIcon name={leaf} className="!size-3.5 shrink-0" />
          <span className="max-w-[180px] truncate text-[12px] text-(--cream)" title={fullDisplayPath}>
            {leaf}
          </span>
        </div>

        <div ref={setEntryBarTarget} className="no-scrollbar flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto" />

        <div className="flex shrink-0 items-center gap-1.5">
          <BuiButton variant="secondary" size="xs" onClick={copyPath} title="Copy archive entry path">
            <AppIcon icon={copiedPath ? CheckIcon : CopyIcon} className={copiedPath ? "size-3 text-(--sev-ok)" : "size-3"} />
            {copiedPath ? "Copied" : "Copy path"}
          </BuiButton>
          {!entry.isBinary && entry.text && entry.text.trim().length > 0 && (
            <SpeakButton text={entry.text} fileKey={fullDisplayPath} />
          )}
          {hasPreview && (
            <SegmentedControl
              aria-label="Entry view mode"
              variant="solid"
              selectedKeys={new Set([preview ? "preview" : "source"])}
              onSelectionChange={(keys) => {
                const first = [...keys][0]
                if (first === "preview" || first === "source") setPreview(first === "preview")
              }}
            >
              <SegmentedControlItem id="preview" className="h-6 px-2.5 text-[12px]">
                {kind === "notebook" ? "Notebook" : kind === "table" ? "Table" : kind === "json" || kind === "jsonl" ? "Viewer" : "Preview"}
              </SegmentedControlItem>
              <SegmentedControlItem id="source" className="h-6 px-2.5 text-[12px]">
                {kind === "table" || kind === "json" || kind === "jsonl" ? "Text" : "Source"}
              </SegmentedControlItem>
            </SegmentedControl>
          )}
        </div>
      </div>

      <ViewerBarProvider target={entryBarTarget}>
      <div
        className={`min-h-0 flex-1 scroll-thin ${
          preview && (kind === "markdown" || kind === "mdx") ? "overflow-auto" : "overflow-hidden"
        }`}
      >
        {isSqlite && entry.absolutePath ? (
          <SqliteViewer path={entry.absolutePath} />
        ) : isNestedArchive && entry.absolutePath ? (
          <ArchiveViewer path={entry.absolutePath} />
        ) : isDoc && entry.absolutePath ? (
          <LazyDocViewer path={entry.absolutePath} displayPath={fullDisplayPath} />
        ) : isEpub && entry.absolutePath ? (
          <LazyEpubViewer path={entry.absolutePath} displayPath={fullDisplayPath} />
        ) : kind === "pdf" && entry.absolutePath ? (
          <PdfViewer name={leaf} absolutePath={entry.absolutePath} displayPath={fullDisplayPath} size={entry.size} />
        ) : isMedia && kind !== "pdf" && entry.absolutePath ? (
          <MediaViewer kind={kind} name={leaf} absolutePath={entry.absolutePath} size={entry.size} mime={entry.mime} />
        ) : entry.isBinary && entry.absolutePath ? (
          <MediaViewer kind="binary" name={leaf} absolutePath={entry.absolutePath} size={entry.size} mime={entry.mime} />
        ) : preview && kind === "notebook" && entry.text !== null ? (
          <NotebookViewer
            source={entry.text}
            fileName={leaf}
            displayPath={fullDisplayPath}
          />
        ) : preview && kind === "table" && entry.text !== null ? (
          <TableViewer source={entry.text} fileName={leaf} />
        ) : preview && (kind === "markdown" || kind === "mdx") && entry.text !== null ? (
          <MarkdownPreview source={entry.text} mdx={kind === "mdx"} />
        ) : preview && kind === "mermaid" && entry.text !== null ? (
          <MermaidDiagram code={entry.text} variant="standalone" />
        ) : preview && kind === "jsonl" && entry.text !== null ? (
          <div className="h-full min-h-0 flex-1 overflow-hidden">
            <JsonlViewer source={entry.text} />
          </div>
        ) : preview && kind === "json" && entry.text !== null ? (
          <JsonViewer source={entry.text} />
        ) : preview && (kind === "webpage" || kind === "svg") && entry.text !== null ? (
          <WebpageViewer source={entry.text} isSvg={kind === "svg"} />
        ) : (
          <CodeMirror
            value={entry.text ?? ""}
            readOnly
            editable={false}
            theme="none"
            height="100%"
            className="h-full"
            extensions={extensions}
            basicSetup={{ foldGutter: true, highlightActiveLine: false }}
          />
        )}
      </div>
      </ViewerBarProvider>
    </div>
  )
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
  const [activeEntry, setActiveEntry] = useState<ArchiveEntryContent | null>(null)
  const [entryLoading, setEntryLoading] = useState<string | null>(null)
  const [entryError, setEntryError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    setLoading(true)
    setError(null)
    setActiveEntry(null)
    setEntryLoading(null)
    setEntryError(null)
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

  const openEntry = (entryName: string) => {
    setEntryLoading(entryName)
    setEntryError(null)
    void readArchiveEntry({ repoUrl, filePath, path, entryName })
      .then((content) => setActiveEntry(content))
      .catch((err) => setEntryError(err instanceof Error ? err.message : String(err)))
      .finally(() => setEntryLoading(null))
  }

  if (activeEntry) {
    return (
      <ArchiveEntryView
        archiveLabel={filePath ?? path ?? "archive"}
        entry={activeEntry}
        onBack={() => setActiveEntry(null)}
      />
    )
  }

  if (error) {
    return <div className="p-6 text-[13px] text-(--sev-high)">{error}</div>
  }

  const archiveControls = (
    <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
      <div className="flex min-w-0 flex-1 items-center gap-2">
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
          className="w-[164px] shrink-0"
          fieldClassName="!h-7 !text-[11.5px]"
        />
        {data && (
          <Counter color="neutral">
            {data.totalEntries.toLocaleString()} {data.totalEntries === 1 ? "entry" : "entries"}
          </Counter>
        )}
      </div>
      {data && (
        <div className="hidden shrink-0 text-[11px] tabular-nums text-(--muted) sm:block">
          {formatBytes(data.fileSize)} → {formatBytes(data.totalUncompressed)}
        </div>
      )}
    </div>
  )

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--bg) text-(--cream)">
      <ViewerBarSlot
        fallback={
          <div className="flex h-9.5 shrink-0 items-center justify-between gap-2 border-b border-(--border-pixel) bg-(--bg-deep)/40 px-3">
            <AppIcon icon={FileZipIcon} className="size-4 shrink-0 text-primary" />
            {archiveControls}
          </div>
        }
      >
        {archiveControls}
      </ViewerBarSlot>

      {entryError && (
        <div className="flex shrink-0 items-center gap-2 border-b border-(--sev-high)/25 bg-(--sev-high)/10 px-4 py-2 text-[12px] text-(--sev-high)">
          <AppIcon icon={TriangleAlertIcon} className="size-3.5 shrink-0" />
          <span className="truncate">{entryError}</span>
        </div>
      )}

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
              const isOpening = entryLoading === entry.name
              if (entry.isDir) {
                return (
                  <div
                    key={`${entry.name}-${idx}`}
                    className="flex h-8 items-center gap-2.5 px-4 text-[12px] text-(--muted)"
                  >
                    <FileIcon name={leaf} folder className="!size-3.5 shrink-0" />
                    <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                  </div>
                )
              }
              return (
                <button
                  key={`${entry.name}-${idx}`}
                  type="button"
                  onClick={() => openEntry(entry.name)}
                  disabled={entryLoading !== null}
                  title={`Open ${entry.name}`}
                  className="group flex h-8 w-full cursor-pointer items-center gap-2.5 px-4 text-left text-[12px] transition-colors hover:bg-(--bg-card)/80 disabled:opacity-60"
                >
                  <FileIcon name={leaf} className="!size-3.5 shrink-0" />
                  <span className="min-w-0 flex-1 truncate text-(--cream-dark) group-hover:text-(--cream)">
                    {entry.name}
                  </span>
                  <span className="shrink-0 text-[11px] tabular-nums text-(--muted)">
                    {isOpening ? "Opening…" : formatBytes(entry.size)}
                  </span>
                  <AppIcon
                    icon={ChevronRightIcon}
                    className="size-3 shrink-0 text-(--dim) opacity-0 transition-opacity group-hover:opacity-100"
                  />
                </button>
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
