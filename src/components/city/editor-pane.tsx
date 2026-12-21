"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import dynamic from "next/dynamic"
import { useQuery } from "@tanstack/react-query"
import { ContextMenu, DropdownMenu } from "radix-ui"
import { PlusIcon, TriangleAlertIcon, Building2Icon, CopyIcon, Trash2Icon, PencilIcon, GithubIcon, LockIcon, CheckIcon, MoreIcon, PinIcon, FolderOpenIcon, FolderPlusIcon } from "@/components/ui/icons"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@codecity/ui/components/dialog"
import { Button } from "@/components/base/buttons/button"
import { Input } from "@/components/base/input/input"
import { AppIcon } from "@/components/ui/app-icon"
import { Loader } from "@/components/ui/loader"
import { useHorizontalWheel } from "@/lib/use-horizontal-wheel"
import { ChromeTabs, type ChromeTabItem } from "./chrome-tabs"
import { PathBar } from "./path-bar"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/base/segmented-control/segmented-control"
import { LogoMark } from "@/components/logo"
import { fileCapabilities, revealInOS } from "@/lib/tauri"
import { cn } from "@codecity/ui/lib/utils"
import { FileIcon } from "./file-icons"
import { SpeakButton } from "./speak-button"
import { ViewerBarProvider } from "./viewer-bar"
import { cleanErrorMessage, findFunctionLine, getFileKind, getGitHubFileUrl, getLang, hasPreviewMode, isMediaKind, isStructuredBinaryKind } from "./editor-utils"
import { useCityStore } from "./use-city-store"
import { isDirty, useEditorStore, type EditorTab } from "./use-editor-store"
import { getRevealLabel, shouldShowPathActions } from "./file-tree-helpers"

export { editorSyntax } from "./editor-syntax"

const ViewerLoading = () => (
  <div className="flex h-full items-center justify-center bg-(--bg)">
    <Loader size="sm" text="Loading viewer…" />
  </div>
)

const CodeEditorView = dynamic(() => import("./code-editor-view").then((m) => ({ default: m.CodeEditorView })), { ssr: false, loading: ViewerLoading })
const ArchiveViewer = dynamic(() => import("./archive-viewer").then((m) => ({ default: m.ArchiveViewer })), { ssr: false, loading: ViewerLoading })
const DiffViewer = dynamic(() => import("./diff-viewer").then((m) => ({ default: m.DiffViewer })), { ssr: false, loading: ViewerLoading })
const DocViewer = dynamic(() => import("./doc-viewer").then((m) => ({ default: m.DocViewer })), { ssr: false, loading: ViewerLoading })
const EpubViewer = dynamic(() => import("./epub-viewer").then((m) => ({ default: m.EpubViewer })), { ssr: false, loading: ViewerLoading })
const FontViewer = dynamic(() => import("./font-viewer").then((m) => ({ default: m.FontViewer })), { ssr: false, loading: ViewerLoading })
const HarViewer = dynamic(() => import("./har-viewer").then((m) => ({ default: m.HarViewer })), { ssr: false, loading: ViewerLoading })
const HexViewer = dynamic(() => import("./hex-viewer").then((m) => ({ default: m.HexViewer })), { ssr: false, loading: ViewerLoading })
const LogViewer = dynamic(() => import("./log-viewer").then((m) => ({ default: m.LogViewer })), { ssr: false, loading: ViewerLoading })
const Model3DViewer = dynamic(() => import("./model-3d-viewer").then((m) => ({ default: m.Model3DViewer })), { ssr: false, loading: ViewerLoading })
const TensorViewer = dynamic(() => import("./tensor-viewer").then((m) => ({ default: m.TensorViewer })), { ssr: false, loading: ViewerLoading })
const JsonViewer = dynamic(() => import("./json-viewer").then((m) => ({ default: m.JsonViewer })), { ssr: false, loading: ViewerLoading })
const JsonlViewer = dynamic(() => import("./jsonl-viewer").then((m) => ({ default: m.JsonlViewer })), { ssr: false, loading: ViewerLoading })
const MarkdownPreview = dynamic(() => import("./markdown-preview").then((m) => ({ default: m.MarkdownPreview })), { ssr: false, loading: ViewerLoading })
const MediaViewer = dynamic(() => import("./media-viewer").then((m) => ({ default: m.MediaViewer })), { ssr: false, loading: ViewerLoading })
const MermaidDiagram = dynamic(() => import("./mermaid-diagram").then((m) => ({ default: m.MermaidDiagram })), { ssr: false, loading: ViewerLoading })
const NotebookViewer = dynamic(() => import("./notebook-viewer").then((m) => ({ default: m.NotebookViewer })), { ssr: false, loading: ViewerLoading })
const PdfViewer = dynamic(() => import("./pdf-viewer").then((m) => ({ default: m.PdfViewer })), { ssr: false, loading: ViewerLoading })
const SqliteViewer = dynamic(() => import("./sqlite-viewer").then((m) => ({ default: m.SqliteViewer })), { ssr: false, loading: ViewerLoading })
const TableViewer = dynamic(() => import("./table-viewer").then((m) => ({ default: m.TableViewer })), { ssr: false, loading: ViewerLoading })
const WebpageViewer = dynamic(() => import("./webpage-viewer").then((m) => ({ default: m.WebpageViewer })), { ssr: false, loading: ViewerLoading })

const baseName = (path: string) => path.split("/").pop() ?? path
const errorText = (e: unknown) => cleanErrorMessage(e instanceof Error ? e.message : String(e))

// ── Bridge: anything that "opens source" opens a tab ─────────────────────────

