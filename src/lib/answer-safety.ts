import { fromMarkdown } from "mdast-util-from-markdown"

/**
 * The code Cody reads can hold text that tells it what to write. A picture or a drawing in its
 * answer that loads from the web could then carry a piece of that code to somebody else's server
 * without a click. So answers show links, which a person has to click, and no web pictures.
 */

interface MarkdownNode {
  type: string
  alt?: string | null
  position?: { start: { offset?: number }; end: { offset?: number } }
  children?: MarkdownNode[]
}

function pictures(node: MarkdownNode): MarkdownNode[] {
  if (node.type === "image" || node.type === "imageReference") return [node]
  return (node.children ?? []).flatMap(pictures)
}

/** Markdown with its description in place of each picture. Code keeps its text. */
export function withoutPictures(markdown: string): string {
  let text = markdown
  // What is left after a round can read as a picture again
  while (text.includes("![")) {
    const found = pictures(fromMarkdown(text) as MarkdownNode)
    if (found.length === 0) break
    for (const { alt, position } of found.reverse()) {
      text = text.slice(0, position?.start.offset) + (alt ?? "").replaceAll("![", "[") + text.slice(position?.end.offset)
    }
  }
  return text
}

const PICTURE = /^(src|.*Src|srcSet)$/

/** Components that show their text as it is, or check it themselves. */
export const SHOWS_SOURCE = new Set(["CodeBlock", "CodeCityMermaid", "CodeCityJsonView"])

/** The values of an answer's component without addresses of pictures. */
export function safeProps<T>(value: T): T {
  if (typeof value === "string") return withoutPictures(value) as T
  if (Array.isArray(value)) return value.map(safeProps) as T
  if (value === null || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) return value
  if ("typeName" in value && SHOWS_SOURCE.has(String(value.typeName))) return value
  return Object.fromEntries(
    Object.entries(value).map(([key, part]) => {
      if (PICTURE.test(key) && typeof part === "string") return [key, part.startsWith("data:image/") ? part : ""]
      return [key, safeProps(part)]
    }),
  ) as T
}

/** Mermaid can load pictures, styles and settings from the text of a diagram; an answer needs none of them. */
export const loadsFromWeb = (diagram: string) => /@\{|%%\{|url\s*\(|@import|<\s*img|\\[0-9a-f]/i.test(diagram)
