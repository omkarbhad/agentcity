import type { BrowseEntry } from "@/lib/tauri"

/** How files are sorted and grouped, for the file manager and its tree. */

export type SortKey = "name" | "kind" | "modified" | "size"
export type GroupBy = "none" | "kind" | "modified" | "size" | "name"

export const SORT_LABEL: Record<SortKey, string> = { name: "Name", kind: "Kind", modified: "Date modified", size: "Size" }
export const GROUP_LABEL: Record<GroupBy, string> = {
  none: "None",
  name: "Name",
  kind: "Kind",
  modified: "Date modified",
  size: "Size",
}

/** The files of a project: a tree has folders first, always. */
export type FileTreeSortMode = "name-asc" | "name-desc" | "type" | "lines"

export interface FileOrder {
  sort: SortKey
  ascending: boolean
  foldersFirst: boolean
}

export const DEFAULT_ORDER: FileOrder = { sort: "name", ascending: true, foldersFirst: true }

/** The newest and the largest come first when a sort is picked; names and kinds start at A. */
export const startsAscending = (key: SortKey) => key === "name" || key === "kind"

/** The order after a press on a column: the same column turns around. */
export function orderBy(order: FileOrder, key: SortKey): FileOrder {
  return { ...order, sort: key, ascending: order.sort === key ? !order.ascending : startsAscending(key) }
}

/** Finder-style kinds, in the order the groups and the menu show them. */
export const KIND_CATEGORIES = [
  "Folders",
  "Code",
  "Documents",
  "Images",
  "Audio & Video",
  "Data",
  "Archives",
  "3D & Models",
  "Fonts",
  "Other",
] as const
export type KindCategory = (typeof KIND_CATEGORIES)[number]

const EXT_CATEGORY: Record<string, KindCategory> = {}
const register = (category: KindCategory, exts: string) => {
  for (const ext of exts.split(" ")) EXT_CATEGORY[ext] = category
}
register(
  "Code",
  "ts tsx js jsx mjs cjs py rs go java kt swift c h cc cpp hpp cs rb php lua sh bash zsh fish sql html css scss sass less vue svelte astro dart scala ex exs erl hs ml clj r jl zig nim wasm",
)
register("Documents", "md mdx txt rtf pdf doc docx odt pages epub tex rst org key ppt pptx")
register("Images", "png jpg jpeg gif webp avif bmp ico tif tiff heic svg psd")
register("Audio & Video", "mp3 wav flac aac ogg m4a mp4 mov mkv webm avi m4v")
register("Data", "json jsonl ndjson yaml yml toml xml csv tsv xls xlsx parquet db sqlite sqlite3 npy npz har log ipynb ini env lock")
register("Archives", "zip tar gz tgz bz2 xz 7z rar dmg iso")
register("3D & Models", "glb gltf obj stl ply fbx usdz safetensors gguf onnx pt pth ckpt bin")
register("Fonts", "ttf otf woff woff2")

export function kindCategory(entry: BrowseEntry): KindCategory {
  if (entry.isDir) return "Folders"
  const dot = entry.name.lastIndexOf(".")
  if (dot <= 0) return "Other"
  return EXT_CATEGORY[entry.name.slice(dot + 1).toLowerCase()] ?? "Other"
}

