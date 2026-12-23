"use client"

import { create } from "zustand"
import {
  copyPaths,
  createDir,
  createFile,
  deleteFile,
  duplicatePath,
  getSourceFile,
  renameFile,
  writeFile,
  type GitChange,
  type GitPatchSource,
} from "@/lib/tauri"
import { statProjectFile, type FileStat } from "@/lib/opened-files"
import { topPaths } from "@/lib/file-selection"
import { holdsUnsavedFiles } from "@/lib/unsaved-files"
import { getFileKind } from "./editor-utils"
import { isEditableText, loadFile } from "./load-file"

/** What the Git diff tab compares. */
export interface GitDiff {
  /** The repository's folder in the project. */
  dir: string
  source: GitPatchSource
  /** The one file to show; null shows every file of the commit. */
  file: GitChange | null
  /** First line of the commit's message; empty for uncommitted changes. */
  subject: string
}

/** Stands in for a file path in the one tab that shows a Git diff. */
export const DIFF_TAB = "git:diff"

export interface EditorTab {
  path: string
  /** Set on the Git diff tab, which has no file of its own. */
  diff?: GitDiff
  /** What the editor shows (may have unsaved edits). */
  content: string
  /** Last loaded or saved content; `content !== saved` means unsaved changes. */
  saved: string
  /** Metadata for media/binary files (avoids UTF-8 text reads). */
  stat?: FileStat | null
  loading: boolean
  error: string | null
  /** Function to scroll to once loaded (from "view source" on a function). */
  revealFunction: string | null
}

export interface FileGroup {
  id: string
  name: string
  color: string
  paths: string[]
}

const PINNED_STORAGE_KEY = "codecity:pinned-files"
/** Starts the id of a tab that shows one folder as its own city; the folder follows. */
export const CITY_TAB = "city:"
const cityOf = (id: string) => (id.startsWith(CITY_TAB) ? id.slice(CITY_TAB.length) : null)

const GROUPS_STORAGE_KEY = "codecity:file-groups"
const GROUP_COLORS = ["var(--sev-high)", "var(--sev-low)", "var(--sev-ok)", "var(--sev-med)", "var(--syn-keyword)", "var(--syn-property)", "var(--syn-tag)"]

function loadStorage<T>(key: string, fallback: T): T {
  if (typeof window === "undefined") return fallback
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

function saveStorage(key: string, value: unknown) {
  if (typeof window === "undefined") return
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // ignore storage quota errors
  }
}

export interface FileClipboard {
  mode: "cut" | "copy"
  paths: string[]
}

export type FileDialog =
  | { kind: "create"; path: string }
  | { kind: "createDir"; path: string }
  | { kind: "rename"; path: string }
  | { kind: "delete"; paths: string[] }
  | { kind: "unsaved"; path: string }
  | { kind: "group"; paths: string[] }