export function useEditorBridge(onFilesChanged?: () => void) {
  const codeViewer = useCityStore((s) => s.codeViewer)
  const closeCodeViewer = useCityStore((s) => s.closeCodeViewer)
  const repoUrl = useCityStore((s) => s.repoUrl)
  const setRepoUrl = useEditorStore((s) => s.setRepoUrl)
  const open = useEditorStore((s) => s.open)
  const setFilesChanged = useEditorStore((s) => s.setFilesChanged)

  useEffect(() => setRepoUrl(repoUrl), [repoUrl, setRepoUrl])
  useEffect(() => setFilesChanged(onFilesChanged ?? null), [onFilesChanged, setFilesChanged])
  useEffect(() => {
    if (!codeViewer) return
    open(codeViewer.filePath, codeViewer.functionName)
    closeCodeViewer()
  }, [codeViewer, open, closeCodeViewer])
}

/** Whether files in this project can be edited (local folders only). */
export function useFileCapabilities() {
  const repoUrl = useCityStore((s) => s.repoUrl)
  const { data } = useQuery({
    queryKey: ["file-capabilities", repoUrl],
    enabled: !!repoUrl,
    queryFn: () => fileCapabilities(repoUrl),
    staleTime: Infinity,
  })
  return data ?? { editable: false, reason: null }
}

// ── Tab strip ───────────────────────────────────────────────────────────────

export function EditorTabStrip({ embedded = false }: { embedded?: boolean }) {
  const tabs = useEditorStore((s) => s.tabs)
  const active = useEditorStore((s) => s.active)
  const repoUrl = useEditorStore((s) => s.repoUrl)
  const pinnedList = useEditorStore((s) => s.pinnedByRepo[s.repoUrl] ?? EMPTY_STRINGS)
  const activate = useEditorStore((s) => s.activate)
  const requestClose = useEditorStore((s) => s.requestClose)
  const closeOthers = useEditorStore((s) => s.closeOthers)
  const closeAll = useEditorStore((s) => s.closeAll)
  const togglePin = useEditorStore((s) => s.togglePin)
  const pinnedSet = useMemo(() => new Set(pinnedList), [pinnedList])

  const items = useMemo<ChromeTabItem[]>(
    () =>
      tabs.map((tab) => ({
        id: tab.path,
        name: baseName(tab.path),
        title: tab.path,
        pinned: Boolean(repoUrl) && pinnedSet.has(tab.path),
        dirty: isDirty(tab),
        loading: tab.loading,
      })),
    [tabs, repoUrl, pinnedSet],
  )

  if (tabs.length === 0) return null

  return (
    <div className={cn("flex min-w-0 items-center", embedded ? "flex-1" : "shrink-0 border-b border-(--border-pixel) px-1")}>
      <ChromeTabs
        items={items}
        activeId={active}
        onActivate={(id) => activate(id)}
        onClose={(id) => requestClose(id)}
        onCloseOthers={(id) => closeOthers(id)}
        onCloseAll={() => closeAll()}
        onTogglePin={repoUrl ? (id) => togglePin(id) : undefined}
        leading={
          <>
            <Button
              variant="quiet"
              size="xs"
              role="tab"
              aria-selected={active === null}
              onClick={() => activate(null)}
              className={cn(
                "h-8 shrink-0 gap-1.5 rounded-[10px] pl-2 pr-2.5 text-[12.5px]",
                active === null
                  ? "bg-(--bg) font-medium text-(--cream) shadow-[0_0_0_1px_var(--border-pixel)]"
                  : "text-(--muted) hover:bg-(--bg-card) hover:text-(--cream)",
              )}
            >
              <LogoMark className="size-4 rounded-[4px]" />
              City
            </Button>
            <span className="mx-0.5 h-4 w-px shrink-0 bg-(--border-pixel)" aria-hidden="true" />
          </>
        }
      />
    </div>
  )
}

// ── Editor for the front tab ────────────────────────────────────────────────

export function EditorPane({ projectName }: { projectName?: string } = {}) {
  const tabs = useEditorStore((s) => s.tabs)
  const active = useEditorStore((s) => s.active)
  const tab = tabs.find((t) => t.path === active)
  if (!tab) return null
  return <FileEditor key={tab.path} tab={tab} projectName={projectName} />
}

