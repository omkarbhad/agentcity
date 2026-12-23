import type { GitChange } from "./tauri"

export type ChangeRow = { kind: "group"; staged: boolean; count: number } | { kind: "file"; change: GitChange }

/** Changed files as list rows: the staged ones, then the rest, each under a heading. */
export function changeRows(changes: readonly GitChange[]): ChangeRow[] {
  return [true, false].flatMap((staged): ChangeRow[] => {
    const files = changes.filter((change) => change.staged === staged)
    if (files.length === 0) return []
    return [{ kind: "group", staged, count: files.length }, ...files.map((change) => ({ kind: "file" as const, change }))]
  })
}

export function splitPath(path: string): { name: string; folder: string } {
  const end = path.lastIndexOf("/")
  return { name: path.slice(end + 1), folder: path.slice(0, Math.max(0, end)) }
}

/** The paths git needs for one file: a renamed file has two. */
export function changePaths({ path, oldPath }: GitChange): string[] {
  return oldPath ? [oldPath, path] : [path]
}

/** A repository file's path in the project; `dir` is the repository's folder there. */
export function pathInProject(dir: string, path: string): string {
  return dir ? `${dir}/${path}` : path
}
