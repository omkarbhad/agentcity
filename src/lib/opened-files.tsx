"use client"

/**
 * Single files opened with Agentcity from the OS (Finder "Open With", a file
 * association, `agentcity file.md`, a second launch). Rust keeps the list of
 * which files may be read; the page only asks for them, it can never add one.
 */
import { useEffect } from "react"
import { useRouter } from "next/navigation"
import { invoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { isTauri } from "@/lib/tauri"

async function call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  const response = await invoke<{ result?: T; error?: { message: string } }>("rpc", {
    request: { jsonrpc: "2.0", method, params, id: 0 },
  })
  if (response.error) throw new Error(response.error.message)
  return response.result as T
}

/** Files opened since the last call (each is returned once). */
export const takeOpenedFiles = () => call<string[]>("files.takeOpened")

/** Contents of a file the user opened with Agentcity. */
export const readOpenedFile = (path: string) => call<string>("files.readOpened", { path })

export interface OpenedTreeEntry {
  path: string
  isFile: boolean
  lazy?: boolean
}

export interface OpenedFileTree {
  root: string
  rootName: string
  activeRelative: string
  entries: OpenedTreeEntry[]
  truncated: boolean
}

export interface FileStat {
  size: number
  mime: string
  isBinary: boolean
  /** Too large for the editor; viewers read it from disk as it scrolls instead. */
  tooLarge: boolean
  absolutePath: string
}

/** Full directory tree around a file opened with Agentcity. */
export const getOpenedFileTree = (path: string) => call<OpenedFileTree>("files.openedTree", { path })

/** List immediate children of a lazy directory inside an opened folder. */
export const listOpenedDir = (path: string, dirPath: string) =>
  call<OpenedTreeEntry[]>("files.listDir", { path, dirPath })

/** List immediate children of a lazy directory inside an analysed project. */
export const listProjectDir = (repoUrl: string, dirPath: string) =>
  call<OpenedTreeEntry[]>("files.listDir", { repoUrl, dirPath })

/** Metadata (size, MIME, binary flag, canonical path) for an opened file. */
export const statOpenedFile = (path: string) => call<FileStat>("files.stat", { path })

/** Metadata (size, MIME, binary flag, canonical path) for a project file. */
export const statProjectFile = (repoUrl: string, filePath: string) =>
  call<FileStat>("files.stat", { repoUrl, filePath })

/** Show the native file picker; resolves true once a file was picked (and announced as opened). */
export const pickFileToOpen = () => call<boolean>("files.openDialog")

/** Whether the OS supports setting Agentcity as the default Markdown app, and if it already is. */
export const getMarkdownDefaultStatus = () =>
  call<{ supported: boolean; isDefault: boolean }>("files.markdownDefaultStatus")

/** Register Agentcity as the OS default handler for Markdown (.md / .markdown) files. */
export const setDefaultMarkdownApp = () => call<boolean>("files.setDefaultMarkdownApp")

export const fileViewerHref = (path: string) => `/file?path=${encodeURIComponent(path)}`

/** Mounted once for the app: shows each newly opened file in the file viewer. */
export function OpenedFilesListener() {
  const router = useRouter()

  useEffect(() => {
    if (!isTauri()) return
    let live = true
    // Rust queues the files and pings "opened-files"; files opened before this
    // page loaded are already waiting, so take the queue once now as well.
    const show = async () => {
      const paths = await takeOpenedFiles().catch(() => [])
      const last = paths.at(-1)
      if (live && last) router.push(fileViewerHref(last))
    }
    void show()
    const unlisten = listen("opened-files", () => void show())
    return () => {
      live = false
      void unlisten.then((stop) => stop())
    }
  }, [router])

  return null
}
