"use client"

import { useEffect, useState } from "react"
import {
  BookOpen,
  BracketsCurly,
  Code,
  Database,
  File,
  FileArchive,
  FileCode,
  FileCss,
  FileDoc,
  FileHtml,
  FileJs,
  FilePdf,
  FilePy,
  FileRs,
  FileText,
  FileTs,
  Folder,
  FolderOpen,
  GearSix,
  GitBranch,
  Graph,
  Image as ImageIcon,
  LockSimple,
  MusicNotes,
  Notebook,
  Package,
  Table,
  TerminalWindow,
  VideoCamera,
  type Icon as PhosphorIcon,
} from "@phosphor-icons/react"
import { FileIcon as LucideFile, FolderIcon, FolderOpenIcon } from "@/components/ui/icons"
import {
  getIconForFile as vsFile,
  getIconForFolder as vsFolder,
  getIconForOpenFolder as vsOpenFolder,
} from "vscode-icons-js"
import { AppIcon } from "@/components/ui/app-icon"
import { useSettings, type FileIconTheme } from "@/lib/settings"

// ── VS Code icons ───────────────────────────────────────────────────────────

// vscode-icons-js returns "light_" variants by default, which are invisible on
// dark backgrounds. Remap to the dark variants.
const dark = (icon: string) => icon.replace("_light_", "_")

function vscodeSrc(name: string, folder: boolean, expanded: boolean): string {
  const icon = folder ? (expanded ? vsOpenFolder(name) : vsFolder(name)) : (vsFile(name) ?? "default_file.svg")
  return `/icons/vscode/${dark(icon)}`
}

// ── Material Icon Theme ─────────────────────────────────────────────────────

interface MaterialManifest {
  file: string
  folder: string
  folderExpanded: string
  fileNames: Record<string, string>
  fileExtensions: Record<string, string>
  languageIds: Record<string, string>
  folderNames: Record<string, string>
  folderNamesExpanded: Record<string, string>
}

// Material maps most languages through VS Code language ids rather than
// extensions, so common extensions need their id here.
const LANGUAGE_IDS: Record<string, string> = {
  ts: "typescript", mts: "typescript", cts: "typescript", tsx: "typescriptreact",
  js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascriptreact",
  py: "python", rs: "rust", go: "go", java: "java", kt: "kotlin", kts: "kotlin",
  c: "c", h: "c", cpp: "cpp", cc: "cpp", hpp: "cpp", cs: "csharp", rb: "ruby",
  php: "php", swift: "swift", dart: "dart", lua: "lua", r: "r", jl: "julia",
  pl: "perl", ex: "elixir", exs: "elixir", erl: "erlang", hs: "haskell",
  scala: "scala", zig: "zig", nix: "nix", sh: "shellscript", bash: "shellscript",
  zsh: "shellscript", fish: "shellscript", ps1: "powershell", json: "json",
  jsonc: "jsonc", ipynb: "jupyter", yml: "yaml", yaml: "yaml", toml: "toml", xml: "xml",
  html: "html", htm: "html", css: "css", scss: "scss", sass: "sass", less: "less",
  md: "markdown", mdx: "mdx", mmd: "mermaid", mermaid: "mermaid", sql: "sql", graphql: "graphql", gql: "graphql",
  vue: "vue", svelte: "svelte", astro: "astro", tf: "terraform", hcl: "hcl",
  proto: "proto", dockerfile: "dockerfile", makefile: "makefile", ini: "ini",
  diff: "diff", tex: "latex", vb: "vb", fs: "fsharp", clj: "clojure", ml: "ocaml",
}

let manifest: MaterialManifest | null = null
let manifestPromise: Promise<MaterialManifest | null> | null = null

function loadMaterial(): Promise<MaterialManifest | null> {
  manifestPromise ??= fetch("/icons/material/manifest.json")
    .then((r) => (r.ok ? (r.json() as Promise<MaterialManifest>) : null))
    .then((m) => (manifest = m))
    .catch(() => null)
  return manifestPromise
}

