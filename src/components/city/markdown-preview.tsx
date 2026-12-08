"use client"

import { isValidElement, useCallback, useEffect, useMemo, useState, type ReactNode } from "react"
import ReactMarkdown, { type Components } from "react-markdown"
import remarkGfm from "remark-gfm"
import rehypeRaw from "rehype-raw"
import rehypeSanitize from "rehype-sanitize"
import { Button } from "@codecity/ui/components/button"
import { CheckIcon, CopyIcon, TriangleAlertIcon, XIcon } from "@/components/ui/icons"
import { AppIcon } from "@/components/ui/app-icon"
import { getMarkdownDefaultStatus, setDefaultMarkdownApp } from "@/lib/opened-files"
import { isTauri } from "@/lib/tauri"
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

const REMARK_PLUGINS = [remarkGfm]
// Raw HTML in a README is parsed, then sanitized with GitHub's rules
// (no iframes, scripts, event handlers or styles), so a repo can't
// run code inside the app.
const REHYPE_PLUGINS = [rehypeRaw, rehypeSanitize]
const allowKnownElement = (element: { tagName: string }) => KNOWN_HTML_TAGS.has(element.tagName)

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
  const match = /\blanguage-([a-z0-9_+-]+)\b/i.exec(child.props.className ?? "")
  return match ? match[1] : null
}

function CodeBlock({ children }: { children: ReactNode }) {
  const [copied, setCopied] = useState(false)
  const lang = getCodeBlockLang(children)
  const raw = useMemo(() => extractText(children).replace(/\n$/, ""), [children])

  const handleCopy = useCallback(() => {
    void navigator.clipboard.writeText(raw)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }, [raw])

  return (
    <div className="group relative my-6 overflow-hidden rounded-[10px] border border-(--border-pixel) bg-(--bg-deep)">
      <div className="flex h-8.5 items-center justify-between border-b border-(--border-pixel) bg-[linear-gradient(180deg,var(--bg-card),var(--bg-deep))] px-3.5">
        <span className="font-mono text-[11px] font-medium text-(--muted)">{lang ?? "text"}</span>
        <button
          type="button"
          onClick={handleCopy}
          aria-label="Copy code"
          className="flex h-6 items-center gap-1 rounded-[6px] px-2 text-[11px] text-(--muted) transition-colors hover:bg-(--bg-raised) hover:text-(--cream)"
        >
          <AppIcon icon={copied ? CheckIcon : CopyIcon} className="size-3" />
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>
      <pre className="cc-md-pre overflow-x-auto px-4 py-3.5 font-mono text-[13px] leading-[1.68] text-(--md-prose)">
        {children}
      </pre>
    </div>
  )
}

