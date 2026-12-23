// What GitHub does to a README beyond Markdown itself: alerts, emoji names, heading anchors, math.
import { nameToEmoji } from "gemoji"
import type { Element as HtmlElement, Root as HtmlRoot, RootContent as HtmlContent } from "hast"
import type { Blockquote, Nodes, Root } from "mdast"
import type {} from "remark-math"

const ALERT = /^\[!(note|tip|important|warning|caution)\][ \t]*\n?/i
/** Prefix the sanitizer puts on every id, so a README cannot take one the app uses. */
const ID_PREFIX = "user-content-"

/** `## Hello, World!` is linked to as `#hello-world`. */
export function headingSlug(text: string): string {
  return text.trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, "").replace(/ /g, "-")
}

/** The element a `#link` in `article` points to. */
export function findAnchor(article: Element, hash: string): Element | null {
  let name = hash.replace(/^#/, "")
  try {
    name = decodeURIComponent(name)
  } catch {
    // Not encoded after all.
  }
  for (const id of [name, name.toLowerCase()]) {
    const found = article.querySelector(`[id="${CSS.escape(ID_PREFIX + id)}"], [name="${CSS.escape(ID_PREFIX + id)}"]`)
    if (found) return found
  }
  return null
}

function markAlert(quote: Blockquote): void {
  const paragraph = quote.children[0]
  const text = paragraph?.type === "paragraph" ? paragraph.children[0] : undefined
  const match = text?.type === "text" ? ALERT.exec(text.value) : null
  if (!match || paragraph?.type !== "paragraph" || text?.type !== "text") return
  text.value = text.value.slice(match[0].length)
  if (!text.value) {
    paragraph.children.shift()
    if (paragraph.children[0]?.type === "break") paragraph.children.shift()
    if (paragraph.children.length === 0) quote.children.shift()
  }
  quote.data = { ...quote.data, hProperties: { dataAlert: match[1].toLowerCase() } }
}

/** Works on the Markdown before it becomes HTML. */
export function remarkGithub() {
  return (tree: Root, file: { toString(): string }) => {
    const source = file.toString()
    const visit = (node: Nodes): void => {
      if (node.type === "blockquote") markAlert(node)
      // ```js {1,3}, ```js:app.js, ```{python} and ```Bash all name a language.
      if (node.type === "code" && node.lang) {
        node.lang = /[a-z][\w+#.-]*/i.exec(node.lang)?.[0].toLowerCase() ?? null
      }
      if (!("children" in node)) return
      node.children.forEach((child, i) => {
        visit(child)
        if (child.type !== "inlineMath") return
        // "$5 and $10" is about money: math has no space inside its dollars and no digit after them.
        const start = child.position?.start.offset ?? 0
        const end = child.position?.end.offset ?? 0
        const written = source.slice(start, end)
        if (/^\$\s|\s\$$/.test(written) || /[\w$]/.test(source[end] ?? "") || /[\w$]/.test(source[start - 1] ?? "")) {
          node.children[i] = { type: "text", value: written }
        }
      })
    }
    visit(tree)
  }
}

function textOf(node: HtmlContent): string {
  if (node.type === "text") return node.value
  return "children" in node ? node.children.map(textOf).join("") : ""
}

/** Works on the HTML, whether it came from Markdown or was written as tags. */
export function rehypeGithub() {
  return (tree: HtmlRoot) => {
    const used = new Map<string, number>()
    const visit = (node: HtmlRoot | HtmlElement): void => {
      for (const child of node.children) {
        if (child.type === "text") {
          child.value = child.value.replace(/:([a-z0-9_+-]+):/g, (written, name: string) =>
            Object.hasOwn(nameToEmoji, name) ? nameToEmoji[name] : written,
          )
        }
        if (child.type !== "element" || child.tagName === "code" || child.tagName === "pre") continue
        if (/^h[1-6]$/.test(child.tagName) && !child.properties.id) {
          // Before the names of emoji turn into emoji: GitHub keeps the names in the link.
          const slug = headingSlug(textOf(child))
          const count = used.get(slug) ?? 0
          used.set(slug, count + 1)
          child.properties.id = ID_PREFIX + (count ? `${slug}-${count}` : slug)
        }
        visit(child)
      }
    }
    visit(tree)
  }
}
