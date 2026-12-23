import { useCallback, useMemo, useState } from "react"

/** Which rows of a list or a tree are selected, with the rules of the file manager of the system. */
export interface FileSelection {
  paths: ReadonlySet<string>
  /** Where a range starts: the last row that was clicked by itself. */
  anchor: string | null
}

export const NOTHING: FileSelection = { paths: new Set(), anchor: null }

export interface ClickKeys {
  /** ⌘ or Ctrl: this row joins or leaves the selection. */
  toggle?: boolean
  /** Shift: everything from the anchor to this row. */
  range?: boolean
}

/** The selection after a click on `path`; `order` lists the visible rows from top to bottom. */
export function clickSelection(current: FileSelection, path: string, keys: ClickKeys, order: readonly string[]): FileSelection {
  if (keys.range) {
    const from = current.anchor === null ? -1 : order.indexOf(current.anchor)
    const to = order.indexOf(path)
    if (from >= 0 && to >= 0) {
      const range = order.slice(Math.min(from, to), Math.max(from, to) + 1)
      return { paths: new Set(keys.toggle ? [...current.paths, ...range] : range), anchor: current.anchor }
    }
  }
  if (keys.toggle || keys.range) {
    const paths = new Set(current.paths)
    // The row that was clicked before (and is open or in front) is part of what is being picked.
    if (paths.size === 0 && current.anchor !== null && order.includes(current.anchor)) paths.add(current.anchor)
    if (!paths.delete(path)) paths.add(path)
    else return { paths, anchor: null }
    return { paths, anchor: path }
  }
  return { paths: new Set([path]), anchor: path }
}

/** Drops what lies in a folder that is in the list too: it goes wherever the folder goes. */
export function topPaths(paths: readonly string[]): string[] {
  return paths.filter((p) => !paths.some((q) => q !== p && p.startsWith(`${q}/`)))
}

export function useFileSelection(order: readonly string[]) {
  const [selection, setSelection] = useState<FileSelection>(NOTHING)
  // What was moved away, deleted, folded in or filtered out is not selected any more.
  const paths = useMemo(() => {
    if (selection.paths.size === 0) return selection.paths
    const visible = new Set(order)
    return new Set([...selection.paths].filter((p) => visible.has(p)))
  }, [selection.paths, order])

  const click = useCallback(
    (path: string, keys: ClickKeys = {}) => setSelection((current) => clickSelection(current, path, keys, order)),
    [order],
  )
  /** Selects exactly these. */
  const set = useCallback((next: Iterable<string>, anchor: string | null = null) => {
    setSelection({ paths: new Set(next), anchor })
  }, [])
  const all = useCallback(() => setSelection((current) => ({ paths: new Set(order), anchor: current.anchor })), [order])
  const clear = useCallback(() => setSelection(NOTHING), [])
  return { paths, anchor: selection.anchor, click, set, all, clear }
}