const COMPONENTS: Components = {
  h1: ({ children }) => (
    <h1 className="mb-7 border-b border-(--border-pixel) pb-3.5 font-[family-name:var(--font-display)] text-[1.875rem] leading-[1.22] font-semibold tracking-[-0.02em] text-(--md-heading) [text-wrap:balance]">
      {children}
    </h1>
  ),
  h2: ({ children }) => (
    <h2 className="mt-11 mb-4 border-b border-(--border-pixel) pb-2 font-[family-name:var(--font-display)] text-[1.375rem] leading-[1.28] font-semibold tracking-[-0.018em] text-(--md-heading) [text-wrap:balance]">
      {children}
    </h2>
  ),
  h3: ({ children }) => (
    <h3 className="mt-8 mb-2.5 font-[family-name:var(--font-display)] text-[1.125rem] leading-[1.35] font-semibold tracking-[-0.012em] text-(--md-heading) [text-wrap:balance]">
      {children}
    </h3>
  ),
  h4: ({ children }) => (
    <h4 className="mt-6 mb-2 font-[family-name:var(--font-display)] text-[0.95rem] leading-[1.4] font-semibold text-(--warm)">
      {children}
    </h4>
  ),
  p: ({ children }) => (
    <p className="mb-4 text-[1rem] leading-[1.76] text-(--md-prose) [text-wrap:pretty]">
      {children}
    </p>
  ),
  a: ({ href, children }) => (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="text-(--md-link) underline decoration-[color-mix(in_srgb,var(--md-link)_40%,transparent)] underline-offset-[3px] transition-colors hover:decoration-(--md-link)"
    >
      {children}
    </a>
  ),
  ul: ({ children }) => (
    <ul className="mb-5 list-disc space-y-2.5 pl-5.5 text-[1rem] leading-[1.74] text-(--md-prose) marker:text-(--dim)">
      {children}
    </ul>
  ),
  ol: ({ children }) => (
    <ol className="mb-5 list-decimal space-y-2.5 pl-5.5 text-[1rem] leading-[1.74] text-(--md-prose) tabular-nums marker:font-medium marker:text-(--muted)">
      {children}
    </ol>
  ),
  li: ({ children }) => <li className="pl-1 text-(--md-prose)">{children}</li>,
  blockquote: ({ children }) => (
    <blockquote className="my-5 rounded-[8px] border border-(--border-pixel) border-l-[3px] border-l-(--md-quote-border) bg-[color-mix(in_srgb,var(--bg-card)_45%,transparent)] px-4 py-3 text-[0.9375rem] leading-[1.68] text-(--cream-dark) [&>p]:text-[0.9375rem] [&>p]:leading-[1.68] [&>p:last-child]:mb-0">
      {children}
    </blockquote>
  ),
  hr: () => (
    <hr
      className="my-9 h-px border-0"
      style={{
        background: "linear-gradient(90deg, transparent, var(--border-light) 25%, var(--border-light) 75%, transparent)",
      }}
    />
  ),
  strong: ({ children }) => <strong className="font-semibold text-(--md-heading)">{children}</strong>,
  em: ({ children }) => <em className="italic text-(--warm)">{children}</em>,
  del: ({ children }) => <del className="text-(--muted) line-through">{children}</del>,
  kbd: ({ children }) => (
    <kbd className="rounded-[5px] border border-(--border-light) bg-[linear-gradient(180deg,var(--bg-raised),var(--bg-card))] px-1.5 py-0.5 font-mono text-[0.8em] text-(--cream) shadow-[0_1px_0_var(--border-pixel)]">
      {children}
    </kbd>
  ),
  mark: ({ children }) => (
    <mark className="rounded-[4px] bg-[color-mix(in_srgb,var(--syn-type)_22%,transparent)] px-1 text-(--md-heading)">
      {children}
    </mark>
  ),
  code: ({ className, children }) => {
    const isBlock = Boolean(className?.includes("language-")) || (typeof children === "string" && children.includes("\n"))
    if (isBlock) {
      return <code className={className}>{children}</code>
    }
    return (
      <code className="rounded-[5px] bg-(--md-code-bg) px-[0.38em] py-[0.12em] font-mono text-[0.84em] text-(--md-code-fg)">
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
    <div className="my-6 overflow-x-auto rounded-[10px] border border-(--border-pixel)">
      <table className="w-full border-collapse text-[14px] tabular-nums">{children}</table>
    </div>
  ),
  thead: ({ children }) => (
    <thead className="bg-[linear-gradient(180deg,var(--bg-raised),var(--bg-card))]">{children}</thead>
  ),
  tr: ({ children }) => (
    <tr className="border-b border-(--border-pixel) transition-colors last:border-b-0 hover:bg-[color-mix(in_srgb,var(--bg-card)_50%,transparent)]">
      {children}
    </tr>
  ),
  th: ({ children }) => (
    <th className="border-r border-(--border-pixel) px-4 py-2.5 text-left text-[12.5px] font-semibold text-(--md-heading) last:border-r-0">
      {children}
    </th>
  ),
  td: ({ children }) => (
    <td className="border-r border-(--border-pixel) px-4 py-2.5 text-[14px] leading-[1.6] text-(--md-prose) last:border-r-0">
      {children}
    </td>
  ),
  img: ({ src, alt }) => (
    <img src={src} alt={alt ?? ""} className="my-5 max-w-full rounded-[10px] border border-(--border-pixel)" />
  ),
  input: ({ checked, ...props }) => {
    if (props.type === "checkbox") {
      return <input type="checkbox" checked={checked} readOnly className="mr-2 accent-(--accent)" />
    }
    return <input {...props} />
  },
  details: ({ children }) => (
    <details className="my-5 overflow-hidden rounded-[10px] border border-(--border-pixel) bg-(--bg-deep)">
      {children}
    </details>
  ),
  summary: ({ children }) => (
    <summary className="cursor-pointer bg-(--bg-card) px-4 py-2.5 text-[14px] font-medium text-(--md-heading) transition-colors hover:bg-(--bg-raised)">
      {children}
    </summary>
  ),
}

/** Quiet banner asking whether to make CodeCity the OS default for `.md` files. */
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
      <div className="mb-7 flex items-center gap-2 rounded-[10px] border border-[color-mix(in_srgb,var(--sev-ok)_30%,var(--border-pixel))] bg-[color-mix(in_srgb,var(--sev-ok)_8%,var(--bg-card))] px-4 py-2.5 text-[13px] text-(--cream)">
        <AppIcon icon={CheckIcon} className="size-4 shrink-0 text-(--sev-ok)" />
        <span>CodeCity is now your default app for Markdown files.</span>
      </div>
    )
  }

  return (
    <div className="mb-7 rounded-[10px] border border-(--border-pixel) bg-(--bg-card) px-4 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-[13px] text-(--md-prose)">
          Open <span className="font-mono text-(--md-heading)">.md</span> files with CodeCity by default?
        </span>
        <div className="flex items-center gap-2">
          <Button size="xs" disabled={state === "saving"} onClick={() => void makeDefault()}>
            {state === "saving" ? "Setting…" : "Make default"}
          </Button>
          <Button size="xs" variant="ghost" disabled={state === "saving"} onClick={dismiss}>
            No, thanks
          </Button>
          <button
            type="button"
            aria-label="Dismiss"
            onClick={dismiss}
            className="flex size-6 items-center justify-center rounded-[6px] text-(--muted) transition-colors hover:bg-(--bg-raised) hover:text-(--cream)"
          >
            <AppIcon icon={XIcon} className="size-3.5" />
          </button>
        </div>
      </div>
      {error && (
        <div className="mt-2 flex items-center gap-1.5 text-[12px] text-(--accent)">
          <AppIcon icon={TriangleAlertIcon} className="size-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}
    </div>
  )
}

/** Rendered Markdown/MDX, sanitized (see the rehype plugins). */
export function MarkdownPreview({
  source,
  mdx = false,
  compact = false,
}: {
  source: string
  mdx?: boolean
  compact?: boolean
}) {
  const prepared = useMemo(() => prepareMarkdownPreview(source, mdx ? "mdx" : "markdown"), [source, mdx])
  return (
    <article
      className={
        compact
          ? "cc-agent-md min-w-0 font-sans text-[13px] leading-[1.6] text-(--cream)"
          : "mx-auto max-w-[720px] px-10 py-10 font-[family-name:var(--font-reading)]"
      }
    >
      {!compact && <DefaultMarkdownPrompt />}
      {!compact && mdx && (
        <div className="mb-6 rounded-[8px] border border-(--border-pixel) bg-(--bg-card) px-3.5 py-2 text-[12.5px] text-(--muted)">
          MDX preview shows imports, exports and custom components as inline code.
        </div>
      )}
      <ReactMarkdown
        remarkPlugins={REMARK_PLUGINS}
        rehypePlugins={REHYPE_PLUGINS}
        unwrapDisallowed
        allowElement={allowKnownElement}
        components={COMPONENTS}
      >
        {prepared}
      </ReactMarkdown>
    </article>
  )
}
