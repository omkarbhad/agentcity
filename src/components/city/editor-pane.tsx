"use client"

import { Fragment, useCallback, useEffect, useMemo, useState } from "react"
import dynamic from "next/dynamic"
import { ContextMenu, DropdownMenu } from "radix-ui"
import { FolderPlusIcon, MoreIcon, PlusIcon } from "@/components/ui/icons"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@codecity/ui/components/dialog"
import { Button } from "@/components/base/buttons/button"
import { MENU_DIVIDER, MENU_PANEL, MENU_ROW } from "@/components/base/dropdown/menu-styles"
import { Input } from "@/components/base/input/input"
import { Loader } from "@/components/ui/loader"
import { LogoMark } from "@/components/logo"
import { WindowDragArea } from "@/components/window-frame"
import { revealInOS } from "@/lib/tauri"
import { useFileCapabilities, useIsLocalProject } from "@/lib/use-file-capabilities"
import { cn } from "@codecity/ui/lib/utils"
import { ChromeTabs, type ChromeTabItem } from "./chrome-tabs"
import { cleanErrorMessage, findFunctionLine, getFileKind, getGitHubFileUrl, getLang, hasPreviewMode } from "./editor-utils"
import { FileFrame } from "./file-frame"
import { FileView } from "./file-view"
import { GitDiffView } from "./git-diff-view"
import { isEditableText } from "./load-file"
import { PathBar } from "./path-bar"
import { isPathHidden, useCityStore } from "./use-city-store"
import { CITY_TAB, isDirty, useEditorStore, type EditorTab, type GitDiff } from "./use-editor-store"
import { topPaths } from "@/lib/file-selection"
import { shortcutLabel } from "@/lib/file-shortcuts"
import { getRevealLabel, shouldShowPathActions } from "./file-tree-helpers"

export { editorSyntax } from "./editor-syntax"

const ViewerLoading = () => (
  <div className="flex h-full items-center justify-center bg-(--bg)">
    <Loader size="sm" text="Loading viewer…" />
  </div>
)

const CodeEditorView = dynamic(() => import("./code-editor-view").then((m) => ({ default: m.CodeEditorView })), { ssr: false, loading: ViewerLoading })

const baseName = (path: string) => path.split("/").pop() ?? path
const diffTabName = ({ file, source }: GitDiff) =>
  file ? baseName(file.path) : source.kind === "commit" ? source.sha.slice(0, 7) : "Changes"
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

// ── Tab strip ───────────────────────────────────────────────────────────────

/** The open files in the title bar. Without any, the title bar is there to move the window. */
export function EditorTabStrip() {
  const tabs = useEditorStore((s) => s.tabs)
  const active = useEditorStore((s) => s.active ?? (s.cityFolder === null ? null : CITY_TAB + s.cityFolder))
  const cityFolders = useEditorStore((s) => s.cityFolders)
  const repoUrl = useEditorStore((s) => s.repoUrl)
  const pinnedList = useEditorStore((s) => s.pinnedByRepo[s.repoUrl] ?? EMPTY_STRINGS)
  const activate = useEditorStore((s) => s.activate)
  const requestClose = useEditorStore((s) => s.requestClose)
  const closeOthers = useEditorStore((s) => s.closeOthers)
  const closeAll = useEditorStore((s) => s.closeAll)
  const togglePin = useEditorStore((s) => s.togglePin)
  const pinnedSet = useMemo(() => new Set(pinnedList), [pinnedList])

  const items = useMemo<ChromeTabItem[]>(
    () => [
      ...cityFolders.map((folder) => ({ id: CITY_TAB + folder, name: baseName(folder), title: `The city of ${folder}`, city: true })),
      ...tabs.map((tab) => ({
        id: tab.path,
        name: tab.diff ? diffTabName(tab.diff) : baseName(tab.path),
        title: tab.diff ? tab.diff.file?.path ?? tab.diff.subject : tab.path,
        diff: Boolean(tab.diff),
        pinned: Boolean(repoUrl) && pinnedSet.has(tab.path),
        dirty: isDirty(tab),
        loading: tab.loading,
      })),
    ],
    [tabs, cityFolders, repoUrl, pinnedSet],
  )

  if (items.length === 0) return <WindowDragArea />

  return (
    <ChromeTabs
      home={{ label: "City", icon: LogoMark, onActivate: () => activate(null) }}
      items={items}
      activeId={active}
      onActivate={activate}
      onClose={requestClose}
      onCloseOthers={closeOthers}
      onCloseAll={closeAll}
      onTogglePin={repoUrl ? togglePin : undefined}
    />
  )
}