function materialSrc(m: MaterialManifest, rawName: string, folder: boolean, expanded: boolean): string {
  const name = rawName.toLowerCase()
  let icon: string | undefined
  if (folder) {
    icon = expanded ? m.folderNamesExpanded[name] : m.folderNames[name]
    icon ??= expanded ? m.folderExpanded : m.folder
  } else {
    icon = m.fileNames[name]
    // Longest compound extension first: "d.ts" before "ts".
    const parts = name.split(".")
    for (let i = 1; !icon && i < parts.length; i++) {
      icon = m.fileExtensions[parts.slice(i).join(".")]
    }
    if (!icon) {
      const ext = parts.length > 1 ? parts[parts.length - 1] : name
      const lang = LANGUAGE_IDS[ext]
      if (lang) icon = m.languageIds[lang]
    }
    icon ??= m.file
  }
  return `/icons/material/${icon}`
}

function useMaterialManifest(enabled: boolean) {
  const [m, setM] = useState(manifest)
  useEffect(() => {
    if (!enabled || m) return
    let live = true
    loadMaterial().then((loaded) => { if (live) setM(loaded) })
    return () => { live = false }
  }, [enabled, m])
  return m
}

// ── Modern duotone icon pack (Phosphor) ─────────────────────────────────────

function pickModernIcon(rawName: string, folder: boolean, expanded: boolean): { icon: PhosphorIcon; color: string } {
  const name = rawName.toLowerCase()

  if (folder) {
    const folderColor =
      name === "src" || name === "app" || name === "crates" || name === "src-tauri"
        ? "#60a5fa"
        : name === "docs"
          ? "#79c0ff"
          : name === "public" || name === "assets"
            ? "#34d399"
            : name.startsWith(".")
              ? "#71717a"
              : "#94a3b8"
    return { icon: expanded ? FolderOpen : Folder, color: folderColor }
  }

  if (name === "package.json" || name === "cargo.toml" || name === "build.zig.zon") {
    return { icon: Package, color: "#fbbf24" }
  }
  if (name.endsWith(".lock") || name.endsWith("-lock.yaml") || name === "package-lock.json") {
    return { icon: LockSimple, color: "#71717a" }
  }
  if (name.startsWith(".git")) {
    return { icon: GitBranch, color: "#f97316" }
  }
  if (name.startsWith(".env") || name === "dockerfile" || name.includes("config")) {
    return { icon: GearSix, color: "#94a3b8" }
  }

  const ext = name.includes(".") ? name.split(".").pop() ?? "" : ""
  switch (ext) {
    case "md":
    case "markdown":
    case "mdx":
    case "txt":
      return { icon: FileText, color: "#79c0ff" }
    case "mmd":
    case "mermaid":
    case "puml":
      return { icon: Graph, color: "#c4b5fd" }
    case "ts":
    case "tsx":
    case "mts":
    case "cts":
      return { icon: FileTs, color: "#60a5fa" }
    case "js":
    case "jsx":
    case "mjs":
    case "cjs":
      return { icon: FileJs, color: "#fbbf24" }
    case "rs":
      return { icon: FileRs, color: "#fb923c" }
    case "py":
      return { icon: FilePy, color: "#4ade80" }
    case "ipynb":
      return { icon: Notebook, color: "#f97316" }
    case "css":
    case "scss":
    case "sass":
    case "less":
      return { icon: FileCss, color: "#a78bfa" }
    case "html":
    case "htm":
    case "astro":
    case "vue":
    case "svelte":
      return { icon: FileHtml, color: "#fb7185" }
    case "json":
    case "jsonc":
    case "jsonl":
    case "ndjson":
    case "yaml":
    case "yml":
    case "toml":
    case "xml":
      return { icon: BracketsCurly, color: "#e5c07b" }
    case "csv":
    case "tsv":
    case "psv":
    case "ssv":
    case "xlsx":
      return { icon: Table, color: "#34d399" }
    case "pdf":
      return { icon: FilePdf, color: "#f87171" }
    case "epub":
      return { icon: BookOpen, color: "#34d399" }
    case "docx":
    case "pptx":
    case "odt":
    case "rtf":
      return { icon: FileDoc, color: "#60a5fa" }
    case "zip":
    case "tar":
    case "gz":
    case "tgz":
    case "jar":
    case "whl":
    case "apk":
      return { icon: FileArchive, color: "#fbbf24" }
    case "sh":
    case "bash":
    case "zsh":
    case "fish":
    case "ps1":
      return { icon: TerminalWindow, color: "#4ade80" }
    case "sql":
    case "db":
    case "sqlite":
    case "parquet":
      return { icon: Database, color: "#38bdf8" }
    case "safetensors":
    case "gguf":
    case "npy":
    case "npz":
    case "glb":
    case "gltf":
    case "stl":
    case "obj":
    case "ply":
      return { icon: Package, color: "#f97316" }
    case "ttf":
    case "otf":
    case "woff":
    case "woff2":
      return { icon: FileText, color: "#a78bfa" }
    case "diff":
    case "patch":
      return { icon: GitBranch, color: "#34d399" }
    case "log":
    case "har":
      return { icon: TerminalWindow, color: "#fbbf24" }
    case "mp4":
    case "webm":
    case "mov":
    case "m4v":
    case "ogv":
      return { icon: VideoCamera, color: "#f472b6" }
    case "mp3":
    case "wav":
    case "ogg":
    case "m4a":
    case "flac":
    case "aac":
    case "opus":
      return { icon: MusicNotes, color: "#38bdf8" }
    case "png":
    case "jpg":
    case "jpeg":
    case "webp":
    case "gif":
    case "svg":
    case "ico":
    case "icns":
      return { icon: ImageIcon, color: "#34d399" }
    case "go":
    case "java":
    case "kt":
    case "swift":
    case "c":
    case "h":
    case "cpp":
    case "hpp":
    case "zig":
    case "rb":
    case "php":
    case "lua":
      return { icon: FileCode, color: "#93c5fd" }
    case "graphql":
    case "gql":
    case "proto":
      return { icon: Code, color: "#f472b6" }
    default:
      return { icon: File, color: "#8f8f96" }
  }
}

