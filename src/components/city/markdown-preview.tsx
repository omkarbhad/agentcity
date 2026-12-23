"use client"

import { Children, isValidElement, useCallback, useEffect, useMemo, useState, type ReactNode } from "react"
import ReactMarkdown, { type Components } from "react-markdown"
import type { Element as HtmlElement } from "hast"
import "katex/dist/katex.min.css"
import { all } from "lowlight"
import rehypeKatex from "rehype-katex"
import remarkGfm from "remark-gfm"
import remarkMath from "remark-math"
import rehypeRaw from "rehype-raw"
import rehypeSanitize, { defaultSchema } from "rehype-sanitize"
import rehypeHighlight from "rehype-highlight"
import { useResolvedTheme, useSettings } from "@/lib/settings"
import { highlightPlainText, isPlainTextLang } from "./plain-text-highlight"
import { getMarkdownPreviewMode } from "./editor-utils"
import { Button } from "@/components/base/buttons/button"
import { CheckIcon, CopyIcon, InfoIcon, TriangleAlertIcon, type AppIconType } from "@/components/ui/icons"
import { AppIcon } from "@/components/ui/app-icon"
import { cx } from "@/utils/cx"
import { mediaFileUrl } from "@/lib/media-url"
import { getMarkdownDefaultStatus, setDefaultMarkdownApp } from "@/lib/opened-files"
import { isTauri } from "@/lib/tauri"
import { findAnchor, rehypeGithub, remarkGithub } from "./markdown-github"
import { MermaidDiagram } from "./mermaid-diagram"

const MD_DEFAULT_PROMPT_KEY = "codecity:md-default-prompt"

const KNOWN_HTML_TAGS = new Set([
  "a","abbr","address","area","article","aside","audio","b","base","bdi","bdo",
  "blockquote","body","br","button","canvas","caption","cite","code","col",
  "colgroup","data","datalist","dd","del","details","dfn","dialog","div","dl",
  "dt","em","embed","fieldset","figcaption","figure","footer","form","h1","h2",
  "h3","h4","h5","h6","head","header","hgroup","hr","html","i","iframe","img",
  "input","ins","kbd","label","legend","li","link","main","map","mark","menu",
  "meta","meter","nav","noscript","object","ol","optgroup","option","output",
  "p","picture","pre","progress","q","rp","rt","ruby","s","samp","script",
  "search","section","select","slot","small","source","span","strong","style",
  "sub","summary","sup","table","tbody","td","template","textarea","tfoot","th",
  "thead","time","title","tr","track","u","ul","var","video","wbr",
])

// GitHub-compatible sanitize schema: keeps align, width, height, <picture>, <source>
// while still blocking scripts, iframes, event handlers, and unsafe URLs.
const GITHUB_SANITIZE_SCHEMA = {
  ...defaultSchema,
  tagNames: [...(defaultSchema.tagNames ?? []), "picture", "source", "figure", "figcaption", "mark"],
  attributes: {
    ...defaultSchema.attributes,
    "*": [...(defaultSchema.attributes?.["*"] ?? []), "align"],
    blockquote: [...(defaultSchema.attributes?.blockquote ?? []), "dataAlert"],
    code: [["className", /^language-./, "math-inline", "math-display"]],
    img: [...(defaultSchema.attributes?.img ?? []), "width", "height", "align", "loading"],
    source: ["srcSet", "srcset", "media", "type", "sizes"],
    div: [...(defaultSchema.attributes?.div ?? []), "align"],
    p: [...(defaultSchema.attributes?.p ?? []), "align"],
    h1: [...(defaultSchema.attributes?.h1 ?? []), "align"],
    h2: [...(defaultSchema.attributes?.h2 ?? []), "align"],
    h3: [...(defaultSchema.attributes?.h3 ?? []), "align"],
    table: [...(defaultSchema.attributes?.table ?? []), "align"],
    td: [...(defaultSchema.attributes?.td ?? []), "align", "vAlign", "colSpan", "rowSpan", "width"],
    th: [...(defaultSchema.attributes?.th ?? []), "align", "vAlign", "colSpan", "rowSpan", "width"],
  },
}

interface FrontmatterEntry {
  key: string
  value: string | string[]
}

/**
 * Extract leading YAML frontmatter (`---\n...\n---`) so react-markdown doesn't
 * misparse it as an <hr> + Setext <h2> heading.
 */