export function fileKindLabel(entry: BrowseEntry): string {
  if (entry.isDir) return "Folder"
  if (entry.name === ".env" || entry.name.startsWith(".env.")) return "Environment"
  const dot = entry.name.lastIndexOf(".")
  if (dot <= 0 || dot === entry.name.length - 1) return "File"
  const ext = entry.name.slice(dot + 1).toLowerCase()
  const map: Record<string, string> = {
    ts: "TypeScript",
    tsx: "TSX",
    js: "JavaScript",
    jsx: "JSX",
    py: "Python",
    rs: "Rust",
    go: "Go",
    md: "Markdown",
    mdx: "MDX",
    json: "JSON",
    jsonl: "JSONL",
    yaml: "YAML",
    yml: "YAML",
    toml: "TOML",
    pdf: "PDF",
    epub: "EPUB Book",
    safetensors: "Safetensors",
    gguf: "GGUF Model",
    parquet: "Parquet",
    npy: "NumPy Array",
    npz: "NumPy Archive",
    glb: "3D Model",
    gltf: "3D Model",
    stl: "3D Mesh",
    obj: "3D Model",
    ply: "3D Mesh",
    ttf: "Font",
    otf: "Font",
    woff: "Web Font",
    woff2: "Web Font",
    diff: "Diff",
    patch: "Patch",
    log: "Log",
    har: "HAR Trace",
    wasm: "WebAssembly",
    ipynb: "Notebook",
    docx: "Document",
    doc: "Document",
    xlsx: "Spreadsheet",
    csv: "CSV",
    tsv: "TSV",
    zip: "Archive",
    tar: "Archive",
    gz: "Archive",
    tgz: "Archive",
    db: "SQLite",
    sqlite: "SQLite",
    sqlite3: "SQLite",
    html: "HTML",
    css: "CSS",
    svg: "SVG",
    png: "Image",
    jpg: "Image",
    jpeg: "Image",
    webp: "Image",
    gif: "Image",
    mp4: "Video",
    mov: "Video",
    mp3: "Audio",
    wav: "Audio",
    sh: "Shell",
    sql: "SQL",
    txt: "Text",
  }
  return map[ext] ?? ext.toUpperCase()
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" })

/** Names as people sort them: "file 2" before "file 10", and no matter which letters are capitals. */
export const compareNames = (a: string, b: string) => collator.compare(a, b)

const byName = (a: BrowseEntry, b: BrowseEntry) => compareNames(a.name, b.name)

export function sortEntries(entries: BrowseEntry[], { sort, ascending, foldersFirst }: FileOrder): BrowseEntry[] {
  const direction = ascending ? 1 : -1
  return [...entries].sort((a, b) => {
    if (foldersFirst && a.isDir !== b.isDir) return a.isDir ? -1 : 1
    const difference =
      sort === "size" ? a.size - b.size
      : sort === "modified" ? a.modified - b.modified
      : sort === "kind" ? compareNames(fileKindLabel(a), fileKindLabel(b))
      : byName(a, b)
    // Equal ones stay in the order of their names, whichever way the column runs.
    return difference * direction || byName(a, b)
  })
}

const SIZE_GROUPS = [
  { label: "Folders", test: (e: BrowseEntry) => e.isDir },
  { label: "Huge (over 1 GB)", test: (e: BrowseEntry) => e.size >= 1024 ** 3 },
  { label: "Large (100 MB – 1 GB)", test: (e: BrowseEntry) => e.size >= 100 * 1024 ** 2 },
  { label: "Medium (1 – 100 MB)", test: (e: BrowseEntry) => e.size >= 1024 ** 2 },
  { label: "Small (100 KB – 1 MB)", test: (e: BrowseEntry) => e.size >= 100 * 1024 },
  { label: "Tiny (under 100 KB)", test: (e: BrowseEntry) => e.size > 0 },
  { label: "Empty", test: () => true },
]

const DAY = 86_400_000

/** "Today", "Yesterday", "Previous 7 days", then the months of this year, then years. */
export function dateGroup(modified: number, now = Date.now()): string {
  if (modified <= 0) return "No date"
  const midnight = new Date(now).setHours(0, 0, 0, 0)
  if (modified >= midnight) return "Today"
  if (modified >= midnight - DAY) return "Yesterday"
  if (modified >= midnight - 7 * DAY) return "Previous 7 days"
  if (modified >= midnight - 30 * DAY) return "Previous 30 days"
  const date = new Date(modified)
  return date.getFullYear() === new Date(now).getFullYear()
    ? date.toLocaleDateString(undefined, { month: "long" })
    : String(date.getFullYear())
}

export interface EntryGroup {
  key: string
  label: string
  entries: BrowseEntry[]
}

/** Puts entries under headings. Inside each one they keep the order they came in. */
export function groupEntries(entries: BrowseEntry[], groupBy: GroupBy, now = Date.now()): EntryGroup[] {
  if (groupBy === "none") return [{ key: "all", label: "", entries }]
  const keyOf = (e: BrowseEntry): string => {
    if (groupBy === "kind") return kindCategory(e)
    if (groupBy === "size") return SIZE_GROUPS.find((g) => g.test(e))!.label
    if (groupBy === "modified") return dateGroup(e.modified, now)
    const first = e.name.replace(/^\./, "").charAt(0).toUpperCase()
    return /[A-Z]/.test(first) ? first : "#"
  }
  const buckets = new Map<string, BrowseEntry[]>()
  for (const e of entries) {
    const key = keyOf(e)
    const list = buckets.get(key)
    if (list) list.push(e)
    else buckets.set(key, [e])
  }
  const newest = (key: string) => Math.max(...buckets.get(key)!.map((e) => e.modified))
  const order: string[] =
    groupBy === "kind" ? [...KIND_CATEGORIES]
    : groupBy === "size" ? SIZE_GROUPS.map((g) => g.label)
    : groupBy === "modified" ? [...buckets.keys()].sort((a, b) => newest(b) - newest(a))
    : [...buckets.keys()].sort((a, b) => (a === "#" ? 1 : b === "#" ? -1 : a.localeCompare(b)))
  return order.filter((k) => buckets.has(k)).map((k) => ({ key: k, label: k, entries: buckets.get(k)! }))
}
