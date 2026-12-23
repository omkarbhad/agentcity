import type { BrowseEntry } from "@/lib/tauri"

/** What was typed: a GitHub repository, a folder on this computer, or words to search GitHub with. */
export function detectInput(raw: string): "empty" | "repo" | "folder" | "search" {
  const value = raw.trim()
  if (!value) return "empty"
  if (/^(~|\/|\.{1,2}\/|[A-Za-z]:[\\/]|\\\\)/.test(value)) return "folder"
  if (/^(https?:\/\/|git@|ssh:\/\/|git:\/\/)/i.test(value) || /^(www\.)?github\.com\//i.test(value)) return "repo"
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(\.git)?\/?$/.test(value)) return "repo"
  return "search"
}

/** A typed path as the folder to list and the start of a name in it. */
export function splitPath(path: string): { dir: string; name: string } {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1
  return cut ? { dir: path.slice(0, cut), name: path.slice(cut) } : { dir: `${path}/`, name: "" }
}

/** A typed path from the top of the disk, with `/` between the names. What is typed without one starts in `root`. */
export function fullPath(typed: string, root: string, home: string): string {
  let path = typed.trim()
  if (/^[A-Za-z]:\\/.test(path)) path = path.replace(/\\/g, "/")
  if (path.startsWith("~") && home) path = home + path.slice(1)
  if (!/^([A-Za-z]:)?\//.test(path) && root) path = `${root.replace(/\/$/, "")}/${path}`
  return path.replace(/\/+$/, "") || "/"
}

/** Folders whose name holds the typed text: names that start with it first, and repositories before others. */
export function matchFolders(entries: readonly BrowseEntry[], typed: string): BrowseEntry[] {
  const text = typed.trim().toLowerCase()
  const rank = (entry: BrowseEntry) => (entry.name.toLowerCase().startsWith(text) ? 0 : 2) + (entry.isRepo ? 0 : 1)
  return entries
    .filter(({ isDir, isHidden, name }) => isDir && (!isHidden || text.startsWith(".")) && name.toLowerCase().includes(text))
    .sort((a, b) => rank(a) - rank(b))
}

const SYSTEM_FOLDERS = new Set(["applications", "library", "movies", "music", "pictures", "public", "templates", "videos"])

/** The folders of the home folder that can hold code. */
export function startFolders(entries: readonly BrowseEntry[]): BrowseEntry[] {
  return matchFolders(entries, "").filter(({ name }) => !SYSTEM_FOLDERS.has(name.toLowerCase()))
}

/** A path with the home folder written as `~`. */
export function shortPath(path: string, home: string | undefined): string {
  if (!home || !path.startsWith(home)) return path
  const rest = path.slice(home.length)
  return rest === "" || /^[\\/]/.test(rest) ? `~${rest}` : path
}
