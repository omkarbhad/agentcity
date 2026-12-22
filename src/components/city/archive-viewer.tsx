"use client"

import { useEffect, useMemo, useState } from "react"
import CodeMirror, { EditorView, type Extension } from "@uiw/react-codemirror"
import { languages } from "@codemirror/language-data"
import { HighlightStyle, LanguageDescription, syntaxHighlighting } from "@codemirror/language"
import { tags as t } from "@lezer/highlight"
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon, CopyIcon } from "@/components/ui/icons"
import { AppIcon } from "@/components/ui/app-icon"
import { Chip } from "@/components/base/badges/chip"
import { Counter } from "@/components/base/badges/counter"
import { Button } from "@/components/base/buttons/button"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/base/segmented-control/segmented-control"
import {
  inspectArchiveFile,
  readArchiveEntry,
  type ArchiveEntryContent,
  type ArchiveInspectResult,
  type FileTarget,
} from "@/lib/tauri"
import { formatBytes } from "@/lib/format-bytes"
import { getFileKind, hasPreviewMode, languageFilenameFor } from "./editor-utils"
import { FileIcon } from "./file-icons"
import { FileView } from "./file-view"
import { isEditableText } from "./load-file"
import { SpeakButton } from "./speak-button"
import { ViewerBarProvider, ViewerMessage, ViewerSearch, ViewerToolbar } from "./viewer-bar"
import { VirtualList } from "./virtual-list"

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
  // Entries that are not sent as text are unpacked to a file for their viewer to read.
  const stat = entry.absolutePath
    ? { size: entry.size, mime: entry.mime, isBinary: entry.isBinary, tooLarge: !entry.isBinary, absolutePath: entry.absolutePath }
    : null
  const hasPreview = entry.text !== null && hasPreviewMode(kind)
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

  const editor = (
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
  )

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--bg) text-(--cream)">
      <div className="flex h-9.5 shrink-0 items-center justify-between gap-2 border-b border-(--border-pixel) bg-(--bg-deep)/40 px-3">
        <div className="flex min-w-0 shrink items-center gap-1.5">
          <Button variant="secondary" size="xs" onClick={onBack} className="shrink-0 gap-1">
            <AppIcon icon={ChevronLeftIcon} className="size-3" />
            Archive
          </Button>
          <AppIcon icon={ChevronRightIcon} className="size-3 shrink-0 text-(--dim)" />
          <FileIcon name={leaf} className="!size-3.5 shrink-0" />
          <span className="max-w-[180px] truncate text-[12px] text-(--cream)" title={fullDisplayPath}>
            {leaf}
          </span>
        </div>

        <div ref={setEntryBarTarget} className="no-scrollbar flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto" />

        <div className="flex shrink-0 items-center gap-1.5">
          <Button variant="secondary" size="xs" onClick={copyPath} title="Copy archive entry path">
            <AppIcon icon={copiedPath ? CheckIcon : CopyIcon} className={copiedPath ? "size-3 text-(--sev-ok)" : "size-3"} />
            {copiedPath ? "Copied" : "Copy path"}
          </Button>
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
        <div className="min-h-0 flex-1 overflow-hidden">
          {/* A 3D model or such kept as text has no file of its own, so its text is shown. */}
          {entry.text !== null && !isEditableText(kind, null) ? (
            editor
          ) : (
            <FileView
              name={leaf}
              file={{ path: entry.absolutePath ?? undefined }}
              displayPath={fullDisplayPath}
              stat={stat}
              text={entry.text}
              preview={preview}
            >
              {editor}
            </FileView>
          )}
        </div>
      </ViewerBarProvider>
    </div>
  )
}

const ENTRY_HEIGHT = 30

/** What is inside an archive; an entry opens in the viewer for its kind. */
export function ArchiveViewer({ repoUrl, filePath, path }: FileTarget) {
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

  if (error) return <ViewerMessage error>{error}</ViewerMessage>
  if (loading || !data) return <ViewerMessage>Reading the archive…</ViewerMessage>

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--bg) text-(--cream)">
      <ViewerToolbar>
        <Chip variant="caption" color="neutral" className="py-0 text-[10.5px] uppercase">
          {data.format}
        </Chip>
        {data.textPreview === null && (
          <ViewerSearch
            aria-label="Filter archive entries"
            placeholder="Filter entries…"
            value={query}
            onChange={setQuery}
          />
        )}
        <Counter color="neutral" className="shrink-0 tabular-nums">
          {query.trim()
            ? `${filtered.length.toLocaleString()} / `
            : data.truncated && !data.textPreview
              ? `First ${data.entries.length.toLocaleString()} of `
              : ""}
          {data.totalEntries.toLocaleString()} {data.totalEntries === 1 ? "entry" : "entries"}
        </Counter>
        <span className="flex-1" />
        {data.textPreview !== null && data.entries.length > 0 && (
          <Button variant="secondary" size="xs" disabled={entryLoading !== null} onClick={() => openEntry(data.entries[0].name)}>
            {entryLoading ? "Opening…" : "Open whole file"}
          </Button>
        )}
        <span className="hidden shrink-0 text-[11px] tabular-nums text-(--muted) sm:block">
          {formatBytes(data.fileSize)}, {data.textPreview !== null && data.truncated ? "over " : ""}
          {formatBytes(data.totalUncompressed)} unpacked
        </span>
      </ViewerToolbar>

      {entryError && (
        <p role="alert" className="shrink-0 truncate border-b border-(--border-pixel) bg-(--sev-high)/10 px-4 py-2 text-[12px] text-(--sev-high)">
          {entryError}
        </p>
      )}

      {data.textPreview !== null ? (
        <pre className="min-h-0 flex-1 overflow-auto p-4 font-mono text-[12px] leading-relaxed text-(--cream-dark) scroll-thin">
          {data.textPreview}
        </pre>
      ) : filtered.length === 0 ? (
        <ViewerMessage>{query.trim() ? "No entries match." : "This archive is empty."}</ViewerMessage>
      ) : (
        <VirtualList
          role="list"
          aria-label="Archive entries"
          count={filtered.length}
          rowHeight={ENTRY_HEIGHT}
          resetKey={query}
          className="flex-1 py-1"
        >
          {(index) => {
            const entry = filtered[index]
            const leaf = entry.name.replace(/\/$/, "").split("/").pop() ?? entry.name
            return (
              <button
                key={index}
                type="button"
                disabled={entry.isDir || entryLoading !== null}
                onClick={() => openEntry(entry.name)}
                style={{ height: ENTRY_HEIGHT }}
                className="group flex w-full items-center gap-2.5 px-4 text-left text-[12px] text-(--muted) enabled:cursor-pointer enabled:text-(--cream-dark) enabled:hover:bg-(--bg-card)"
              >
                <FileIcon name={leaf} folder={entry.isDir} className="!size-3.5 shrink-0" />
                <span className="min-w-0 flex-1 truncate" title={entry.name}>
                  {entry.name}
                </span>
                {!entry.isDir && (
                  <span className="shrink-0 text-[11px] tabular-nums text-(--muted)">
                    {entryLoading === entry.name ? "Opening…" : formatBytes(entry.size)}
                  </span>
                )}
              </button>
            )
          }}
        </VirtualList>
      )}
    </div>
  )
}