// ── Component ───────────────────────────────────────────────────────────────

export function FileIcon({
  name,
  folder = false,
  expanded = false,
  color,
  theme: themeOverride,
  className = "",
}: {
  name: string
  folder?: boolean
  expanded?: boolean
  /** District colour, used by the minimal set. */
  color?: string
  /** Render a specific set (settings previews); defaults to the user's choice. */
  theme?: FileIconTheme
  className?: string
}) {
  const userTheme = useSettings((s) => s.fileIconTheme)
  const theme = themeOverride ?? userTheme
  const material = useMaterialManifest(theme === "material")
  const box = `size-4 shrink-0 ${className}`

  if (theme === "modern") {
    const { icon: Icon, color: tint } = pickModernIcon(name, folder, expanded)
    return (
      <span className={`flex items-center justify-center ${box}`} style={{ color: tint }}>
        <Icon size={15} weight="duotone" aria-hidden="true" />
      </span>
    )
  }

  if (theme === "minimal") {
    return (
      <span className={`flex items-center justify-center ${box}`} style={{ color: folder ? "var(--cream-dark)" : color ?? "var(--muted)" }}>
        <AppIcon icon={folder ? (expanded ? FolderOpenIcon : FolderIcon) : LucideFile} size={14} />
      </span>
    )
  }

  // Material waits for its manifest; vscode icons stand in meanwhile.
  const src = theme === "material" && material
    ? materialSrc(material, name, folder, expanded)
    : vscodeSrc(name, folder, expanded)

  return <img src={src} alt="" draggable={false} className={box} />
}