// ── Editor for the front tab ────────────────────────────────────────────────

export function EditorPane({ projectName }: { projectName?: string } = {}) {
  const tabs = useEditorStore((s) => s.tabs)
  const active = useEditorStore((s) => s.active)
  const tab = tabs.find((t) => t.path === active)
  if (!tab) return null
  if (tab.diff) return <GitDiffView diff={tab.diff} />
  return <FileEditor key={tab.path} tab={tab} projectName={projectName} />
}

function FileEditor({ tab, projectName }: { tab: EditorTab; projectName?: string }) {
  const repoUrl = useCityStore((s) => s.repoUrl)
  const edit = useEditorStore((s) => s.edit)
  const save = useEditorStore((s) => s.save)
  const requestDialog = useEditorStore((s) => s.requestDialog)
  const clearReveal = useEditorStore((s) => s.clearReveal)
  const { editable, reason } = useFileCapabilities(useCityStore((s) => s.repoUrl))
  const lang = getLang(tab.path)
  const kind = getFileKind(tab.path)
  const isText = isEditableText(kind, tab.stat)
  const hasPreview = isText && hasPreviewMode(kind)
  const [preview, setPreview] = useState(hasPreview)
  const openTab = useEditorStore((s) => s.open)
  const saveTab = useCallback(() => save(tab.path), [save, tab.path])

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
  const folders = tab.path.split("/").slice(0, -1)
  const name = baseName(tab.path)

  return (
    <div className="absolute inset-0 z-30 flex flex-col bg-(--bg)">
      <FileFrame
        name={name}
        path={tab.path}
        kind={kind}
        loading={tab.loading}
        error={tab.error}
        text={isText ? tab.content : undefined}
        dirty={isDirty(tab)}
        onSave={editable ? saveTab : undefined}
        readOnly={editable ? undefined : reason ?? "Read-only"}
        preview={hasPreview ? preview : undefined}
        onPreviewChange={setPreview}
        trail={
          <PathBar
            rootLabel={projectName}
            folders={folders}
            fileName={name}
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
        }
        menu={(githubUrl || editable) && (
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <Button
                variant="quiet"
                size="xs"
                iconOnly
                leadingIcon={MoreIcon}
                aria-label="File actions"
                title="File actions"
                className="size-7 data-[state=open]:bg-(--selected) data-[state=open]:text-text-primary"
              />
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content align="end" sideOffset={6} className={MENU_PANEL}>
                {githubUrl && (
                  <DropdownMenu.Item asChild className={MENU_ROW}>
                    <a href={githubUrl} target="_blank" rel="noopener noreferrer">Open on GitHub</a>
                  </DropdownMenu.Item>
                )}
                {githubUrl && editable && <DropdownMenu.Separator className={MENU_DIVIDER} />}
                {editable && (
                  <>
                    <DropdownMenu.Item className={MENU_ROW} onSelect={() => requestDialog({ kind: "rename", path: tab.path })}>
                      Rename…
                    </DropdownMenu.Item>
                    <DropdownMenu.Item className={MENU_ROW_DANGER} onSelect={() => requestDialog({ kind: "delete", paths: [tab.path] })}>
                      Move to Trash…
                    </DropdownMenu.Item>
                  </>
                )}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        )}
      >
        <FileView
          name={name}
          file={{ repoUrl, filePath: tab.path }}
          displayPath={tab.path}
          stat={tab.stat}
          text={tab.content}
          preview={preview}
          onChange={editable ? (value) => edit(tab.path, value) : undefined}
          onOpenRelativeFile={(path) => useEditorStore.getState().open(path)}
        >
          <CodeEditorView
            path={tab.path}
            value={tab.content}
            editable={editable}
            revealLine={preview ? null : revealLine}
            onRevealHandled={handleRevealHandled}
            onChange={(value) => edit(tab.path, value)}
          />
        </FileView>
      </FileFrame>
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
      // Some of several may have changed before it failed.
      if (changesTree) filesChanged?.()
    }
  }
  const cleanPath = value.trim().replace(/^\/+/, "")

  if (dialog.kind === "group") {
    return (
      <Dialog open onOpenChange={(open) => !open && dismiss()}>
        <DialogContent className="sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle>Add to a group</DialogTitle>
            <DialogDescription>
              {dialog.paths.length === 1 ? baseName(dialog.paths[0]) : `${dialog.paths.length} files`}
            </DialogDescription>
          </DialogHeader>
          {groups.length > 0 && (
            <div className="scroll-thin -mx-2 max-h-44 overflow-y-auto">
              {groups.map((g) => (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => {
                    addPathsToGroup(g.id, dialog.paths)
                    dismiss()
                  }}
                  className="flex h-9 w-full items-center gap-2 rounded-[10px] px-2 text-[13px] text-(--cream) transition-colors hover:bg-(--hover)"
                >
                  <span className="min-w-0 flex-1 truncate text-left">{g.name}</span>
                  <span className="shrink-0 text-[12px] tabular-nums text-(--dim)">
                    {g.paths.length} {g.paths.length === 1 ? "file" : "files"}
                  </span>
                </button>
              ))}
            </div>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (!value.trim()) return
              createGroup(value.trim(), dialog.paths)
              dismiss()
            }}
            className="space-y-4"
          >
            <Input autoFocus size="small" label="New group" value={value} onChange={setValue} placeholder="Sign-in" />
            <DialogFooter>
              <Button type="button" variant="secondary" size="small" onClick={dismiss}>Cancel</Button>
              <Button type="submit" size="small" disabled={!value.trim()}>Create group</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    )
  }

  const asksPath = dialog.kind === "create" || dialog.kind === "createDir" || dialog.kind === "rename"
  const one = dialog.kind === "delete" && dialog.paths.length === 1
  const copy =
    dialog.kind === "delete"
      ? {
          title: `Move ${one ? baseName(dialog.paths[0]) : `${dialog.paths.length} items`} to the Trash?`,
          description: `You can restore ${one ? "it" : "them"} from the Trash.`,
        }
      : {
          create: { title: "New file", description: "Path inside the project, e.g. src/utils/format.ts. Missing folders are created." },
          createDir: { title: "New folder", description: "Folder path inside the project, e.g. src/utils/helpers." },
          rename: { title: "Rename or move", description: "New path inside the project." },
          unsaved: { title: `Save changes to ${baseName(dialog.path)}?`, description: "Your changes will be lost if you don't save them." },
        }[dialog.kind]

  return (
    <Dialog open onOpenChange={(open) => !open && dismiss()}>
      <DialogContent className="sm:max-w-[420px]">
        <DialogHeader>
          <DialogTitle>{copy.title}</DialogTitle>
          <DialogDescription>{copy.description}</DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (dialog.kind === "create" && cleanPath && !cleanPath.endsWith("/")) void run(() => create(cleanPath), true)
            if (dialog.kind === "createDir" && cleanPath) void run(() => createDir(cleanPath.replace(/\/+$/, "")), false)
            if (dialog.kind === "rename" && cleanPath && cleanPath !== dialog.path) void run(() => rename(dialog.path, cleanPath), true)
            if (dialog.kind === "delete") void run(() => remove(dialog.paths), true)
            if (dialog.kind === "unsaved") void run(async () => { await save(dialog.path); close(dialog.path) }, false)
          }}
          className="space-y-4"
        >
          {asksPath && (
            <Input
              autoFocus
              size="small"
              value={value}
              onChange={setValue}
              isInvalid={Boolean(error)}
              hint={error ?? undefined}
              aria-label={dialog.kind === "createDir" ? "Folder path" : "File path"}
              placeholder={dialog.kind === "createDir" ? "src/new-folder" : "src/new-file.ts"}
            />
          )}
          {dialog.kind === "delete" && !one && (
            <ul className="scroll-thin max-h-40 overflow-y-auto text-[13px] leading-6 text-(--cream-dark)">
              {dialog.paths.map((p) => <li key={p} className="truncate" title={p}>{p}</li>)}
            </ul>
          )}
          {error && !asksPath && <p role="alert" className="text-[13px] text-(--sev-high)">{error}</p>}
          <DialogFooter>
            {dialog.kind === "unsaved" ? (
              <>
                <Button type="button" variant="quiet" size="small" disabled={busy} onClick={() => { close(dialog.path); dismiss() }}>Don&apos;t save</Button>
                <Button type="button" variant="secondary" size="small" onClick={dismiss}>Cancel</Button>
                <Button type="submit" size="small" disabled={busy}>Save</Button>
              </>
            ) : (
              <>
                <Button type="button" variant="secondary" size="small" onClick={dismiss}>Cancel</Button>
                <Button type="submit" variant={dialog.kind === "delete" ? "danger" : "primary"} size="small" disabled={busy || (asksPath && !cleanPath)}>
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

// ── What can be done with a file or folder of the tree ──────────────────────

const MENU_ROW_DANGER = cn(MENU_ROW, "data-[highlighted]:text-(--sev-high)")

interface FileAction {
  label: string
  shortcut?: string
  run: () => void
  danger?: boolean
}

export interface TreeItem {
  path: string
  isFile: boolean
}

/**
 * The rows of a file's or folder's menu, the same for the right-click menu and the row's own button.
 * With several items selected it works on all of them.
 * Mounted only while a menu is open, so tree rows don't each hold store and query subscriptions.
 */
export function FileMenuItems({ menu: Menu, items, visibility }: {
  menu: typeof ContextMenu | typeof DropdownMenu
  items: TreeItem[]
  /** Whether the item is hidden from the city, for a menu that can change that. */
  visibility?: { hidden: boolean; onToggle: () => void }
}) {
  const { editable } = useFileCapabilities(useCityStore((s) => s.repoUrl))
  const requestDialog = useEditorStore((s) => s.requestDialog)
  const open = useEditorStore((s) => s.open)
  const openCity = useEditorStore((s) => s.openCity)
  const togglePin = useEditorStore((s) => s.togglePin)
  const pinPaths = useEditorStore((s) => s.pinPaths)
  const repoUrl = useEditorStore((s) => s.repoUrl)
  const clipboard = useEditorStore((s) => s.clipboard)
  const setClipboard = useEditorStore((s) => s.setClipboard)
  const setFileError = useEditorStore((s) => s.setFileError)
  const duplicate = useEditorStore((s) => s.duplicate)
  const pasteInto = useEditorStore((s) => s.pasteInto)
  const pinned = useEditorStore((s) => s.pinnedByRepo[s.repoUrl] ?? EMPTY_STRINGS)
  const isLocalRepo = useIsLocalProject(repoUrl)

  const [{ path, isFile }] = items
  const paths = items.map((item) => item.path)
  const files = items.filter((item) => item.isFile).map((item) => item.path)
  const single = items.length === 1
  const count = single ? "" : ` ${items.length} items`
  const inProject = shouldShowPathActions(path)
  const hiddenInCity = useCityStore((s) => isPathHidden(path, s.hiddenPaths))
  const folder = isFile ? path.split("/").slice(0, -1).join("/") : path
  const root = repoUrl.replace(/[\\/]+$/, "")
  const copyText = (lines: string[]) => void navigator.clipboard.writeText(lines.join("\n"))
  const attempt = (task: Promise<unknown>) => void task.catch((err) => setFileError(errorText(err)))

  const when = (shown: boolean, ...actions: FileAction[]) => (shown ? actions : [])
  const groups = [
    when(!isFile && single && inProject && !hiddenInCity, { label: "Show as its own city", run: () => openCity(path) }),
    when(
      files.length > 0,
      { label: files.length > 1 ? `Open ${Math.min(files.length, 12)} files` : "Open", run: () => files.slice(0, 12).forEach((p) => open(p)) },
      single
        ? { label: pinned.includes(path) ? "Unpin tab" : "Pin file and tab", run: () => togglePin(path) }
        : { label: "Pin files and tabs", run: () => pinPaths(files) },
      { label: "Add to a group…", run: () => requestDialog({ kind: "group", paths: files }) },
    ),
    when(
      editable && single,
      { label: "New file…", run: () => requestDialog({ kind: "create", path: folder }) },
      { label: "New folder…", run: () => requestDialog({ kind: "createDir", path: folder }) },
    ),
    [
      ...when(inProject && editable && single, { label: "Rename…", shortcut: "F2", run: () => requestDialog({ kind: "rename", path }) }),
      ...when(
        inProject && editable,
        {
          label: `Duplicate${count}`,
          shortcut: shortcutLabel("duplicate"),
          run: () => attempt((async () => { for (const p of topPaths(paths)) await duplicate(p) })()),
        },
        { label: "Cut", shortcut: shortcutLabel("cut"), run: () => setClipboard({ mode: "cut", paths }) },
      ),
      ...when(inProject, { label: "Copy", shortcut: shortcutLabel("copy"), run: () => setClipboard({ mode: "copy", paths }) }),
      ...when(editable && single && Boolean(clipboard?.paths.length), {
        label: "Paste",
        shortcut: shortcutLabel("paste"),
        run: () => attempt(pasteInto(folder)),
      }),
    ],
    [
      ...when(inProject, { label: single ? "Copy path" : "Copy paths", run: () => copyText(paths) }),
      ...when(inProject && isLocalRepo, { label: single ? "Copy absolute path" : "Copy absolute paths", run: () => copyText(paths.map((p) => `${root}/${p}`)) }),
      ...when(isLocalRepo && single, { label: getRevealLabel(), run: () => attempt(revealInOS(repoUrl, path)) }),
      ...(inProject && visibility
        ? [{ label: visibility.hidden ? "Show in the city" : "Hide from the city", run: visibility.onToggle }]
        : []),
    ],
    when(inProject && editable, {
      label: `Move${count} to Trash…`,
      shortcut: shortcutLabel("trash"),
      run: () => requestDialog({ kind: "delete", paths: topPaths(paths) }),
      danger: true,
    }),
  ].filter((group) => group.length > 0)

  return groups.map((group, i) => (
    <Fragment key={group[0].label}>
      {i > 0 && <Menu.Separator className={MENU_DIVIDER} />}
      {group.map((action) => (
        <Menu.Item key={action.label} className={action.danger ? MENU_ROW_DANGER : MENU_ROW} onSelect={action.run}>
          <span className="flex-1">{action.label}</span>
          {action.shortcut && <kbd className="pl-4 font-sans text-[11px] text-(--dim)">{action.shortcut}</kbd>}
        </Menu.Item>
      ))}
    </Fragment>
  ))
}

/** The right-click menu of a row in the file tree. `getItems` says what it is about once it opens. */
export function FileContextMenu({ getItems, children }: { getItems: () => TreeItem[]; children: React.ReactNode }) {
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>{children}</ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content className={cn(MENU_PANEL, "max-h-(--radix-context-menu-content-available-height)")}>
          <FileMenuItems menu={ContextMenu} items={getItems()} />
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  )
}

/** "New file" for the Explorer header; hidden when the project is read-only. */
export function NewFileButton({ className }: { className?: string } = {}) {
  const { editable } = useFileCapabilities(useCityStore((s) => s.repoUrl))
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
      className={className}
    />
  )
}

export function NewFolderButton({ className }: { className?: string } = {}) {
  const { editable } = useFileCapabilities(useCityStore((s) => s.repoUrl))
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
      className={className}
    />
  )
}

/** Three-dots row menu for files and folders in the sidebar tree. */
export function FileRowActionsMenu({ items, name, isHidden, onToggleVisibility, extraItems, alwaysShown = false }: {
  items: TreeItem[]; name: string; isHidden: boolean; onToggleVisibility: () => void; extraItems?: React.ReactNode
  /** For a menu that does not sit in a row. */
  alwaysShown?: boolean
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
            "ml-1 size-5 focus:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100",
            open || isHidden || alwaysShown ? "opacity-100" : "opacity-0"
          )}
        />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={4}
          onClick={(e) => e.stopPropagation()}
          className={cn(MENU_PANEL, "max-h-(--radix-dropdown-menu-content-available-height)")}
        >
          {open && (
            <FileMenuItems menu={DropdownMenu} items={items} visibility={{ hidden: isHidden, onToggle: onToggleVisibility }} />
          )}
          {open && extraItems}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
