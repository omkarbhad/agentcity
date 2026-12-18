"use client"

import { useEffect, useState } from "react"
import { FileIcon as LucideFile, FolderIcon, FolderOpenIcon } from "@/components/ui/icons"
import { AppIcon } from "@/components/ui/app-icon"
import { useSettings, type FileIconTheme } from "@/lib/settings"

interface IconManifest {
  file: string
  folder: string
  folderExpanded: string
  fileNames: Record<string, string>
  fileExtensions: Record<string, string>
  languageIds: Record<string, string>
  folderNames: Record<string, string>
  folderNamesExpanded: Record<string, string>
}

// Both Material and Bearded map many languages through VS Code language ids
// rather than extensions, so common extensions need their id here.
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

const manifestCache: Partial<Record<FileIconTheme, IconManifest | null>> = {}
const manifestPromises: Partial<Record<FileIconTheme, Promise<IconManifest | null>>> = {}

function loadManifest(pack: FileIconTheme): Promise<IconManifest | null> {
  manifestPromises[pack] ??= fetch(`/icons/${pack}/manifest.json`)
    .then((r) => (r.ok ? (r.json() as Promise<IconManifest>) : null))
    .then((m) => (manifestCache[pack] = m))
    .catch(() => null)
  return manifestPromises[pack]!
}

function resolveIconSrc(
  pack: FileIconTheme,
  m: IconManifest,
  rawName: string,
  folder: boolean,
  expanded: boolean,
): string {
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
  return `/icons/${pack}/${icon}`
}

function useIconManifest(pack: FileIconTheme) {
  const [m, setM] = useState<IconManifest | null>(() => manifestCache[pack] ?? null)
  useEffect(() => {
    const cached = manifestCache[pack]
    if (cached) {
      setM(cached)
      return
    }
    let live = true
    loadManifest(pack).then((loaded) => {
      if (live) setM(loaded)
    })
    return () => {
      live = false
    }
  }, [pack])
  return m
}

/**
 * File or folder icon rendered from the active icon pack (Material or Bearded).
 * Falls back to Material if Bearded hasn't been synced yet, or a crisp outline glyph while loading.
 */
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
  /** Optional accent colour for loading fallback. */
  color?: string
  /** Render a specific set (settings previews); defaults to the user's choice. */
  theme?: FileIconTheme
  className?: string
}) {
  const userTheme = useSettings((s) => s.fileIconTheme)
  const desired: FileIconTheme = (themeOverride ?? userTheme) === "bearded" ? "bearded" : "material"
  const primary = useIconManifest(desired)
  const fallbackMaterial = useIconManifest("material")
  const box = `size-4 shrink-0 ${className}`

  const activePack: FileIconTheme = primary ? desired : "material"
  const activeManifest = primary ?? fallbackMaterial

  if (!activeManifest) {
    return (
      <span
        className={`flex items-center justify-center ${box}`}
        style={{ color: folder ? "var(--cream-dark)" : color ?? "var(--muted)" }}
      >
        <AppIcon icon={folder ? (expanded ? FolderOpenIcon : FolderIcon) : LucideFile} size={14} />
      </span>
    )
  }

  return (
    <img
      src={resolveIconSrc(activePack, activeManifest, name, folder, expanded)}
      alt=""
      draggable={false}
      className={box}
    />
  )
}

/** GitHub language name → a file the icon pack knows, so languages share the file icons. */
const LANGUAGE_FILES: Record<string, string> = {
  python: "a.py", "jupyter notebook": "a.ipynb", "c++": "a.cpp", c: "a.c", "c#": "a.cs", "objective-c": "a.m",
  java: "a.java", kotlin: "a.kt", scala: "a.scala", groovy: "a.groovy", javascript: "a.js", typescript: "a.ts",
  go: "a.go", rust: "a.rs", zig: "a.zig", ruby: "a.rb", php: "a.php", swift: "a.swift", dart: "a.dart",
  shell: "a.sh", powershell: "a.ps1", html: "a.html", css: "a.css", scss: "a.scss", vue: "a.vue",
  svelte: "a.svelte", astro: "a.astro", lua: "a.lua", haskell: "a.hs", elixir: "a.ex", erlang: "a.erl",
  julia: "a.jl", r: "a.r", ocaml: "a.ml", "f#": "a.fs", clojure: "a.clj", perl: "a.pl", nim: "a.nim",
  crystal: "a.cr", elm: "a.elm", solidity: "a.sol", nix: "a.nix", hcl: "a.tf", tex: "a.tex", cuda: "a.cu",
  assembly: "a.asm", dockerfile: "Dockerfile", makefile: "Makefile", markdown: "a.md", mdx: "a.mdx",
  matlab: "a.mat", "vim script": "a.vim", "emacs lisp": "a.el", sql: "a.sql", graphql: "a.graphql",
  toml: "a.toml", yaml: "a.yaml", json: "a.json", "protocol buffer": "a.proto", wasm: "a.wasm",
  webassembly: "a.wasm", gdscript: "a.gd", mojo: "a.mojo", odin: "a.odin", v: "a.v", d: "a.d",
  fortran: "a.f90", cobol: "a.cob", pascal: "a.pas", prolog: "a.pro", racket: "a.rkt", scheme: "a.scm",
  "common lisp": "a.lisp", smalltalk: "a.st", apex: "a.cls", hack: "a.hack", haxe: "a.hx", reason: "a.re",
  rescript: "a.res", purescript: "a.purs", gleam: "a.gleam", typst: "a.typ", just: "justfile",
}

export function hasLanguageIcon(language: string | null | undefined): boolean {
  return Boolean(language && LANGUAGE_FILES[language.trim().toLowerCase()])
}

/** Icon for a programming language name ("Python", "C++", "TypeScript"…); nothing for unknown ones. */
export function LanguageIcon({ language, className = "" }: { language: string | null | undefined; className?: string }) {
  const file = language ? LANGUAGE_FILES[language.trim().toLowerCase()] : undefined
  if (!file) return null
  return <FileIcon name={file} className={className} />
}
