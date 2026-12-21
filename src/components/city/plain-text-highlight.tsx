import type { ReactNode } from "react"

/**
 * Light highlighting for untyped text blocks (```text, ```txt or no language).
 * It marks structure people write by hand: heading lines, list markers, the
 * "Label:" at the start of a bullet, numbers, quotes, arrows and [1, 2] citations.
 * Prose stays in the normal text color, so the block still reads as text.
 */

const HEADING_PREFIX = /^(part|phase|step|stage|chapter|section|module|week|day|appendix)\s+[\w.-]+\s*[:.)-]/i
const BULLET = /^(\s*)([-*•+]|\d+[.)]|[a-z][.)])(\s+)/i
/** Text up to the first ": " that reads like a label, not a sentence. */
const LABEL = /^([^:.!?]{1,64}?):(\s|$)/

const INLINE =
  /(\[\d+(?:\s*[,–-]\s*\d+)*\])|("[^"\n]{1,200}"|“[^”\n]{1,200}”)|(->|=>|→|<-|←)|(\b\d+(?:[.,]\d+)*(?:\s?[-–]\s?\d+(?:[.,]\d+)*)?%?(?:[kKmMbB]\b)?)/g

function isHeading(line: string): boolean {
  const t = line.trim()
  if (!t || t.length > 100) return false
  if (HEADING_PREFIX.test(t)) return true
  if (/^#{1,6}\s/.test(t)) return true
  // ALL CAPS lines with at least a few letters: "RELEASE CHECKLIST"
  const letters = t.replace(/[^A-Za-z]/g, "")
  return letters.length >= 4 && letters === letters.toUpperCase() && !/^[-*•]/.test(t)
}

function inline(text: string, keyBase: string): ReactNode[] {
  const out: ReactNode[] = []
  let last = 0
  let i = 0
  for (const m of text.matchAll(INLINE)) {
    const start = m.index ?? 0
    if (start > last) out.push(text.slice(last, start))
    const [whole, cite, quote, arrow, num] = m
    const cls = cite
      ? "text-(--syn-comment)"
      : quote
        ? "text-(--syn-string)"
        : arrow
          ? "text-(--syn-keyword)"
          : num
            ? "text-(--syn-number)"
            : ""
    out.push(
      <span key={`${keyBase}-${i++}`} className={cls}>
        {whole}
      </span>,
    )
    last = start + whole.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

function highlightLine(line: string, key: string): ReactNode {
  if (isHeading(line)) {
    return (
      <span key={key} className="font-semibold text-(--md-heading)">
        {line}
      </span>
    )
  }
  const parts: ReactNode[] = []
  let rest = line
  const bullet = BULLET.exec(rest)
  if (bullet) {
    parts.push(bullet[1])
    parts.push(
      <span key={`${key}-b`} className="text-(--syn-comment)">
        {bullet[2]}
      </span>,
    )
    parts.push(bullet[3])
    rest = rest.slice(bullet[0].length)
  }
  const label = bullet ? LABEL.exec(rest) : null
  if (label) {
    parts.push(
      <span key={`${key}-l`} className="text-(--syn-function)">
        {label[1]}
      </span>,
    )
    parts.push(":")
    rest = rest.slice(label[1].length + 1)
  }
  parts.push(...inline(rest, key))
  return <span key={key}>{parts}</span>
}

export function highlightPlainText(text: string): ReactNode[] {
  const lines = text.split("\n")
  const out: ReactNode[] = []
  lines.forEach((line, i) => {
    out.push(highlightLine(line, `l${i}`))
    if (i < lines.length - 1) out.push("\n")
  })
  return out
}

const PLAIN_LANGS = new Set(["text", "txt", "plaintext", "plain", "none"])

export function isPlainTextLang(lang: string | null): boolean {
  return lang === null || PLAIN_LANGS.has(lang.toLowerCase())
}