interface EditorState {
  repoUrl: string
  /** The open create/rename/delete/unsaved/group dialog, if any. */
  dialog: FileDialog | null
  /** Called after files are created, renamed or deleted (refreshes the city). */
  filesChanged: (() => void) | null
  tabs: EditorTab[]
  /** Path of the file in front, or null while a city is. */
  active: string | null
  /** Folders that have a tab with a city of their own: views of this project, not copies. */
  cityFolders: string[]
  /** The folder whose city is shown, or null for the whole project. */
  cityFolder: string | null
  /** Unsaved tabs of other projects, kept until that project is opened again. */
  stashed: Record<string, EditorTab[]>
  /** Clipboard for Cut / Copy / Paste inside the file tree. */
  clipboard: FileClipboard | null
  /** Pinned file paths per repo (persisted in localStorage). */
  pinnedByRepo: Record<string, string[]>
  /** User-created file groups per repo (persisted in localStorage). */
  groupsByRepo: Record<string, FileGroup[]>
  /** Why the last change to files did not work. */
  fileError: string | null
  setFileError: (error: string | null) => void
  setClipboard: (clipboard: FileClipboard | null) => void
  setRepoUrl: (repoUrl: string) => void
  open: (path: string, revealFunction?: string | null) => void
  /** Show a Git diff, in the tab of the one shown before. */
  openDiff: (diff: GitDiff) => void
  /** Switch the active file tab in-place (for keyboard tree navigation) without flooding tabs. */
  switchTo: (path: string) => void
  /** Brings a tab to the front; null is the city of the whole project. */
  activate: (path: string | null) => void
  /** Shows a folder as its own city, in its own tab. */
  openCity: (folder: string) => void
  close: (path: string) => void
  /** Close every tab except `path`, pinned tabs, and unsaved tabs. */
  closeOthers: (path: string) => void
  /** Close all unpinned clean tabs (or all clean pinned tabs if none unpinned remain). */
  closeAll: () => void
  /** Close, but ask first when the tab has unsaved changes. */
  requestClose: (path: string) => void
  requestDialog: (dialog: FileDialog | null) => void
  setFilesChanged: (fn: (() => void) | null) => void
  clearReveal: (path: string) => void
  edit: (path: string, content: string) => void
  save: (path: string) => Promise<void>
  create: (path: string, content?: string) => Promise<void>
  createDir: (path: string) => Promise<void>
  duplicate: (path: string) => Promise<string>
  pasteInto: (destDir: string) => Promise<void>
  /** Drag and drop: moves files and folders into a folder ("" is the project), or copies them. */
  transfer: (paths: string[], destDir: string, copy: boolean) => Promise<void>
  reloadCleanOpenTabs: () => Promise<void>
  /** Moves files and folders to the Trash and closes their tabs. */
  remove: (paths: string[]) => Promise<void>
  rename: (from: string, to: string) => Promise<void>
  togglePin: (path: string) => void
  pinPaths: (paths: string[]) => void
  createGroup: (name: string, paths: string[]) => void
  addPathsToGroup: (groupId: string, paths: string[]) => void
  removePathFromGroup: (groupId: string, path: string) => void
  deleteGroup: (groupId: string) => void
  reset: () => void
}

export const isDirty = (tab: EditorTab) => !tab.loading && !tab.error && tab.content !== tab.saved