function extractFrontmatter(source: string): { entries: FrontmatterEntry[]; body: string } {
  const match = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(source)
  if (!match) return { entries: [], body: source }

  const rawYaml = match[1]
  const body = source.slice(match[0].length)
  const entries: FrontmatterEntry[] = []
  const lines = rawYaml.split(/\r?\n/)

  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim() || line.trimStart().startsWith("#")) {
      i++
      continue
    }
    const kv = /^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(line)
    if (!kv) {
      i++
      continue
    }
    const key = kv[1].trim()
    let val = kv[2].trim()

    // Inline array: [a, b, c]
    if (val.startsWith("[") && val.endsWith("]")) {
      const items = val
        .slice(1, -1)
        .split(",")
        .map((s) => s.trim().replace(/^["']|["']$/g, ""))
        .filter(Boolean)
      entries.push({ key, value: items })
      i++
      continue
    }

    // Multi-line block scalar (`>` or `|`) or indented continuation / YAML list
    if (val === "" || val === ">" || val === "|" || val === ">-" || val === "|-") {
      const listItems: string[] = []
      const textLines: string[] = []
      i++
      while (i < lines.length && (/^\s+/.test(lines[i]) || lines[i].trim() === "")) {
        const sub = lines[i].trim()
        if (sub.startsWith("- ")) {
          listItems.push(sub.slice(2).trim().replace(/^["']|["']$/g, ""))
        } else if (sub) {
          textLines.push(sub)
        }
        i++
      }
      if (listItems.length > 0) {
        entries.push({ key, value: listItems })
      } else if (textLines.length > 0) {
        entries.push({ key, value: textLines.join(val.startsWith("|") ? "\n" : " ") })
      }
      continue
    }

    // Single-line scalar (may have indented continuation lines)
    val = val.replace(/^["']|["']$/g, "")
    const parts = [val]
    i++
    while (i < lines.length && /^[ \t]{2,}\S/.test(lines[i]) && !/^[ \t]*[A-Za-z0-9_.-]+\s*:/.test(lines[i])) {
      parts.push(lines[i].trim())
      i++
    }
    entries.push({ key, value: parts.join(" ") })
  }

  return { entries, body }
}

function FrontmatterCard({ entries }: { entries: FrontmatterEntry[] }) {
  if (entries.length === 0) return null
  return (
    <div className="glass-pane mb-6 rounded-[10px] px-3.5 py-1">
      <table className="w-full border-collapse text-[12px]">
        <tbody className="divide-y divide-(--border-pixel)">
          {entries.map((entry) => (
            <tr key={entry.key}>
              <th className="w-[120px] whitespace-nowrap py-1.5 pr-3 text-left align-top font-normal text-(--muted)">
                {entry.key}
              </th>
              <td className="py-1.5 align-top leading-[1.55] text-text-primary">
                {Array.isArray(entry.value) ? (
                  <span className="break-words">{entry.value.join(", ")}</span>
                ) : (
                  <span className="whitespace-pre-wrap break-words">{entry.value}</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function prepareMarkdownPreview(code: string, lang: string): string {
  if (lang !== "mdx") return code

  // Lines inside fenced code blocks are shown as written.
  let fence: string | null = null
  return code
    .split("\n")
    .map((line) => {
      const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
      if (marker) {
        if (fence === null) fence = marker
        else if (marker[0] === fence[0] && marker.length >= fence.length) fence = null
        return line
      }
      if (fence !== null) return line
      if (/^\s*(import|export)\s/.test(line)) {
        return `\`${line.replace(/`/g, "\\`")}\``
      }
      if (/^\s*<\/?[A-Z][\w.:-]*(\s|>|\/>)/.test(line)) {
        return `\`${line.replace(/`/g, "\\`")}\``
      }
      return line
    })
    .join("\n")
}

const REMARK_PLUGINS = [remarkGfm, remarkMath, remarkGithub]
// The sanitizer prefixes ids already.
const REMARK_REHYPE_OPTIONS = { clobberPrefix: "" }
/** Names in README code blocks for languages highlight.js calls something else, or has only a close one for. */
const LANGUAGE_ALIASES = {
  bash: ["fish", "makefile", "justfile", "env"],
  shell: ["terminal", "shell-session", "cmdline"],
  json: ["json5", "jsonl", "ndjson"],
  ini: ["conf", "editorconfig", "dotenv"],
  xml: ["vue", "svelte", "astro", "jsp"],
  typescript: ["solidity", "sol", "graphqls"],
  rust: ["zig", "wgsl", "move"],
  ruby: ["hcl", "terraform", "tf"],
  python: ["ipython", "ipython3", "mojo", "starlark", "bazel"],
  cpp: ["cuda", "metal", "hlsl"],
}
export const REHYPE_PLUGINS_NO_HIGHLIGHT = [
  rehypeRaw,
  [rehypeSanitize, GITHUB_SANITIZE_SCHEMA] as [typeof rehypeSanitize, typeof GITHUB_SANITIZE_SCHEMA],
  rehypeGithub,
  rehypeKatex,
]
const REHYPE_PLUGINS = [
  ...REHYPE_PLUGINS_NO_HIGHLIGHT,
  [rehypeHighlight, { languages: all, aliases: LANGUAGE_ALIASES, plainText: ["mermaid", "mmd", "text", "txt"] }] as [
    typeof rehypeHighlight,
    { languages: typeof all; aliases: Record<string, string[]>; plainText: string[] },
  ],
]
const allowKnownElement = (element: { tagName: string }) => KNOWN_HTML_TAGS.has(element.tagName)

function isExternalUrl(url: string): boolean {
  return /^(?:https?:|data:|blob:|mailto:|tel:|codecity-media:|#)/i.test(url.trim())
}

function decodePath(path: string): string {
  try {
    return decodeURIComponent(path)
  } catch {
    return path
  }
}

function normalizePosixPath(parts: string[], leadingSlash: boolean): string {
  const stack: string[] = []
  for (const part of parts) {
    if (!part || part === ".") continue
    if (part === "..") {
      if (stack.length > 0 && stack[stack.length - 1] !== "..") stack.pop()
      else if (!leadingSlash) stack.push("..")
    } else {
      stack.push(part)
    }
  }
  return (leadingSlash ? "/" : "") + stack.join("/")
}

/** `/docs/logo.png` counts from the folder of the project when `filePath` tells which one that is. */
function resolveRelativeFsPath(baseFileAbs: string, rel: string, filePath?: string): string {
  const cleanRel = decodePath(rel.split(/[?#]/)[0])
  const normBase = baseFileAbs.replace(/\\/g, "/")
  const leadingSlash = normBase.startsWith("/")
  const baseParts = normBase.split("/").slice(0, -1)
  if (cleanRel.startsWith("/")) {
    const inProject = filePath && normBase.endsWith(`/${filePath}`)
    const root = inProject ? normBase.slice(0, -filePath.length) : "/"
    return normalizePosixPath([...root.split("/"), ...cleanRel.split("/")], leadingSlash)
  }
  return normalizePosixPath([...baseParts, ...cleanRel.split("/")], leadingSlash)
}

function resolveRelativeRepoPath(baseFileRel: string, rel: string): string {
  const cleanRel = decodePath(rel.split(/[?#]/)[0])
  if (cleanRel.startsWith("/")) {
    return normalizePosixPath(cleanRel.slice(1).split("/"), false)
  }
  const baseParts = baseFileRel.replace(/\\/g, "/").split("/").slice(0, -1)
  return normalizePosixPath([...baseParts, ...cleanRel.split("/")], false)
}

function resolveAssetUrl(
  rawUrl: string | undefined,
  opts: { absolutePath?: string; filePath?: string; repoUrl?: string }
): string | undefined {
  if (!rawUrl) return rawUrl
  const trimmed = rawUrl.trim()
  // The page of a picture on GitHub; the picture itself is at /raw/.
  if (/^https?:\/\/github\.com\/[^/]+\/[^/]+\/blob\//.test(trimmed)) return trimmed.replace("/blob/", "/raw/")
  if (!trimmed || isExternalUrl(trimmed)) return trimmed

  if (opts.absolutePath && isTauri()) {
    const resolved = resolveRelativeFsPath(opts.absolutePath, trimmed, opts.filePath)
    return mediaFileUrl(resolved)
  }

  if (opts.repoUrl && /^https?:\/\/(www\.)?github\.com\//.test(opts.repoUrl)) {
    const match = opts.repoUrl.replace(/\.git$/, "").match(/github\.com\/([^/]+\/[^/]+)/)
    if (match) {
      const rel = resolveRelativeRepoPath(opts.filePath ?? "", trimmed)
      return `https://raw.githubusercontent.com/${match[1]}/HEAD/${rel.split("/").map(encodeURIComponent).join("/")}`
    }
  }

  return trimmed
}

/** Every address of a `srcset`, which may list several sizes. */
function resolveSrcSet(srcSet: string, opts: Parameters<typeof resolveAssetUrl>[1]): string {
  if (srcSet.trim().startsWith("data:")) return srcSet
  return srcSet
    .split(/,\s+/)
    .map((candidate) => {
      const [url, ...size] = candidate.trim().split(/\s+/)
      return [resolveAssetUrl(url, opts), ...size].join(" ")
    })
    .join(", ")
}

/** Whether a picture made for one theme belongs in the other, by the ending GitHub gives such addresses. */
function isForOtherTheme(src: string | undefined, theme: "dark" | "light"): boolean {
  return src?.endsWith(theme === "dark" ? "#gh-light-mode-only" : "#gh-dark-mode-only") ?? false
}

function extractText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node)
  if (Array.isArray(node)) return node.map(extractText).join("")
  if (isValidElement<{ children?: ReactNode }>(node)) return extractText(node.props.children)
  return ""
}

function getMermaidBlockCode(children: ReactNode): string | null {
  const child = Array.isArray(children) ? children[0] : children
  if (!isValidElement<{ className?: string; children?: ReactNode }>(child)) return null
  const cls = child.props.className ?? ""
  if (!/\blanguage-(?:mermaid|mmd)\b/i.test(cls)) return null
  return extractText(child.props.children)
}

function getCodeBlockLang(children: ReactNode): string | null {
  const child = Array.isArray(children) ? children[0] : children
  if (!isValidElement<{ className?: string }>(child)) return null
  const match = /\blanguage-([a-z0-9_+#.-]+)/i.exec(child.props.className ?? "")
  return match ? match[1] : null
}

const ALERTS: Record<string, { label: string; color: string; icon: AppIconType }> = {
  note: { label: "Note", color: "text-(--sev-low)", icon: InfoIcon },
  tip: { label: "Tip", color: "text-(--sev-ok)", icon: InfoIcon },
  important: { label: "Important", color: "text-(--syn-keyword)", icon: InfoIcon },
  warning: { label: "Warning", color: "text-(--sev-med)", icon: TriangleAlertIcon },
  caution: { label: "Caution", color: "text-(--sev-high)", icon: TriangleAlertIcon },
}

function CodeBlock({ children }: { children: ReactNode }) {
  const [copied, setCopied] = useState(false)
  const lang = getCodeBlockLang(children)
  const raw = useMemo(() => extractText(children).replace(/\n$/, ""), [children])
  const isBoxDiagram = useMemo(() => /[┌┐└┘├┤┬┴┼─│═║╔╗╚╝╠╣╦╩╬╭╮╰╯]/.test(raw), [raw])
  const textHighlight = useSettings((s) => s.textHighlight)
  const highlighted = useMemo(
    () => (textHighlight && !isBoxDiagram && isPlainTextLang(lang) ? highlightPlainText(raw) : null),
    [textHighlight, isBoxDiagram, lang, raw],
  )

  const handleCopy = useCallback(() => {
    void navigator.clipboard.writeText(raw)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }, [raw])

  return (
    <div className="group glass-pane relative my-4 overflow-hidden rounded-[10px]">
      <div className="flex h-8 items-center justify-between pl-4 pr-1.5">
        <span className="text-[11.5px] text-(--muted)">{lang ?? "text"}</span>
        <Button
          variant="quiet"
          size="xs"
          onClick={handleCopy}
          aria-label="Copy code"
        >
          <AppIcon icon={copied ? CheckIcon : CopyIcon} className={copied ? "size-3 text-(--sev-ok)" : "size-3"} />
          <span>{copied ? "Copied" : "Copy"}</span>
        </Button>
      </div>
      <pre
        className={`cc-md-pre overflow-x-auto px-4 pt-1 pb-3.5 font-mono text-[13px] text-(--md-prose) ${
          isBoxDiagram ? "cc-md-pre-diagram leading-[1.25]" : "leading-[1.5]"
        }`}
      >
        {highlighted ? <code>{highlighted}</code> : children}
      </pre>
    </div>
  )
}

function alignClass(align?: string): string {
  if (align === "center") return "text-center"
  if (align === "right") return "text-right"
  return ""
}

/** Sizes HTML tables give their cells with attributes React has no types for. */
const cellOf = (props: object) => {
  const { width, vAlign } = props as { width?: string; vAlign?: "top" | "middle" | "bottom" }
  return { width, valign: vAlign }
}
const alignOf = (props: object) => ({ align: (props as { align?: "left" | "center" | "right" }).align })

function buildComponents(opts: {
  theme: "dark" | "light"
  absolutePath?: string
  filePath?: string
  repoUrl?: string
  onOpenRelativeFile?: (relativePath: string) => void
}): Components {
  return {
    div: ({ children, node: _node, ...props }) => {
      const align = (props as { align?: string }).align
      return (
        <div {...props} className={cx(props.className, alignClass(align))}>
          {children}
        </div>
      )
    },
    h1: ({ children, ...props }) => {
      const align = (props as { align?: string }).align
      return (
        <h1
          id={props.id}
          className={`mt-5 mb-3 border-b border-separator-border pb-1.5 text-[1.4rem] leading-[1.25] font-semibold tracking-[-0.02em] text-(--md-heading) first:mt-0 ${alignClass(align)}`}
        >
          {children}
        </h1>
      )
    },
    h2: ({ children, className, ...props }) => {
      // The title of the footnotes is for screen readers only.
      if (className?.includes("sr-only")) return <h2 id={props.id} className="sr-only">{children}</h2>
      const align = (props as { align?: string }).align
      return (
        <h2
          id={props.id}
          className={`mt-6 mb-2.5 border-b border-separator-border pb-1 text-[1.15rem] leading-[1.28] font-semibold tracking-[-0.015em] text-(--md-heading) ${alignClass(align)}`}
        >
          {children}
        </h2>
      )
    },
    h3: ({ children, ...props }) => {
      const align = (props as { align?: string }).align
      return (
        <h3
          id={props.id}
          className={`mt-5 mb-2 text-[0.98rem] leading-[1.32] font-semibold tracking-[-0.01em] text-(--md-heading) ${alignClass(align)}`}
        >
          {children}
        </h3>
      )
    },
    h4: ({ children, id, ...props }) => (
      <h4 id={id} {...alignOf(props)} className="mt-4 mb-1.5 text-[0.875rem] leading-[1.35] font-semibold text-(--md-heading)">
        {children}
      </h4>
    ),
    h5: ({ children, id, ...props }) => (
      <h5 id={id} {...alignOf(props)} className="mt-3.5 mb-1 text-[0.8125rem] leading-[1.4] font-semibold text-(--md-heading)">
        {children}
      </h5>
    ),
    h6: ({ children, id, ...props }) => (
      <h6 id={id} {...alignOf(props)} className="mt-3.5 mb-1 text-[0.78rem] leading-[1.4] font-semibold text-text-secondary">
        {children}
      </h6>
    ),
    p: ({ children, ...props }) => {
      const align = (props as { align?: string }).align
      return (
        <p className={`mb-3 text-[0.84375rem] leading-[1.62] text-(--md-prose) ${alignClass(align)}`}>
          {children}
        </p>
      )
    },
    a: ({ href, children, id, ...props }) => {
      const name = (props as { name?: string }).name
      // Only a place to jump to.
      if (href === undefined) return <a id={id} {...{ name }}>{children}</a>
      if (href.startsWith("#")) {
        return (
          <a
            id={id}
            href={href}
            onClick={(e) => {
              e.preventDefault()
              const article = e.currentTarget.closest("article")
              if (article) findAnchor(article, href)?.scrollIntoView({ block: "start" })
            }}
            className="text-(--md-link) no-underline hover:underline underline-offset-[3px]"
          >
            {children}
          </a>
        )
      }
      const isRel = href && !isExternalUrl(href)
      if (isRel && opts.onOpenRelativeFile) {
        const target = resolveRelativeRepoPath(opts.filePath ?? "", href)
        return (
          <a
            href={href}
            onClick={(e) => {
              e.preventDefault()
              opts.onOpenRelativeFile?.(target)
            }}
            className="text-(--md-link) no-underline hover:underline underline-offset-[3px]"
          >
            {children}
          </a>
        )
      }
      return (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="text-(--md-link) no-underline hover:underline underline-offset-[3px]"
        >
          {children}
        </a>
      )
    },
    ul: ({ children, className }) => {
      const isTaskList = className?.includes("contains-task-list")
      return (
        <ul
          className={
            isTaskList
              ? "mb-3 list-none space-y-1 pl-1 text-[0.84375rem] leading-[1.6] text-(--md-prose)"
              : "mb-3 list-disc space-y-1 pl-5 text-[0.84375rem] leading-[1.6] text-(--md-prose) marker:text-text-tertiary"
          }
        >
          {children}
        </ul>
      )
    },
    ol: ({ children, start }) => (
      <ol start={start} className="mb-3 list-decimal space-y-1 pl-5 text-[0.84375rem] leading-[1.6] text-(--md-prose) tabular-nums marker:text-text-tertiary">
        {children}
      </ol>
    ),
    li: ({ children, className, id }) => {
      const isTask = className?.includes("task-list-item")
      return (
        <li id={id} className={isTask ? "list-none text-(--md-prose)" : "text-(--md-prose)"}>
          {children}
        </li>
      )
    },
    blockquote: ({ children, ...props }) => {
      const alert = ALERTS[(props as { "data-alert"?: string })["data-alert"] ?? ""]
      if (alert) {
        return (
          <div className="glass-pane my-4 rounded-[10px] px-4 pt-3 pb-1">
            <div className={`mb-1.5 flex items-center gap-1.5 text-[12.5px] font-semibold ${alert.color}`}>
              <AppIcon icon={alert.icon} className="size-3.5" />
              <span>{alert.label}</span>
            </div>
            {children}
          </div>
        )
      }
      return (
        <blockquote className="my-3 border-l-2 border-border-button-default pl-3.5 text-[0.84375rem] leading-[1.6] text-text-secondary [&>p:last-child]:mb-0">
          {children}
        </blockquote>
      )
    },
    hr: () => <hr className="my-6 h-[2px] border-0 bg-separator-border" />,
    strong: ({ children }) => <strong className="font-semibold text-(--md-heading)">{children}</strong>,
    em: ({ children }) => <em className="italic">{children}</em>,
    del: ({ children }) => <del className="text-text-tertiary line-through">{children}</del>,
    kbd: ({ children }) => (
      <kbd className="glass rounded-[5px] px-1.5 py-0.5 font-mono text-[0.8em] text-text-primary">
        {children}
      </kbd>
    ),
    mark: ({ children }) => (
      <mark className="rounded-[4px] bg-[color-mix(in_srgb,var(--syn-type)_22%,transparent)] px-1 text-(--md-heading)">
        {children}
      </mark>
    ),
    code: ({ className, children }) => {
      const isBlock =
        Boolean(className?.includes("language-")) ||
        Boolean(className?.includes("hljs")) ||
        (typeof children === "string" && children.includes("\n"))
      if (isBlock) {
        return <code className={className}>{children}</code>
      }
      return (
        <code className="rounded-[5px] bg-(--md-code-bg) px-[0.38em] py-[0.14em] font-mono text-[0.85em] text-(--md-code-fg)">
          {children}
        </code>
      )
    },
    pre: ({ children }) => {
      const mermaidCode = getMermaidBlockCode(children)
      if (mermaidCode !== null) {
        return <MermaidDiagram code={mermaidCode} variant="inline" />
      }
      return <CodeBlock>{children}</CodeBlock>
    },
    table: ({ children }) => (
      <div className="my-3.5 overflow-x-auto border-y border-separator-border">
        <table className="w-full border-collapse text-[12.5px] tabular-nums">{children}</table>
      </div>
    ),
    thead: ({ children }) => <thead>{children}</thead>,
    tr: ({ children }) => (
      <tr className="border-b border-separator-border last:border-b-0">
        {children}
      </tr>
    ),
    th: ({ children, style, colSpan, rowSpan, ...props }) => (
      <th style={style} colSpan={colSpan} rowSpan={rowSpan} {...cellOf(props)} className="px-3 py-1.5 text-left text-[12px] font-semibold text-(--md-heading) first:pl-0">
        {children}
      </th>
    ),
    td: ({ children, style, colSpan, rowSpan, ...props }) => (
      <td style={style} colSpan={colSpan} rowSpan={rowSpan} {...cellOf(props)} className="px-3 py-1.5 text-[12.5px] leading-[1.5] text-(--md-prose) first:pl-0">
        {children}
      </td>
    ),
    picture: ({ children }) => <picture className="inline-block max-w-full">{children}</picture>,
    source: ({ srcSet, media, node: _node, ...props }) => {
      // The app has a theme of its own, which need not be the one of the system.
      const wanted = /prefers-color-scheme:\s*(dark|light)/i.exec(media ?? "")?.[1].toLowerCase()
      if (wanted && wanted !== opts.theme) return null
      const resolved = typeof srcSet === "string" ? resolveSrcSet(srcSet, opts) : srcSet
      return <source {...props} media={wanted ? undefined : media} srcSet={resolved} />
    },
    img: ({ src, alt, width, height, style, node: _node, ...props }) => {
      if (typeof src === "string" && isForOtherTheme(src, opts.theme)) return null
      const resolvedSrc = typeof src === "string" ? resolveAssetUrl(src, opts) : undefined
      const toLen = (v: string | number | undefined) => {
        if (v === undefined || v === null || v === "") return undefined
        if (typeof v === "number") return `${v}px`
        return /^\d+(?:\.\d+)?$/.test(v.trim()) ? `${v.trim()}px` : v
      }
      const w = toLen(width)
      const h = toLen(height)
      const sizeStyle =
        w || h
          ? {
              ...style,
              ...(w ? { width: w } : { width: "auto" }),
              ...(h ? { height: h } : { height: "auto" }),
            }
          : style
      return (
        <img
          {...props}
          src={resolvedSrc}
          alt={alt ?? ""}
          width={width}
          height={height}
          style={sizeStyle}
          loading="lazy"
          className="cc-gh-img"
        />
      )
    },
    input: ({ checked, node: _node, ...props }) => {
      if (props.type === "checkbox") {
        return <input type="checkbox" checked={checked} readOnly className="mr-2 align-middle accent-(--cream)" />
      }
      return <input {...props} />
    },
    details: ({ children, open }) => {
      const isSummary = (child: ReactNode) =>
        isValidElement<{ node?: HtmlElement }>(child) && child.props.node?.tagName === "summary"
      const parts = Children.toArray(children)
      return (
        <details open={open} className="glass-pane my-4 overflow-hidden rounded-[10px]">
          {parts.filter(isSummary)}
          <div className="px-3.5 pt-1 pb-1">{parts.filter((part) => !isSummary(part))}</div>
        </details>
      )
    },
    summary: ({ children }) => (
      <summary className="cursor-pointer px-3.5 py-2 text-[13.5px] font-medium text-(--md-heading) transition-colors hover:bg-(--hover) [&>*]:m-0 [&>*]:inline [&>*]:border-0 [&>*]:p-0">
        {children}
      </summary>
    ),
  }
}

/** Quiet banner asking whether to make Agentcity the OS default for `.md` files. */
function DefaultMarkdownPrompt() {
  const [state, setState] = useState<"hidden" | "prompt" | "saving" | "done">("hidden")
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!isTauri()) return
    try {
      if (localStorage.getItem(MD_DEFAULT_PROMPT_KEY) === "dismissed") return
    } catch {
      // Ignore storage errors
    }
    let live = true
    getMarkdownDefaultStatus()
      .then((status) => {
        if (live && status.supported && !status.isDefault) {
          setState("prompt")
        }
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [])

  if (state === "hidden") return null

  const dismiss = () => {
    try {
      localStorage.setItem(MD_DEFAULT_PROMPT_KEY, "dismissed")
    } catch {
      // Ignore storage errors
    }
    setState("hidden")
  }

  const makeDefault = async () => {
    setState("saving")
    setError(null)
    try {
      await setDefaultMarkdownApp()
      setState("done")
      setTimeout(() => setState("hidden"), 2500)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e))
      setState("prompt")
    }
  }

  if (state === "done") {
    return (
      <p role="status" className="glass-pane mb-6 rounded-[10px] px-4 py-3 text-[13px] text-text-primary">
        Agentcity is now your default app for Markdown files.
      </p>
    )
  }

  return (
    <div className="glass-pane mb-6 rounded-[10px] px-4 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-[13px] text-(--md-prose)">
          Open <span className="font-medium text-(--md-heading)">.md</span> files with Agentcity by default?
        </span>
        <div className="flex items-center gap-2">
          <Button size="xs" disabled={state === "saving"} onClick={() => void makeDefault()}>
            {state === "saving" ? "Setting…" : "Make default"}
          </Button>
          <Button size="xs" variant="quiet" disabled={state === "saving"} onClick={dismiss}>
            No, thanks
          </Button>
        </div>
      </div>
      {error && (
        <div className="mt-2 flex items-center gap-1.5 text-[12px] text-text-error-primary">
          <AppIcon icon={TriangleAlertIcon} className="size-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}
    </div>
  )
}

/** GitHub-flavored Markdown/MDX preview, safely sanitized and asset-resolved. */
export function MarkdownPreview({
  source,
  mdx = false,
  compact = false,
  filePath,
  absolutePath,
  repoUrl,
  onOpenRelativeFile,
}: {
  source: string
  mdx?: boolean
  compact?: boolean
  filePath?: string
  absolutePath?: string
  repoUrl?: string
  onOpenRelativeFile?: (relativePath: string) => void
}) {
  const theme = useResolvedTheme()
  const { entries: frontmatter, body } = useMemo(() => extractFrontmatter(source), [source])
  const [forceFull, setForceFull] = useState(false)
  useEffect(() => {
    setForceFull(false)
  }, [filePath])
  const previewMode = useMemo(() => getMarkdownPreviewMode(body), [body])
  const effectiveBody = previewMode.tier === "capped" && !forceFull ? previewMode.previewText : body
  const prepared = useMemo(
    () => prepareMarkdownPreview(effectiveBody, mdx ? "mdx" : "markdown"),
    [effectiveBody, mdx]
  )
  const rehypePlugins = useMemo(
    () =>
      previewMode.tier === "full" || (previewMode.tier === "no-highlight" && forceFull)
        ? REHYPE_PLUGINS
        : REHYPE_PLUGINS_NO_HIGHLIGHT,
    [previewMode.tier, forceFull]
  )
  const components = useMemo(
    () => buildComponents({ theme, absolutePath, filePath, repoUrl, onOpenRelativeFile }),
    [theme, absolutePath, filePath, repoUrl, onOpenRelativeFile]
  )

  return (
    <article
      className={
        compact
          ? "cc-github-md cc-agent-md min-w-0 font-sans text-[12.5px] leading-[1.58] text-text-primary"
          : "cc-github-md mx-auto max-w-[780px] px-7 py-6 font-sans"
      }
    >
      {!compact && <DefaultMarkdownPrompt />}
      {!compact && frontmatter.length > 0 && <FrontmatterCard entries={frontmatter} />}
      {!compact && mdx && (
        <p className="mb-5 text-[12.5px] text-(--muted)">
          Imports, exports and custom components are shown as code.
        </p>
      )}
      {!compact && previewMode.tier === "no-highlight" && !forceFull && (
        <div className="mb-4 flex items-center justify-between gap-2 text-[12.5px] text-(--muted)">
          <span className="tabular-nums">
            Highlighting is off: this file is {Math.round(previewMode.byteLength / 1024).toLocaleString()} KB.
          </span>
          <Button variant="quiet" size="xs" onClick={() => setForceFull(true)}>
            Turn on
          </Button>
        </div>
      )}
      {!compact && previewMode.tier === "capped" && !forceFull && (
        <div className="mb-4 flex items-center justify-between gap-2 text-[12.5px] text-(--muted)">
          <span className="tabular-nums">
            The first {Math.round((previewMode.byteLength - previewMode.truncatedBytes) / 1024).toLocaleString()} KB of{" "}
            {Math.round(previewMode.byteLength / 1024).toLocaleString()} KB, without highlighting.
          </span>
          <Button variant="quiet" size="xs" onClick={() => setForceFull(true)}>
            Show all
          </Button>
        </div>
      )}
      <ReactMarkdown
        remarkPlugins={REMARK_PLUGINS}
        rehypePlugins={rehypePlugins}
        remarkRehypeOptions={REMARK_REHYPE_OPTIONS}
        unwrapDisallowed
        allowElement={allowKnownElement}
        components={components}
      >
        {prepared}
      </ReactMarkdown>
    </article>
  )
}