function FileEditor({ tab, projectName }: { tab: EditorTab; projectName?: string }) {
  const repoUrl = useCityStore((s) => s.repoUrl)
  const edit = useEditorStore((s) => s.edit)
  const save = useEditorStore((s) => s.save)
  const requestDialog = useEditorStore((s) => s.requestDialog)
  const clearReveal = useEditorStore((s) => s.clearReveal)
  const { editable, reason } = useFileCapabilities()
  const lang = getLang(tab.path)
  const kind = getFileKind(tab.path)
  const isMedia = isMediaKind(kind)
  const isStructured = isStructuredBinaryKind(kind)
  const isBinaryFallback = !isMedia && !isStructured && Boolean(tab.stat?.isBinary)
  const hasPreview = !isMedia && !isStructured && !isBinaryFallback && hasPreviewMode(kind)
  const [preview, setPreview] = useState(hasPreview)
  const [saving, setSaving] = useState(false)
  const [copiedPath, setCopiedPath] = useState(false)
  const savingRef = useRef(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [viewerBarTarget, setViewerBarTarget] = useState<HTMLDivElement | null>(null)
  useHorizontalWheel(viewerBarTarget)
  const openTab = useEditorStore((s) => s.open)
  const dirty = isDirty(tab)

  const doSave = useCallback(async () => {
    // One write at a time, so an older save can't land after a newer one.
    if (!editable || !dirty || savingRef.current) return
    savingRef.current = true
    setSaving(true)
    setSaveError(null)
    try {
      await save(tab.path)
    } catch (e) {
      setSaveError(errorText(e))
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }, [editable, dirty, save, tab.path])

  // ⌘S / Ctrl+S saves the front tab.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault()
        void doSave()
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [doSave])

  // "View source" on a function or search match (`#L<1-based line>`): jump once loaded.
  // A Markdown tab in preview switches to the source first; the jump waits for the editor.
  const revealLine = useMemo(() => {
    if (tab.loading || !tab.revealFunction) return null
    const lineMatch = /^#L(\d+)$/.exec(tab.revealFunction)
    return lineMatch
      ? Math.max(0, Number.parseInt(lineMatch[1], 10) - 1)
      : findFunctionLine(tab.content, tab.revealFunction, lang)
  }, [tab.loading, tab.revealFunction, tab.content, lang])

  useEffect(() => {
    if (tab.loading || !tab.revealFunction) return
    if (revealLine === null) {
      clearReveal(tab.path)
      return
    }
    if (preview && hasPreview) {
      setPreview(false)
    }
  }, [tab.loading, tab.revealFunction, tab.path, revealLine, clearReveal, preview, hasPreview])

  const handleRevealHandled = useCallback(() => {
    clearReveal(tab.path)
  }, [clearReveal, tab.path])

  const githubUrl = getGitHubFileUrl(repoUrl, tab.path, null)
  const menuItem =
    "flex h-8 cursor-pointer items-center gap-2.5 rounded-[9px] px-2 text-[13px] text-(--cream-dark) outline-none transition-colors data-[highlighted]:bg-(--bg-raised) data-[highlighted]:text-(--cream)"
  const folders = tab.path.split("/").slice(0, -1)

  return (
    <div className="absolute inset-0 z-30 flex flex-col bg-(--bg)">
      {/* Single unified viewer bar — container-query collapses secondary labels cleanly */}
      <div className="@container/vbar flex h-9.5 shrink-0 items-center gap-1.5 border-b border-(--border-pixel) bg-(--bg) pl-3 pr-2.5">
        <div className="min-w-0 max-w-[34%] shrink" title={tab.path}>
          <PathBar
            rootLabel={projectName}
            folders={folders}
            fileName={baseName(tab.path)}
            fullPath={tab.path}
            onFolderClick={(index) => {
              const target = index < 0 ? "" : folders.slice(0, index + 1).join("/")
              window.dispatchEvent(new CustomEvent("codecity:reveal-folder", { detail: target }))
            }}
            onFileClick={() => {
              window.dispatchEvent(new CustomEvent("codecity:reveal-file", { detail: tab.path }))
            }}
            onSubmitPath={(value) => {
              const rel = value.replace(/^\.?\/+/, "").replace(/\/+$/, "")
              if (!rel) return "Type a path inside this project"
              const last = rel.split("/").pop() ?? rel
              if (last.includes(".")) openTab(rel)
              else window.dispatchEvent(new CustomEvent("codecity:reveal-folder", { detail: rel }))
              return null
            }}
          />
        </div>

        <div ref={setViewerBarTarget} className="no-scrollbar flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto" />

        <Button
          type="button"
          variant="quiet"
          size="xs"
          onClick={() => {
            void navigator.clipboard.writeText(tab.path).then(() => {
              setCopiedPath(true)
              window.setTimeout(() => setCopiedPath(false), 1500)
            })
          }}
          title={`Copy path (${tab.path})`}
          aria-label="Copy file path"
          className="h-7 shrink-0 gap-1.5 rounded-2lg px-2 text-[12px] font-medium text-text-secondary hover:text-text-primary"
        >
          <AppIcon icon={copiedPath ? CheckIcon : CopyIcon} className={copiedPath ? "size-3.5 text-(--sev-ok)" : "size-3.5"} />
          <span className="hidden @[680px]/vbar:inline">{copiedPath ? "Copied" : "Copy path"}</span>
        </Button>

        {saveError && (
          <span className="flex max-w-[220px] items-center gap-1.5 truncate rounded-[6px] bg-[color-mix(in_srgb,var(--sev-high)_14%,transparent)] px-2 py-0.5 text-[11.5px] text-(--sev-high)" title={saveError}>
            <AppIcon icon={TriangleAlertIcon} className="size-3.5 shrink-0" />
            {saveError}
          </span>
        )}
        {!editable && (
          <span className="hidden shrink-0 items-center gap-1 rounded-[6px] border border-(--border-pixel) bg-(--bg-card) px-2 py-0.5 text-[11px] text-(--muted) lg:flex" title={reason ?? "Read-only"}>
            <AppIcon icon={LockIcon} className="size-3" />
            Read-only
          </span>
        )}
        {/* Saved is a quiet note; only unsaved changes get a button */}
        {editable && (dirty || saving ? (
          <Button variant="primary" size="xs" disabled={saving} onClick={() => void doSave()} title="Save (⌘S)">
            {saving ? "Saving…" : "Save"}
          </Button>
        ) : (
          <span className="flex shrink-0 items-center gap-1 text-[12px] text-(--muted)">
            <AppIcon icon={CheckIcon} className="size-3.5" />
            Saved
          </span>
        ))}

        {!tab.loading && !tab.error && !isMedia && !isStructured && !isBinaryFallback && tab.content.trim().length > 0 && (
          <SpeakButton text={tab.content} fileKey={tab.path} />
        )}

        {hasPreview && (
          <SegmentedControl
            aria-label="File view mode"
            variant="solid"
            selectedKeys={new Set([preview ? "preview" : "source"])}
            onSelectionChange={(keys) => {
              const first = [...keys][0]
              if (first === "preview") {
                setPreview(true)
              } else if (first === "source") {
                setPreview(false)
              }
            }}
          >
            <SegmentedControlItem id="preview" className="h-6 px-2.5 text-[12px]">
              {kind === "notebook" ? "Notebook" : kind === "table" ? "Table" : kind === "json" || kind === "jsonl" ? "Viewer" : "Preview"}
            </SegmentedControlItem>
            <SegmentedControlItem id="source" className="h-6 px-2.5 text-[12px]">
              {kind === "table" || kind === "json" || kind === "jsonl" ? "Text" : editable ? "Edit" : "Source"}
            </SegmentedControlItem>
          </SegmentedControl>
        )}

        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <Button
              variant="quiet"
              size="xs"
              iconOnly
              leadingIcon={MoreIcon}
              aria-label="File actions"
              title="File actions"
              className="size-7 p-0 text-(--muted) hover:bg-(--bg-raised) hover:text-(--cream) data-[state=open]:bg-(--bg-raised) data-[state=open]:text-(--cream)"
            />
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content align="end" sideOffset={6} className="z-50 min-w-[190px] rounded-[14px] border border-(--border-pixel) bg-(--bg-card) p-1 shadow-(--shadow-lg) outline-none">
              <DropdownMenu.Item className={menuItem} onSelect={() => void navigator.clipboard.writeText(tab.path)}>
                <AppIcon icon={CopyIcon} className="text-(--muted)" /> Copy path
              </DropdownMenu.Item>
              {githubUrl && (
                <DropdownMenu.Item asChild className={menuItem}>
                  <a href={githubUrl} target="_blank" rel="noopener noreferrer">
                    <AppIcon icon={GithubIcon} className="text-(--muted)" /> Open on GitHub
                  </a>
                </DropdownMenu.Item>
              )}
              {editable && (
                <>
                  <DropdownMenu.Separator className="mx-2 my-1 h-px bg-(--border-pixel)" />
                  <DropdownMenu.Item className={menuItem} onSelect={() => requestDialog({ kind: "rename", path: tab.path })}>
                    <AppIcon icon={PencilIcon} className="text-(--muted)" /> Rename
                  </DropdownMenu.Item>
                  <DropdownMenu.Item className={cn(menuItem, "data-[highlighted]:text-(--sev-high)")} onSelect={() => requestDialog({ kind: "delete", path: tab.path })}>
                    <AppIcon icon={Trash2Icon} className="text-(--muted)" /> Move to Trash
                  </DropdownMenu.Item>
                </>
              )}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </div>

      {/* Body */}
      <ViewerBarProvider target={viewerBarTarget}>
      <div
        className={cn(
          "relative min-h-0 flex-1 scroll-thin",
          preview && (kind === "markdown" || kind === "mdx") ? "overflow-auto" : "overflow-hidden"
        )}
      >
        {tab.loading && <p className="p-6 text-[13px] text-(--muted)">Loading {baseName(tab.path)}…</p>}
        {tab.error && (
          <div className="m-6 flex max-w-lg items-start gap-2 rounded-[10px] bg-[color-mix(in_srgb,var(--sev-high)_12%,transparent)] px-4 py-3 text-[13px] text-(--sev-high)">
            <AppIcon icon={TriangleAlertIcon} className="mt-0.5 size-4 shrink-0" />
            {tab.error}
          </div>
        )}
        {!tab.loading && !tab.error && (kind === "sqlite" ? (
          <SqliteViewer repoUrl={repoUrl} filePath={tab.path} />
        ) : kind === "archive" ? (
          <ArchiveViewer repoUrl={repoUrl} filePath={tab.path} />
        ) : kind === "document" ? (
          <DocViewer repoUrl={repoUrl} filePath={tab.path} displayPath={tab.path} />
        ) : kind === "epub" ? (
          <EpubViewer repoUrl={repoUrl} filePath={tab.path} displayPath={tab.path} />
        ) : kind === "tensor" ? (
          <TensorViewer repoUrl={repoUrl} filePath={tab.path} displayPath={tab.path} />
        ) : kind === "model3d" ? (
          <Model3DViewer repoUrl={repoUrl} filePath={tab.path} fileName={baseName(tab.path)} size={tab.stat?.size} />
        ) : kind === "font" ? (
          <FontViewer repoUrl={repoUrl} filePath={tab.path} fileName={baseName(tab.path)} size={tab.stat?.size} />
        ) : kind === "hex" ? (
          <HexViewer repoUrl={repoUrl} filePath={tab.path} fileName={baseName(tab.path)} />
        ) : kind === "pdf" && tab.stat ? (
          <PdfViewer
            name={baseName(tab.path)}
            absolutePath={tab.stat.absolutePath}
            displayPath={tab.path}
            size={tab.stat.size}
          />
        ) : isMedia && kind !== "pdf" && tab.stat ? (
          <MediaViewer
            kind={kind}
            name={baseName(tab.path)}
            absolutePath={tab.stat.absolutePath}
            size={tab.stat.size}
            mime={tab.stat.mime}
          />
        ) : isBinaryFallback && tab.stat ? (
          <MediaViewer
            kind="binary"
            name={baseName(tab.path)}
            absolutePath={tab.stat.absolutePath}
            size={tab.stat.size}
            mime={tab.stat.mime}
          />
        ) : preview && kind === "notebook" ? (
          <NotebookViewer
            source={tab.content}
            fileName={baseName(tab.path)}
            displayPath={tab.path}
            filePath={tab.path}
            absolutePath={tab.stat?.absolutePath}
            repoUrl={repoUrl}
            onOpenRelativeFile={(rel) => useEditorStore.getState().open(rel)}
          />
        ) : preview && kind === "table" ? (
          <TableViewer source={tab.content} fileName={baseName(tab.path)} />
        ) : preview && kind === "diff" ? (
          <DiffViewer source={tab.content} fileName={baseName(tab.path)} />
        ) : preview && kind === "log" ? (
          <LogViewer source={tab.content} fileName={baseName(tab.path)} />
        ) : preview && kind === "har" ? (
          <HarViewer source={tab.content} fileName={baseName(tab.path)} />
        ) : preview && (kind === "markdown" || kind === "mdx") ? (
          <MarkdownPreview
            source={tab.content}
            mdx={kind === "mdx"}
            filePath={tab.path}
            absolutePath={tab.stat?.absolutePath}
            repoUrl={repoUrl}
            onOpenRelativeFile={(rel) => useEditorStore.getState().open(rel)}
          />
        ) : preview && kind === "mermaid" ? (
          <MermaidDiagram code={tab.content} variant="standalone" />
        ) : preview && kind === "jsonl" ? (
          <div className="h-full min-h-0 flex-1 overflow-hidden">
            <JsonlViewer source={tab.content} />
          </div>
        ) : preview && kind === "json" ? (
          <JsonViewer source={tab.content} editable={editable} onChange={(val) => edit(tab.path, val)} />
        ) : preview && (kind === "webpage" || kind === "svg") ? (
          <WebpageViewer source={tab.content} isSvg={kind === "svg"} />
        ) : (
          <CodeEditorView
            path={tab.path}
            value={tab.content}
            editable={editable}
            revealLine={preview ? null : revealLine}
            onRevealHandled={handleRevealHandled}
            onChange={(value) => edit(tab.path, value)}
          />
        ))}
      </div>
      </ViewerBarProvider>
    </div>
  )
}

// ── Create / rename / delete / unsaved-close dialogs ────────────────────────

const EMPTY_STRINGS: string[] = []
const EMPTY_GROUPS: import("./use-editor-store").FileGroup[] = []

export function FileDialogs() {
  const dialog = useEditorStore((s) => s.dialog)
  const requestDialog = useEditorStore((s) => s.requestDialog)
  const groups = useEditorStore((s) => s.groupsByRepo[s.repoUrl] ?? EMPTY_GROUPS)
  const { create, createDir, rename, remove, close, save, createGroup, addPathsToGroup } = useEditorStore.getState()
  const filesChanged = useEditorStore((s) => s.filesChanged)
  const [value, setValue] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setError(null)
    setBusy(false)
    if (dialog?.kind === "create" || dialog?.kind === "createDir") setValue(dialog.path ? `${dialog.path}/` : "")
    if (dialog?.kind === "rename") setValue(dialog.path)
    if (dialog?.kind === "group") setValue("")
  }, [dialog])

  if (!dialog) return null
  const dismiss = () => requestDialog(null)
  const run = async (action: () => Promise<void>, changesTree: boolean) => {
    // Enter in the path field submits even while the button is disabled.
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await action()
      dismiss()
      if (changesTree) filesChanged?.()
    } catch (e) {
      setError(errorText(e))
      setBusy(false)
    }
  }
  const cleanPath = value.trim().replace(/^\/+/, "")

  if (dialog.kind === "group") {
    return (
      <Dialog open onOpenChange={(open) => !open && dismiss()}>
        <DialogContent className="overflow-hidden rounded-[16px] border border-(--border-pixel) bg-(--bg) p-5 shadow-(--shadow-lg) sm:max-w-[400px]">
          <DialogHeader>
            <DialogTitle className="text-[15px] font-medium text-(--cream)">Group files</DialogTitle>
            <DialogDescription className="text-[12.5px] text-(--muted)">
              Add {dialog.paths.length} {dialog.paths.length === 1 ? "file" : "files"} to an existing group or create a new one.
            </DialogDescription>
          </DialogHeader>
          {groups.length > 0 && (
            <div className="space-y-1">
              <div className="text-[11px] font-medium text-(--muted)">Existing groups</div>
              <div className="max-h-36 space-y-1 overflow-y-auto scroll-thin">
                {groups.map((g) => (
                  <Button
                    key={g.id}
                    variant="secondary"
                    size="small"
                    onClick={() => {
                      addPathsToGroup(g.id, dialog.paths)
                      dismiss()
                    }}
                    className="w-full justify-start gap-2 px-2.5 text-left text-[12.5px] font-normal text-(--cream)"
                  >
                    <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: g.color }} />
                    <span className="min-w-0 flex-1 truncate font-medium">{g.name}</span>
                    <span className="text-[11px] text-(--muted)">{g.paths.length}</span>
                  </Button>
                ))}
              </div>
            </div>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (!value.trim()) return
              createGroup(value.trim(), dialog.paths)
              dismiss()
            }}
            className="space-y-3"
          >
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-(--muted)">New group</div>
              <Input
                autoFocus
                value={value}
                onChange={setValue}
                aria-label="Group name"
                placeholder="e.g. Auth Flow, Core API, UI Shell…"
              />
            </div>
            <DialogFooter className="gap-2">
              <Button type="button" variant="secondary" onClick={dismiss}>Cancel</Button>
              <Button type="submit" disabled={!value.trim()}>Create group</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    )
  }

  const copy =
    dialog.kind === "deleteMany"
      ? {
          title: `Move ${dialog.paths.length} ${dialog.paths.length === 1 ? "file" : "files"} to the Trash?`,
          description: "You can restore them from the Trash.",
        }
      : {
          create: { title: "New file", description: "Path inside the project, e.g. src/utils/format.ts. Missing folders are created." },
          createDir: { title: "New folder", description: "Folder path inside the project, e.g. src/utils/helpers." },
          rename: { title: "Rename or move", description: "New path inside the project." },
          delete: { title: `Move ${baseName(dialog.path)} to the Trash?`, description: "You can restore it from the Trash." },
          unsaved: { title: `Save changes to ${baseName(dialog.path)}?`, description: "Your changes will be lost if you don't save them." },
        }[dialog.kind]

  return (
    <Dialog open onOpenChange={(open) => !open && dismiss()}>
      <DialogContent className="overflow-hidden rounded-[16px] border border-(--border-pixel) bg-(--bg) p-5 shadow-(--shadow-lg) sm:max-w-[420px]">
        <DialogHeader>
          <DialogTitle className="text-[15px] font-medium text-(--cream)">{copy.title}</DialogTitle>
          <DialogDescription className="text-[13px] text-(--muted)">{copy.description}</DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (dialog.kind === "create" && cleanPath && !cleanPath.endsWith("/")) void run(() => create(cleanPath), true)
            if (dialog.kind === "createDir" && cleanPath) void run(() => createDir(cleanPath.replace(/\/+$/, "")), false)
            if (dialog.kind === "rename" && cleanPath && cleanPath !== dialog.path) void run(() => rename(dialog.path, cleanPath), true)
            if (dialog.kind === "delete") void run(() => remove(dialog.path), true)
            if (dialog.kind === "deleteMany") {
              void run(async () => {
                for (const p of dialog.paths) await remove(p)
              }, true)
            }
            if (dialog.kind === "unsaved") void run(async () => { await save(dialog.path); close(dialog.path) }, false)
          }}
          className="space-y-4"
        >
          {(dialog.kind === "create" || dialog.kind === "createDir" || dialog.kind === "rename") && (
            <Input
              autoFocus
              value={value}
              onChange={setValue}
              aria-label={dialog.kind === "createDir" ? "Folder path" : "File path"}
              placeholder={dialog.kind === "createDir" ? "src/new-folder" : "src/new-file.ts"}
            />
          )}
          {error && <p className="rounded-[10px] bg-[color-mix(in_srgb,var(--sev-high)_12%,transparent)] px-3 py-2 text-[13px] text-(--sev-high)">{error}</p>}
          <DialogFooter className="gap-2">
            {dialog.kind === "unsaved" ? (
              <>
                <Button type="button" variant="quiet" disabled={busy} onClick={() => { close(dialog.path); dismiss() }}>Don&apos;t save</Button>
                <Button type="button" variant="secondary" onClick={dismiss}>Cancel</Button>
                <Button type="submit" disabled={busy}>Save</Button>
              </>
            ) : (
              <>
                <Button type="button" variant="secondary" onClick={dismiss}>Cancel</Button>
                <Button type="submit" variant={dialog.kind === "delete" || dialog.kind === "deleteMany" ? "danger" : "primary"} disabled={busy || ((dialog.kind === "create" || dialog.kind === "createDir" || dialog.kind === "rename") && !cleanPath)}>
                  {dialog.kind === "create" || dialog.kind === "createDir" ? "Create" : dialog.kind === "rename" ? "Rename" : "Move to Trash"}
                </Button>
              </>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

// ── Right-click menu for Explorer rows ──────────────────────────────────────


const menuItem =
  "flex h-8 cursor-pointer select-none items-center gap-2 rounded-[6px] px-2.5 text-[13px] text-(--cream-dark) outline-none data-[highlighted]:bg-(--bg-raised) data-[highlighted]:text-(--cream) data-[disabled]:pointer-events-none data-[disabled]:opacity-40"

/** Wraps a file-tree row with Open / New file / Rename / Move to Trash / Copy path. */
export function FileContextMenu({ path, isFile, children }: { path: string; isFile: boolean; children: React.ReactNode }) {
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>{children}</ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content className="z-[200] min-w-[200px] rounded-[10px] border border-(--border-pixel) bg-(--bg-card) p-1 shadow-(--shadow-lg)">
          <FileMenuItems path={path} isFile={isFile} />
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  )
}

// Mounted only while a menu is open, so tree rows don't each hold store and query subscriptions.
function FileMenuItems({ path, isFile }: { path: string; isFile: boolean }) {
  const { editable } = useFileCapabilities()
  const requestDialog = useEditorStore((s) => s.requestDialog)
  const open = useEditorStore((s) => s.open)
  const togglePin = useEditorStore((s) => s.togglePin)
  const repoUrl = useEditorStore((s) => s.repoUrl)
  const clipboard = useEditorStore((s) => s.clipboard)
  const setClipboard = useEditorStore((s) => s.setClipboard)
  const duplicate = useEditorStore((s) => s.duplicate)
  const pasteInto = useEditorStore((s) => s.pasteInto)
  const isPinned = useEditorStore((s) => (s.pinnedByRepo[s.repoUrl] ?? EMPTY_STRINGS).includes(path))
  const showPathActions = shouldShowPathActions(path)
  const folder = isFile ? path.split("/").slice(0, -1).join("/") : path
  const isLocalRepo = Boolean(repoUrl && !repoUrl.startsWith("http://") && !repoUrl.startsWith("https://") && !repoUrl.startsWith("git@"))
  const absPath = isLocalRepo ? (path ? `${repoUrl.replace(/[\\/]+$/, "")}/${path}` : repoUrl) : ""

  return (
    <>
      {isFile && (
        <>
          <ContextMenu.Item className={menuItem} onSelect={() => open(path)}>
            Open
          </ContextMenu.Item>
          <ContextMenu.Item className={menuItem} onSelect={() => togglePin(path)}>
            <AppIcon icon={PinIcon} className={isPinned ? "size-3.5 text-primary" : "size-3.5 text-(--muted)"} active={isPinned} />
            {isPinned ? "Unpin tab" : "Pin file & tab"}
          </ContextMenu.Item>
          <ContextMenu.Item className={menuItem} onSelect={() => requestDialog({ kind: "group", paths: [path] })}>
            <AppIcon icon={FolderPlusIcon} className="size-3.5 text-(--muted)" />
            Add to group…
          </ContextMenu.Item>
          <ContextMenu.Separator className="my-1 h-px bg-(--border-pixel)" />
        </>
      )}
      {editable && (
        <>
          <ContextMenu.Item className={menuItem} onSelect={() => requestDialog({ kind: "create", path: folder })}>
            <AppIcon icon={PlusIcon} className="size-3.5 text-(--muted)" />
            New file{folder ? " here" : ""}…
          </ContextMenu.Item>
          <ContextMenu.Item className={menuItem} onSelect={() => requestDialog({ kind: "createDir", path: folder })}>
            <AppIcon icon={FolderPlusIcon} className="size-3.5 text-(--muted)" />
            New folder{folder ? " here" : ""}…
          </ContextMenu.Item>
        </>
      )}
      {showPathActions && editable && (
        <>
          <ContextMenu.Item className={menuItem} onSelect={() => requestDialog({ kind: "rename", path })}>
            <AppIcon icon={PencilIcon} className="size-3.5 text-(--muted)" />
            Rename…
          </ContextMenu.Item>
          <ContextMenu.Item className={menuItem} onSelect={() => void duplicate(path).catch((err) => console.error("Duplicate failed:", err))}>
            <AppIcon icon={CopyIcon} className="size-3.5 text-(--muted)" />
            Duplicate
          </ContextMenu.Item>
          <ContextMenu.Item className={menuItem} onSelect={() => setClipboard({ mode: "cut", paths: [path] })}>
            <AppIcon icon={PencilIcon} className="size-3.5 text-(--muted)" />
            Cut
          </ContextMenu.Item>
        </>
      )}
      {showPathActions && (
        <ContextMenu.Item className={menuItem} onSelect={() => setClipboard({ mode: "copy", paths: [path] })}>
          <AppIcon icon={CopyIcon} className="size-3.5 text-(--muted)" />
          Copy
        </ContextMenu.Item>
      )}
      {editable && clipboard && clipboard.paths.length > 0 && (
        <ContextMenu.Item className={menuItem} onSelect={() => void pasteInto(folder).catch((err) => console.error("Paste failed:", err))}>
          <AppIcon icon={CopyIcon} className="size-3.5 text-(--muted)" />
          Paste
        </ContextMenu.Item>
      )}
      {isFile && editable && (
        <ContextMenu.Item className={cn(menuItem, "data-[highlighted]:text-(--sev-high)")} onSelect={() => requestDialog({ kind: "delete", path })}>
          <AppIcon icon={Trash2Icon} className="size-3.5 text-(--muted)" />
          Move to Trash…
        </ContextMenu.Item>
      )}
      <ContextMenu.Separator className="my-1 h-px bg-(--border-pixel)" />
      {isLocalRepo && (
        <ContextMenu.Item className={menuItem} onSelect={() => void revealInOS(repoUrl, path).catch((err) => console.error("Reveal failed:", err))}>
          <AppIcon icon={FolderOpenIcon} className="size-3.5 text-(--muted)" />
          {getRevealLabel()}
        </ContextMenu.Item>
      )}
      {showPathActions && (
        <ContextMenu.Item className={menuItem} onSelect={() => void navigator.clipboard.writeText(path)}>
          <AppIcon icon={CopyIcon} className="size-3.5 text-(--muted)" />
          Copy path
        </ContextMenu.Item>
      )}
      {showPathActions && isLocalRepo && (
        <ContextMenu.Item className={menuItem} onSelect={() => void navigator.clipboard.writeText(absPath)}>
          <AppIcon icon={CopyIcon} className="size-3.5 text-(--muted)" />
          Copy absolute path
        </ContextMenu.Item>
      )}
    </>
  )
}

/** "New file" for the Explorer header; hidden when the project is read-only. */
export function NewFileButton({ className }: { className?: string } = {}) {
  const { editable } = useFileCapabilities()
  const requestDialog = useEditorStore((s) => s.requestDialog)
  if (!editable) return null
  return (
    <Button
      variant="quiet"
      size="xs"
      iconOnly
      leadingIcon={PlusIcon}
      title="New file"
      aria-label="New file"
      onClick={() => requestDialog({ kind: "create", path: "" })}
      className={cn("size-6 p-0 text-(--muted) hover:bg-(--bg-raised) hover:text-(--cream)", className)}
    />
  )
}

export function NewFolderButton({ className }: { className?: string } = {}) {
  const { editable } = useFileCapabilities()
  const requestDialog = useEditorStore((s) => s.requestDialog)
  if (!editable) return null
  return (
    <Button
      variant="quiet"
      size="xs"
      iconOnly
      leadingIcon={FolderPlusIcon}
      title="New folder"
      aria-label="New folder"
      onClick={() => requestDialog({ kind: "createDir", path: "" })}
      className={cn("size-6 p-0 text-(--muted) hover:bg-(--bg-raised) hover:text-(--cream)", className)}
    />
  )
}

export function FileRowDropdownItems({
  path,
  isFile,
  isHidden,
  onToggleVisibility,
}: {
  path: string
  isFile: boolean
  isHidden: boolean
  onToggleVisibility: () => void
}) {
  const { editable } = useFileCapabilities()
  const requestDialog = useEditorStore((s) => s.requestDialog)
  const open = useEditorStore((s) => s.open)
  const togglePin = useEditorStore((s) => s.togglePin)
  const repoUrl = useEditorStore((s) => s.repoUrl)
  const clipboard = useEditorStore((s) => s.clipboard)
  const setClipboard = useEditorStore((s) => s.setClipboard)
  const duplicate = useEditorStore((s) => s.duplicate)
  const pasteInto = useEditorStore((s) => s.pasteInto)
  const isPinned = useEditorStore((s) => (s.pinnedByRepo[s.repoUrl] ?? EMPTY_STRINGS).includes(path))
  const showPathActions = shouldShowPathActions(path)
  const folder = isFile ? path.split("/").slice(0, -1).join("/") : path
  const isLocalRepo = Boolean(repoUrl && !repoUrl.startsWith("http://") && !repoUrl.startsWith("https://") && !repoUrl.startsWith("git@"))
  const absPath = isLocalRepo ? (path ? `${repoUrl.replace(/[\\/]+$/, "")}/${path}` : repoUrl) : ""

  return (
    <>
      {isFile && (
        <>
          <DropdownMenu.Item className={menuItem} onSelect={() => open(path)}>
            Open
          </DropdownMenu.Item>
          <DropdownMenu.Item className={menuItem} onSelect={() => togglePin(path)}>
            <AppIcon icon={PinIcon} className={isPinned ? "size-3.5 text-primary" : "size-3.5 text-(--muted)"} active={isPinned} />
            {isPinned ? "Unpin tab" : "Pin file & tab"}
          </DropdownMenu.Item>
          <DropdownMenu.Item className={menuItem} onSelect={() => requestDialog({ kind: "group", paths: [path] })}>
            <AppIcon icon={FolderPlusIcon} className="size-3.5 text-(--muted)" />
            Add to group…
          </DropdownMenu.Item>
          <DropdownMenu.Separator className="my-1 h-px bg-(--border-pixel)" />
        </>
      )}
      {editable && (
        <>
          <DropdownMenu.Item className={menuItem} onSelect={() => requestDialog({ kind: "create", path: folder })}>
            <AppIcon icon={PlusIcon} className="size-3.5 text-(--muted)" />
            New file{folder ? " here" : ""}…
          </DropdownMenu.Item>
          <DropdownMenu.Item className={menuItem} onSelect={() => requestDialog({ kind: "createDir", path: folder })}>
            <AppIcon icon={FolderPlusIcon} className="size-3.5 text-(--muted)" />
            New folder{folder ? " here" : ""}…
          </DropdownMenu.Item>
        </>
      )}
      {showPathActions && editable && (
        <>
          <DropdownMenu.Item className={menuItem} onSelect={() => requestDialog({ kind: "rename", path })}>
            <AppIcon icon={PencilIcon} className="size-3.5 text-(--muted)" />
            Rename…
          </DropdownMenu.Item>
          <DropdownMenu.Item className={menuItem} onSelect={() => void duplicate(path).catch((err) => console.error("Duplicate failed:", err))}>
            <AppIcon icon={CopyIcon} className="size-3.5 text-(--muted)" />
            Duplicate
          </DropdownMenu.Item>
          <DropdownMenu.Item className={menuItem} onSelect={() => setClipboard({ mode: "cut", paths: [path] })}>
            <AppIcon icon={PencilIcon} className="size-3.5 text-(--muted)" />
            Cut
          </DropdownMenu.Item>
        </>
      )}
      {showPathActions && (
        <DropdownMenu.Item className={menuItem} onSelect={() => setClipboard({ mode: "copy", paths: [path] })}>
          <AppIcon icon={CopyIcon} className="size-3.5 text-(--muted)" />
          Copy
        </DropdownMenu.Item>
      )}
      {editable && clipboard && clipboard.paths.length > 0 && (
        <DropdownMenu.Item className={menuItem} onSelect={() => void pasteInto(folder).catch((err) => console.error("Paste failed:", err))}>
          <AppIcon icon={CopyIcon} className="size-3.5 text-(--muted)" />
          Paste
        </DropdownMenu.Item>
      )}
      {showPathActions && <DropdownMenu.Separator className="my-1 h-px bg-(--border-pixel)" />}
      {showPathActions && (
        <DropdownMenu.Item className={menuItem} onSelect={onToggleVisibility}>
          {isHidden ? "Show in city" : "Hide from city"}
        </DropdownMenu.Item>
      )}
      {isLocalRepo && (
        <DropdownMenu.Item className={menuItem} onSelect={() => void revealInOS(repoUrl, path).catch((err) => console.error("Reveal failed:", err))}>
          <AppIcon icon={FolderOpenIcon} className="size-3.5 text-(--muted)" />
          {getRevealLabel()}
        </DropdownMenu.Item>
      )}
      {showPathActions && (
        <DropdownMenu.Item className={menuItem} onSelect={() => void navigator.clipboard.writeText(path)}>
          <AppIcon icon={CopyIcon} className="size-3.5 text-(--muted)" />
          Copy path
        </DropdownMenu.Item>
      )}
      {showPathActions && isLocalRepo && (
        <DropdownMenu.Item className={menuItem} onSelect={() => void navigator.clipboard.writeText(absPath)}>
          <AppIcon icon={CopyIcon} className="size-3.5 text-(--muted)" />
          Copy absolute path
        </DropdownMenu.Item>
      )}
      {isFile && editable && (
        <>
          <DropdownMenu.Separator className="my-1 h-px bg-(--border-pixel)" />
          <DropdownMenu.Item
            className={cn(menuItem, "data-[highlighted]:text-(--sev-high)")}
            onSelect={() => requestDialog({ kind: "delete", path })}
          >
            <AppIcon icon={Trash2Icon} className="size-3.5 text-(--muted)" />
            Move to Trash…
          </DropdownMenu.Item>
        </>
      )}
    </>
  )
}

/** Three-dots row menu for files and folders in the sidebar tree. */
export function FileRowActionsMenu({ path, name, isFile, isHidden, onToggleVisibility, extraItems }: {
  path: string; name: string; isFile: boolean; isHidden: boolean; onToggleVisibility: () => void; extraItems?: React.ReactNode
}) {
  const [open, setOpen] = useState(false)
  return (
    <DropdownMenu.Root open={open} onOpenChange={setOpen}>
      <DropdownMenu.Trigger asChild>
        <Button
          variant="quiet"
          size="xs"
          iconOnly
          leadingIcon={MoreIcon}
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          title={`Actions for ${name}`}
          aria-label={`Actions for ${name}`}
          className={cn(
            "ml-1 size-5 p-0 text-(--muted) transition-opacity hover:bg-(--bg-raised) hover:text-(--cream) focus:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100",
            open || isHidden ? "opacity-100" : "opacity-0"
          )}
        />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={4}
          onClick={(e) => e.stopPropagation()}
          className="z-50 min-w-[170px] rounded-[12px] border border-(--border-pixel) bg-(--bg) p-1 shadow-(--shadow-lg) outline-none"
        >
          {open && <FileRowDropdownItems path={path} isFile={isFile} isHidden={isHidden} onToggleVisibility={onToggleVisibility} />}
          {open && extraItems}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