/** Open files as tabs beside the City tab, with save/create/rename/delete. */
export const useEditorStore = create<EditorState>()((set, get) => {
  const patch = (path: string, changes: Partial<EditorTab>) =>
    set((s) => ({ tabs: s.tabs.map((t) => (t.path === path ? { ...t, ...changes } : t)) }))

  const load = (path: string) => {
    const { repoUrl } = get()
    if (!repoUrl) {
      patch(path, { loading: false, error: "No source available for this project." })
      return
    }
    // A reply for a project that is no longer open must not fill a same-named tab of the new one.
    const current = () => get().repoUrl === repoUrl
    const kind = getFileKind(path)

    loadFile(kind, () => statProjectFile(repoUrl, path), () => getSourceFile(repoUrl, path))
      .then(({ stat, text }) => current() && patch(path, { content: text, saved: text, stat, loading: false, error: null }))
      .catch((e: Error) => current() && patch(path, { loading: false, error: e.message }))
  }

  const sortTabs = (tabs: EditorTab[], pinned: string[]) => {
    const pinSet = new Set(pinned)
    return [...tabs.filter((t) => pinSet.has(t.path)), ...tabs.filter((t) => !pinSet.has(t.path))]
  }

  // Browser-style: pinned tabs first, otherwise tabs keep the order they were opened in.
  const orderTabs = (tabs: EditorTab[], pinned: string[], _activePath: string | null) => sortTabs(tabs, pinned)

  return {
    repoUrl: "",
    dialog: null,
    filesChanged: null,
    tabs: [],
    active: null,
    cityFolders: [],
    cityFolder: null,
    stashed: {},
    clipboard: null,
    pinnedByRepo: loadStorage<Record<string, string[]>>(PINNED_STORAGE_KEY, {}),
    groupsByRepo: loadStorage<Record<string, FileGroup[]>>(GROUPS_STORAGE_KEY, {}),
    fileError: null,
    setFileError: (fileError) => set({ fileError }),
    setClipboard: (clipboard) => set({ clipboard: clipboard && { ...clipboard, paths: topPaths(clipboard.paths) } }),
    // Switching projects can't be stopped here, and window.confirm does nothing in
    // the macOS webview, so unsaved tabs are put aside and come back with their project.
    setRepoUrl: (repoUrl) => {
      const s = get()
      if (repoUrl === s.repoUrl) return
      const stashed = { ...s.stashed }
      const dirty = s.tabs.filter(isDirty)
      if (s.repoUrl && dirty.length > 0) stashed[s.repoUrl] = dirty
      const restored = stashed[repoUrl] ?? []
      delete stashed[repoUrl]
      const pinned = s.pinnedByRepo[repoUrl] ?? []
      const existingPaths = new Set(restored.map((t) => t.path))
      const pinTabs: EditorTab[] = pinned
        .filter((p) => !existingPaths.has(p))
        .map((path) => ({ path, content: "", saved: "", loading: true, error: null, revealFunction: null }))
      const merged = sortTabs([...pinTabs, ...restored], pinned)
      set({ repoUrl, tabs: merged, active: null, cityFolders: [], cityFolder: null, stashed, clipboard: null })
      for (const pt of pinTabs) load(pt.path)
    },
    open: (path, revealFunction = null) => {
      const s = get()
      const pinned = s.pinnedByRepo[s.repoUrl] ?? []
      const existing = s.tabs.find((t) => t.path === path)
      if (existing) {
        set({
          active: path,
          tabs: orderTabs(s.tabs, pinned, path),
        })
        if (revealFunction) patch(path, { revealFunction })
        return
      }
      set((curr) => ({
        active: path,
        tabs: orderTabs(
          [...curr.tabs, { path, content: "", saved: "", loading: true, error: null, revealFunction }],
          pinned,
          path
        ),
      }))
      load(path)
    },
    openDiff: (diff) =>
      set((s) => {
        const tab: EditorTab = { path: DIFF_TAB, diff, content: "", saved: "", loading: false, error: null, revealFunction: null }
        const isOpen = s.tabs.some((t) => t.diff)
        return { active: DIFF_TAB, tabs: isOpen ? s.tabs.map((t) => (t.diff ? tab : t)) : [...s.tabs, tab] }
      }),
    switchTo: (path) => {
      const s = get()
      const pinned = s.pinnedByRepo[s.repoUrl] ?? []
      const existing = s.tabs.find((t) => t.path === path)
      if (existing) {
        set({
          active: path,
          tabs: orderTabs(s.tabs, pinned, path),
        })
        return
      }
      const activeIdx = s.active ? s.tabs.findIndex((t) => t.path === s.active) : -1
      const activeTab = activeIdx >= 0 ? s.tabs[activeIdx] : null
      const canReplace = Boolean(activeTab && !pinned.includes(activeTab.path) && !isDirty(activeTab))
      const nextTab: EditorTab = { path, content: "", saved: "", loading: true, error: null, revealFunction: null }
      if (canReplace) {
        set((curr) => {
          const idx = curr.active ? curr.tabs.findIndex((t) => t.path === curr.active) : -1
          const nextTabs =
            idx >= 0
              ? curr.tabs.map((t, i) => (i === idx ? nextTab : t))
              : [...curr.tabs, nextTab]
          return {
            active: path,
            tabs: orderTabs(nextTabs, pinned, path),
          }
        })
      } else {
        set((curr) => ({
          active: path,
          tabs: orderTabs([...curr.tabs, nextTab], pinned, path),
        }))
      }
      load(path)
    },
    activate: (path) =>
      set((s) => {
        if (!path) return { active: null, cityFolder: null }
        const folder = cityOf(path)
        if (folder !== null) return { active: null, cityFolder: folder }
        const pinned = s.pinnedByRepo[s.repoUrl] ?? []
        return {
          active: path,
          tabs: orderTabs(s.tabs, pinned, path),
        }
      }),
    openCity: (folder) =>
      set((s) => ({
        active: null,
        cityFolder: folder,
        cityFolders: s.cityFolders.includes(folder) ? s.cityFolders : [...s.cityFolders, folder],
      })),
    close: (path) =>
      set((s) => {
        const folder = cityOf(path)
        if (folder !== null) {
          return {
            cityFolders: s.cityFolders.filter((f) => f !== folder),
            cityFolder: s.cityFolder === folder ? null : s.cityFolder,
          }
        }
        const index = s.tabs.findIndex((t) => t.path === path)
        const tabs = s.tabs.filter((t) => t.path !== path)
        // Closing the front tab shows its neighbour, else the City.
        const active = s.active !== path ? s.active : (tabs[index] ?? tabs[index - 1])?.path ?? null
        return { tabs, active }
      }),
    closeOthers: (path) =>
      set((s) => {
        const pinSet = new Set(s.pinnedByRepo[s.repoUrl] ?? [])
        const tabs = s.tabs.filter((t) => t.path === path || pinSet.has(t.path) || isDirty(t))
        const folder = cityOf(path)
        return { tabs, active: folder === null ? path : null, cityFolders: folder === null ? [] : [folder], cityFolder: folder }
      }),
    closeAll: () =>
      set((s) => {
        const pinSet = new Set(s.pinnedByRepo[s.repoUrl] ?? [])
        const hasCleanUnpinned = s.cityFolders.length > 0 || s.tabs.some((t) => !pinSet.has(t.path) && !isDirty(t))
        const tabs = hasCleanUnpinned
          ? s.tabs.filter((t) => pinSet.has(t.path) || isDirty(t))
          : s.tabs.filter((t) => isDirty(t))
        const activeStillOpen = s.active && tabs.some((t) => t.path === s.active)
        const active = activeStillOpen ? s.active : tabs[0]?.path ?? null
        return { tabs, active, cityFolders: [], cityFolder: null }
      }),
    requestClose: (path) => {
      const tab = get().tabs.find((t) => t.path === path)
      if (tab && isDirty(tab)) set({ dialog: { kind: "unsaved", path } })
      else get().close(path)
    },
    requestDialog: (dialog) => set({ dialog }),
    setFilesChanged: (filesChanged) => set({ filesChanged }),
    clearReveal: (path) => patch(path, { revealFunction: null }),
    edit: (path, content) => patch(path, { content }),
    save: async (path) => {
      const tab = get().tabs.find((t) => t.path === path)
      if (!tab || !isDirty(tab)) return
      const content = tab.content
      await writeFile(get().repoUrl, path, content)
      patch(path, { saved: content })
    },
    create: async (path, content = "") => {
      await createFile(get().repoUrl, path, content)
      set((s) => {
        const pinned = s.pinnedByRepo[s.repoUrl] ?? []
        return {
          active: path,
          tabs: orderTabs(
            [...s.tabs.filter((t) => t.path !== path), { path, content, saved: content, loading: false, error: null, revealFunction: null }],
            pinned,
            path
          ),
        }
      })
    },
    remove: async (paths) => {
      for (const path of topPaths(paths)) {
        await deleteFile(get().repoUrl, path)
        for (const tab of get().tabs) {
          if (tab.path === path || tab.path.startsWith(`${path}/`)) get().close(tab.path)
        }
        for (const folder of get().cityFolders) {
          if (folder === path || folder.startsWith(`${path}/`)) get().close(CITY_TAB + folder)
        }
      }
    },
    transfer: async (paths, destDir, copy) => {
      const { repoUrl, rename } = get()
      if (!repoUrl) return
      try {
        if (copy) await copyPaths(repoUrl, topPaths(paths), destDir)
        else {
          for (const from of topPaths(paths)) {
            const name = from.slice(from.lastIndexOf("/") + 1)
            const to = destDir ? `${destDir}/${name}` : name
            if (to !== from) await rename(from, to)
          }
        }
      } finally {
        if (get().repoUrl === repoUrl) get().filesChanged?.()
      }
    },
    rename: async (from, to) => {
      if (from === to) return
      const repoUrl = get().repoUrl
      await renameFile(repoUrl, from, to)
      if (get().repoUrl !== repoUrl) return
      const remap = (p: string) =>
        p === from ? to : p.startsWith(`${from}/`) ? `${to}${p.slice(from.length)}` : p
      // Remap exact paths and any open files inside a renamed folder.
      set((s) => {
        const seen = new Set<string>()
        const tabs: EditorTab[] = []
        for (const t of s.tabs) {
          const nextPath = remap(t.path)
          if (seen.has(nextPath)) continue
          seen.add(nextPath)
          tabs.push(nextPath === t.path ? t : { ...t, path: nextPath })
        }
        const pinned = s.pinnedByRepo[repoUrl]
        const nextPinnedByRepo = pinned
          ? { ...s.pinnedByRepo, [repoUrl]: [...new Set(pinned.map(remap))] }
          : s.pinnedByRepo
        if (pinned) saveStorage(PINNED_STORAGE_KEY, nextPinnedByRepo)
        const groups = s.groupsByRepo[repoUrl]
        const nextGroupsByRepo = groups
          ? {
              ...s.groupsByRepo,
              [repoUrl]: groups.map((g) => ({ ...g, paths: [...new Set(g.paths.map(remap))] })),
            }
          : s.groupsByRepo
        if (groups) saveStorage(GROUPS_STORAGE_KEY, nextGroupsByRepo)
        return {
          active: s.active ? remap(s.active) : null,
          cityFolders: s.cityFolders.map(remap),
          cityFolder: s.cityFolder === null ? null : remap(s.cityFolder),
          tabs,
          pinnedByRepo: nextPinnedByRepo,
          groupsByRepo: nextGroupsByRepo,
        }
      })
    },
    togglePin: (path) => {
      const s = get()
      if (!s.repoUrl) return
      const current = s.pinnedByRepo[s.repoUrl] ?? []
      const already = current.includes(path)
      const nextList = already ? current.filter((p) => p !== path) : [...current, path]
      const nextMap = { ...s.pinnedByRepo, [s.repoUrl]: nextList }
      saveStorage(PINNED_STORAGE_KEY, nextMap)
      const hasTab = s.tabs.some((t) => t.path === path)
      if (!already && !hasTab) {
        const newTab: EditorTab = { path, content: "", saved: "", loading: true, error: null, revealFunction: null }
        set({
          pinnedByRepo: nextMap,
          tabs: sortTabs([...s.tabs, newTab], nextList),
        })
        load(path)
      } else {
        set({
          pinnedByRepo: nextMap,
          tabs: sortTabs(s.tabs, nextList),
        })
      }
    },
    pinPaths: (paths) => {
      const s = get()
      if (!s.repoUrl || paths.length === 0) return
      const current = s.pinnedByRepo[s.repoUrl] ?? []
      const nextList = [...current]
      const added: string[] = []
      for (const p of paths) {
        if (!nextList.includes(p)) {
          nextList.push(p)
          added.push(p)
        }
      }
      if (added.length === 0) return
      const nextMap = { ...s.pinnedByRepo, [s.repoUrl]: nextList }
      saveStorage(PINNED_STORAGE_KEY, nextMap)
      const existingSet = new Set(s.tabs.map((t) => t.path))
      const newTabs: EditorTab[] = added
        .filter((p) => !existingSet.has(p))
        .map((path) => ({ path, content: "", saved: "", loading: true, error: null, revealFunction: null }))
      set({
        pinnedByRepo: nextMap,
        tabs: sortTabs([...s.tabs, ...newTabs], nextList),
      })
      for (const t of newTabs) load(t.path)
    },
    createGroup: (name, paths) => {
      const s = get()
      const clean = name.trim()
      if (!s.repoUrl || !clean) return
      const list = s.groupsByRepo[s.repoUrl] ?? []
      const group: FileGroup = {
        id: `grp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: clean,
        color: GROUP_COLORS[list.length % GROUP_COLORS.length],
        paths: Array.from(new Set(paths)),
      }
      const nextMap = { ...s.groupsByRepo, [s.repoUrl]: [...list, group] }
      saveStorage(GROUPS_STORAGE_KEY, nextMap)
      set({ groupsByRepo: nextMap })
    },
    addPathsToGroup: (groupId, paths) => {
      const s = get()
      if (!s.repoUrl || paths.length === 0) return
      const list = s.groupsByRepo[s.repoUrl] ?? []
      const nextList = list.map((g) =>
        g.id === groupId ? { ...g, paths: Array.from(new Set([...g.paths, ...paths])) } : g
      )
      const nextMap = { ...s.groupsByRepo, [s.repoUrl]: nextList }
      saveStorage(GROUPS_STORAGE_KEY, nextMap)
      set({ groupsByRepo: nextMap })
    },
    removePathFromGroup: (groupId, path) => {
      const s = get()
      if (!s.repoUrl) return
      const list = s.groupsByRepo[s.repoUrl] ?? []
      const nextList = list.map((g) =>
        g.id === groupId ? { ...g, paths: g.paths.filter((p) => p !== path) } : g
      )
      const nextMap = { ...s.groupsByRepo, [s.repoUrl]: nextList }
      saveStorage(GROUPS_STORAGE_KEY, nextMap)
      set({ groupsByRepo: nextMap })
    },
    deleteGroup: (groupId) => {
      const s = get()
      if (!s.repoUrl) return
      const list = s.groupsByRepo[s.repoUrl] ?? []
      const nextMap = { ...s.groupsByRepo, [s.repoUrl]: list.filter((g) => g.id !== groupId) }
      saveStorage(GROUPS_STORAGE_KEY, nextMap)
      set({ groupsByRepo: nextMap })
    },
    createDir: async (path) => {
      const { repoUrl, filesChanged } = get()
      if (!repoUrl) return
      await createDir(repoUrl, path)
      filesChanged?.()
    },
    duplicate: async (path) => {
      const { repoUrl, filesChanged } = get()
      if (!repoUrl) return ""
      const created = await duplicatePath(repoUrl, path)
      filesChanged?.()
      return created
    },
    pasteInto: async (destDir) => {
      const { repoUrl, clipboard, filesChanged, rename } = get()
      if (!repoUrl || !clipboard || clipboard.paths.length === 0) return
      const expectedClipboard = clipboard
      const cleanDest = destDir.replace(/^\/+|\/+$/g, "")
      if (expectedClipboard.mode === "copy") {
        await copyPaths(repoUrl, expectedClipboard.paths, cleanDest)
        if (get().repoUrl === repoUrl) filesChanged?.()
        return
      }
      const remaining = [...expectedClipboard.paths]
      let movedAny = false
      try {
        for (const from of expectedClipboard.paths) {
          if (get().repoUrl !== repoUrl) break
          if (cleanDest === from || cleanDest.startsWith(`${from}/`)) {
            const idx = remaining.indexOf(from)
            if (idx !== -1) remaining.splice(idx, 1)
            continue
          }
          const leaf = from.split("/").pop() ?? from
          const to = cleanDest ? `${cleanDest}/${leaf}` : leaf
          if (to !== from) {
            await rename(from, to)
            movedAny = true
          }
          const idx = remaining.indexOf(from)
          if (idx !== -1) remaining.splice(idx, 1)
        }
      } finally {
        if (get().repoUrl === repoUrl && get().clipboard === expectedClipboard) {
          set({ clipboard: remaining.length > 0 ? { mode: "cut", paths: remaining } : null })
        }
        if (movedAny && get().repoUrl === repoUrl) filesChanged?.()
      }
    },
    reloadCleanOpenTabs: async () => {
      const { repoUrl, tabs } = get()
      if (!repoUrl || tabs.length === 0) return
      const cleanTabs = tabs.filter(
        (t) =>
          !t.diff &&
          !t.loading &&
          !isDirty(t) &&
          isEditableText(getFileKind(t.path), t.stat)
      )
      await Promise.all(
        cleanTabs.map(async (tab) => {
          try {
            const next = await getSourceFile(repoUrl, tab.path)
            if (get().repoUrl !== repoUrl) return
            const latest = get().tabs.find((t) => t.path === tab.path)
            if (!latest || isDirty(latest) || latest.content === next) return
            patch(tab.path, { content: next, saved: next, error: null })
          } catch {
            // Preserve existing tab state if the file was temporarily unreadable or removed.
          }
        })
      )
    },
    reset: () => set({ tabs: [], active: null, clipboard: null }),
  }
})

holdsUnsavedFiles(() => useEditorStore.getState().tabs.some(isDirty))
