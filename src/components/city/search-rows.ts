import type { ContentSearchHit } from "@/lib/tauri"

export interface FileHits {
  path: string
  name: string
  dir: string
  hits: ContentSearchHit[]
}

/** The hits of each file together, lines in reading order. The file with the best hit comes first. */
export function groupByFile(content: readonly ContentSearchHit[]): FileHits[] {
  const groups = new Map<string, FileHits>()
  for (const hit of content) {
    const { path, name, dir } = hit
    const group = groups.get(path)
    if (group) group.hits.push(hit)
    else groups.set(path, { path, name, dir, hits: [hit] })
  }
  for (const { hits } of groups.values()) hits.sort((a, b) => a.line - b.line)
  return [...groups.values()]
}

/** A name in three parts: before the typed text, the text, and after it. */
export function markMatch(name: string, query: string, caseSensitive: boolean): [string, string, string] {
  const typed = query.trim()
  const at = !typed ? -1 : caseSensitive ? name.indexOf(typed) : name.toLowerCase().indexOf(typed.toLowerCase())
  return at < 0 ? [name, "", ""] : [name.slice(0, at), name.slice(at, at + typed.length), name.slice(at + typed.length)]
}
