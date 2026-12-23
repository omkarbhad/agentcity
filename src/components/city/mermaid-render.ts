import { UI_FONT } from "@/lib/theme"
import type { Size } from "@/lib/use-zoom-pan"

/**
 * Turns Mermaid text into a safe SVG in the colours of the app. Nodes get the colour of their
 * group, or of what they are (a decision, a store, a start or an end), unless the author chose
 * colours. The view is mermaid-diagram.tsx.
 */

export type Scheme = "light" | "dark"

const BASE = {
  dark: { canvas: "#171717", raised: "#262626", line: "#525252", text: "#fafafa", soft: "#d4d4d4", muted: "#a3a3a3" },
  light: { canvas: "#ffffff", raised: "#f5f5f5", line: "#d4d4d4", text: "#171717", soft: "#404040", muted: "#737373" },
} as const

/** Blue, green, amber, violet, cyan, orange, pink, olive. Red is left for errors. */
const HUES = ["#3b82f6", "#10b981", "#e0a017", "#8b5cf6", "#0ea5b7", "#f0762b", "#e2559b", "#7c9a2e"]
const [BLUE, GREEN, AMBER, VIOLET, CYAN] = [0, 1, 2, 3, 4]

/** `share` of `hex`, the rest `onto`. */
function mix(hex: string, onto: string, share: number): string {
  const part = (color: string, at: number) => parseInt(color.slice(at, at + 2), 16)
  return "#" + [1, 3, 5].map((at) => Math.round(part(hex, at) * share + part(onto, at) * (1 - share)).toString(16).padStart(2, "0")).join("")
}

interface Tint {
  fill: string
  stroke: string
  /** Behind a whole group. */
  area: string
  areaLine: string
}

const tint = (hue: string, scheme: Scheme): Tint => {
  const { canvas } = BASE[scheme]
  const [fill, stroke, area, areaLine] = scheme === "dark" ? [0.3, 0.75, 0.09, 0.35] : [0.16, 0.7, 0.05, 0.3]
  return { fill: mix(hue, canvas, fill), stroke: mix(hue, canvas, stroke), area: mix(hue, canvas, area), areaLine: mix(hue, canvas, areaLine) }
}

const TINTS: Record<Scheme, Tint[]> = {
  light: HUES.map((hue) => tint(hue, "light")),
  dark: HUES.map((hue) => tint(hue, "dark")),
}

/** `name0`, `name1` and so on, for as many colours as a diagram may ask for. */
const numbered = (name: string, from: number, count: number, value: (i: number) => string) =>
  Object.fromEntries(Array.from({ length: count }, (_, i) => [`${name}${i + from}`, value(i)]))

function themeVariables(scheme: Scheme) {
  const p = BASE[scheme]
  const tints = TINTS[scheme]
  const hue = (i: number) => HUES[i % HUES.length]
  const tinted = (i: number) => tints[i % tints.length]
  const main = tints[BLUE]
  const note = tints[AMBER]
  return {
    darkMode: scheme === "dark",
    fontFamily: UI_FONT,
    fontSize: "14px",
    background: p.canvas,
    // A shadow is drawn anew in every step of a zoom
    dropShadow: "none",
    primaryColor: main.fill,
    primaryTextColor: p.text,
    primaryBorderColor: main.stroke,
    secondaryColor: tints[GREEN].fill,
    secondaryTextColor: p.text,
    secondaryBorderColor: tints[GREEN].stroke,
    tertiaryColor: tints[VIOLET].fill,
    tertiaryTextColor: p.text,
    tertiaryBorderColor: tints[VIOLET].stroke,
    lineColor: p.muted,
    textColor: p.text,
    mainBkg: main.fill,
    nodeBorder: main.stroke,
    clusterBkg: p.raised,
    clusterBorder: p.line,
    titleColor: p.text,
    edgeLabelBackground: p.canvas,
    // Sequence
    actorBkg: main.fill,
    actorBorder: main.stroke,
    actorTextColor: p.text,
    actorLineColor: p.line,
    signalColor: p.muted,
    signalTextColor: p.text,
    labelBoxBkgColor: tints[VIOLET].fill,
    labelBoxBorderColor: tints[VIOLET].stroke,
    labelTextColor: p.text,
    loopTextColor: p.soft,
    noteBkgColor: note.fill,
    noteTextColor: p.text,
    noteBorderColor: note.stroke,
    activationBkgColor: tints[CYAN].fill,
    activationBorderColor: tints[CYAN].stroke,
    sequenceNumberColor: p.canvas,
    // States, classes and tables
    labelColor: p.text,
    altBackground: p.raised,
    compositeBackground: p.canvas,
    compositeTitleBackground: p.raised,
    compositeBorder: p.line,
    transitionColor: p.muted,
    transitionLabelColor: p.soft,
    specialStateColor: p.muted,
    classText: p.text,
    rowOdd: p.canvas,
    rowEven: p.raised,
    // Plans
    sectionBkgColor: p.raised,
    sectionBkgColor2: p.raised,
    altSectionBkgColor: p.canvas,
    gridColor: p.line,
    todayLineColor: HUES[5],
    taskBkgColor: main.fill,
    taskBorderColor: main.stroke,
    taskTextColor: p.text,
    taskTextLightColor: p.text,
    taskTextDarkColor: p.text,
    taskTextOutsideColor: p.text,
    activeTaskBkgColor: tints[CYAN].fill,
    activeTaskBorderColor: tints[CYAN].stroke,
    doneTaskBkgColor: tints[GREEN].fill,
    doneTaskBorderColor: tints[GREEN].stroke,
    critBkgColor: tints[5].fill,
    critBorderColor: tints[5].stroke,
    // Mind maps, timelines and journeys
    ...numbered("cScale", 0, 12, (i) => tinted(i).fill),
    ...numbered("cScalePeer", 0, 12, (i) => tinted(i).stroke),
    ...numbered("cScaleInv", 0, 12, (i) => tinted(i).stroke),
    ...numbered("cScaleLabel", 0, 12, () => p.text),
    ...numbered("fillType", 0, 8, (i) => tinted(i).fill),
    // Branches
    ...numbered("git", 0, 8, hue),
    ...numbered("gitInv", 0, 8, hue),
    ...numbered("gitBranchLabel", 0, 8, () => "#ffffff"),
    commitLabelColor: p.soft,
    commitLabelBackground: p.raised,
    tagLabelColor: p.text,
    tagLabelBackground: note.fill,
    tagLabelBorder: note.stroke,
    // Charts
    ...numbered("pie", 1, 12, hue),
    pieStrokeColor: p.canvas,
    pieOuterStrokeWidth: "0px",
    pieOpacity: "1",
    pieSectionTextColor: "#ffffff",
    pieTitleTextColor: p.text,
    pieLegendTextColor: p.text,
    quadrant1Fill: tints[GREEN].fill,
    quadrant2Fill: main.fill,
    quadrant3Fill: p.raised,
    quadrant4Fill: note.fill,
    quadrant1TextFill: p.text,
    quadrant2TextFill: p.text,
    quadrant3TextFill: p.text,
    quadrant4TextFill: p.text,
    quadrantPointFill: HUES[BLUE],
    quadrantPointTextFill: p.text,
    quadrantXAxisTextFill: p.soft,
    quadrantYAxisTextFill: p.soft,
    quadrantTitleFill: p.text,
    quadrantInternalBorderStrokeFill: p.line,
    quadrantExternalBorderStrokeFill: p.line,
    xyChart: {
      backgroundColor: "transparent",
      titleColor: p.text,
      plotColorPalette: HUES.join(", "),
      ...Object.fromEntries(
        ["x", "y"].flatMap((axis) => [
          [`${axis}AxisLabelColor`, p.soft],
          [`${axis}AxisTitleColor`, p.soft],
          [`${axis}AxisTickColor`, p.line],
          [`${axis}AxisLineColor`, p.line],
        ]),
      ),
    },
  }
}

/**
 * Clean up common LLM/JSON formatting artifacts in Mermaid definitions:
 * - Markdown fences (```mermaid ... ```)
 * - Escaped literal `\n` / `\t` when passed through JSON strings
 * - Smart quotes and `<br/>` tags inside labels
 */
export function normalizeMermaidCode(raw: string): string {
  let s = raw.trim()
  // Strip wrapping fenced code block if an LLM included one
  s = s.replace(/^```(?:mermaid|mmd)?\s*\n?/i, "").replace(/\n?```\s*$/, "").trim()
  // Unescape literal \n when there are no real newlines (common in OpenUI/JSON tool strings)
  if (!s.includes("\n") && s.includes("\\n")) {
    s = s.replace(/\\n/g, "\n").replace(/\\t/g, "  ")
  }
  // Replace curly quotes with straight quotes
  s = s.replace(/[\u201C\u201D]/g, '"').replace(/[\u2018\u2019]/g, "'")
  // Convert HTML <br> tags to Mermaid newlines when htmlLabels is disabled
  s = s.replace(/<br\s*\/?>/gi, "\n")
  return s.trim()
}

/**
 * Fallback sanitizer run ONLY when the first Mermaid parse fails:
 * quotes unquoted node labels like `A[src/lib/tauri.ts (RPC)]` -> `A["src/lib/tauri.ts (RPC)"]`
 * and `subgraph Foo (Bar)` -> `subgraph "Foo (Bar)"`.
 */
export function sanitizeMermaidFallback(src: string): string {
  return src
    .split("\n")
    .map((line) => {
      // Quote square-bracket node labels containing special chars like (, ), /, :, &, <, >
      let next = line.replace(
        // Not the shapes `[(…)]`, `[[…]]`, `[/…/]` and `[\…\]`
        /\b([A-Za-z0-9_-]+)\s*\[(?![([/\\])([^\]"\n]+)\]/g,
        (full, id: string, label: string) => {
          if (/[()/:&<>@,]/.test(label)) {
            const safe = label.replace(/"/g, "'")
            return `${id}["${safe}"]`
          }
          return full
        }
      )
      // Quote edge labels containing special chars: -->|foo (bar)| -> -->|"foo (bar)"|
      next = next.replace(/\|([^|"\n]+)\|/g, (full, label: string) => {
        if (/[()/:&<>]/.test(label)) {
          return `|"${label.replace(/"/g, "'")}"|`
        }
        return full
      })
      return next.replace(/^(\s*subgraph\s+)([^["\n]*\([^["\n]*)$/, (_, start: string, title: string) => `${start}"${title.trim()}"`)
    })
    .join("\n")
}

/** What `tintFlowchart` needs to know about a flowchart. */
export interface FlowParts {
  vertices: Iterable<{ id: string; type?: string; classes: string[]; styles: string[] }>
  /** Inner groups come before the ones around them. */
  groups: { id: string; nodes: string[] }[]
  hasOwnClasses: boolean
}

/** What a shape stands for, as the colour it gets outside of groups. */
const SHAPE_TINTS: Record<string, number> = {
  diamond: AMBER,
  hexagon: AMBER,
  cylinder: GREEN,
  stadium: VIOLET,
  circle: VIOLET,
  doublecircle: VIOLET,
  subroutine: CYAN,
}

/** The flowchart with a colour for every group and its nodes, or for every kind of node. Colours of the author win. */
export function tintFlowchart(code: string, { vertices, groups, hasOwnClasses }: FlowParts, scheme: Scheme): string {
  const all = [...vertices]
  if (hasOwnClasses || all.some((v) => v.classes.length > 0 || v.styles.length > 0)) return code

  const members = new Map<number, string[]>()
  const groupIds = new Set(groups.map((group) => group.id))
  const groupOf = new Map<string, number>()
  groups.forEach((group, i) => {
    for (const id of group.nodes) if (!groupIds.has(id) && !groupOf.has(id)) groupOf.set(id, i % HUES.length)
  })
  for (const { id, type } of all) {
    const color = groupOf.get(id) ?? SHAPE_TINTS[type ?? ""]
    if (color !== undefined) members.set(color, [...(members.get(color) ?? []), id])
  }

  const { text } = BASE[scheme]
  const lines: string[] = []
  for (const [color, ids] of members) {
    const { fill, stroke } = TINTS[scheme][color]
    lines.push(`classDef ccNode${color} fill:${fill},stroke:${stroke},color:${text}`, `class ${ids.join(",")} ccNode${color}`)
  }
  groups.forEach(({ id }, i) => {
    const { area, areaLine } = TINTS[scheme][i % HUES.length]
    lines.push(`classDef ccArea${i} fill:${area},stroke:${areaLine},color:${text}`, `class ${id} ccArea${i}`)
  })
  return lines.length ? `${code}\n${lines.join("\n")}` : code
}

// Mermaid keeps its settings in one place for the whole page, so diagrams are drawn one after another
let queue: Promise<unknown> = Promise.resolve()
let count = 0
let drawnFor: Scheme | null = null

export function renderMermaid(source: string, scheme: Scheme): Promise<string> {
  const task = queue.then(async () => {
    const mermaid = (await import("mermaid")).default
    if (drawnFor !== scheme) {
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: "strict",
        suppressErrorRendering: true,
        theme: "base",
        look: "classic",
        themeVariables: themeVariables(scheme),
        htmlLabels: false,
        // Boxes as wide as their text, so a large chart stays readable
        flowchart: { curve: "basis", padding: 14, nodeSpacing: 40, rankSpacing: 48, minNodeWidth: 0 },
        state: { minNodeWidth: 0 },
        sequence: { useMaxWidth: true, actorMargin: 60, mirrorActors: false },
        gantt: { useWidth: 900, barHeight: 24, barGap: 6, topPadding: 56 },
      })
      drawnFor = scheme
    }

    const draw = async (code: string) => {
      const id = `cc-mermaid-${++count}`
      try {
        return (await mermaid.render(id, code)).svg
      } finally {
        document.getElementById(`d${id}`)?.remove()
      }
    }
    const tinted = async (code: string) => {
      if (!/^\s*(?:flowchart|graph)\b/m.test(code)) return code
      const { db } = await mermaid.mermaidAPI.getDiagramFromText(code)
      const flow = db as unknown as {
        getVertices: () => Map<string, { id: string; type?: string; classes: string[]; styles: string[] }>
        getSubGraphs: () => { id: string; nodes: string[] }[]
        getClasses: () => Map<string, unknown>
      }
      return tintFlowchart(code, { vertices: flow.getVertices().values(), groups: flow.getSubGraphs(), hasOwnClasses: flow.getClasses().size > 0 }, scheme)
    }

    const code = normalizeMermaidCode(source)
    const quoted = sanitizeMermaidFallback(code)
    let first: unknown
    for (const attempt of [() => tinted(code), () => code, () => tinted(quoted), () => quoted]) {
      try {
        return await draw(await attempt())
      } catch (error) {
        first ??= error
      }
    }
    throw first
  })
  queue = task.catch(() => undefined)
  return task
}

export function cleanMermaidError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  return raw.replace(/^Error:\s*/i, "").trim() || "Failed to render Mermaid diagram."
}

function parseSvgDimensions(root: Element): Size | null {
  const vb = root.getAttribute("viewBox")
  if (vb) {
    const parts = vb.trim().split(/[\s,]+/).map(Number)
    if (parts.length === 4 && Number.isFinite(parts[2]) && Number.isFinite(parts[3]) && parts[2] > 0 && parts[3] > 0) {
      return { width: parts[2], height: parts[3] }
    }
  }
  const w = parseFloat(root.getAttribute("width") ?? "")
  const h = parseFloat(root.getAttribute("height") ?? "")
  if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
    return { width: w, height: h }
  }
  return null
}

/** Black or white, whichever reads better on `color`. Null when the colour cannot be read. */
export function textOn(color: string): string | null {
  const hex = color.trim().match(/^#([\da-f]{3}|[\da-f]{6})$/i)?.[1]
  const rgb = hex
    ? (hex.length === 3 ? [...hex].map((c) => c + c) : hex.match(/../g)!).map((c) => parseInt(c, 16))
    : color.match(/^rgba?\(([^)]+)\)/)?.[1].split(/[\s,]+/).slice(0, 3).map(Number)
  if (!rgb || rgb.length < 3 || rgb.some(Number.isNaN)) return null
  return rgb[0] * 0.299 + rgb[1] * 0.587 + rgb[2] * 0.114 > 150 ? "#171717" : "#fafafa"
}

/** Round corners, and text that can be read on colours the author chose for another theme. */
function polish(root: Element) {
  root.querySelectorAll(".node rect.basic, .node rect.label-container, .cluster > rect, rect.actor, rect.note, rect.task").forEach((rect) => {
    const radius = rect.closest(".cluster") ? "12" : rect.matches(".note, .task") ? "5" : "8"
    // A shape that is round already, like the ends of a stadium, stays
    if (parseFloat(rect.getAttribute("rx") ?? "0") >= 8) return
    rect.setAttribute("rx", radius)
    rect.setAttribute("ry", radius)
  })
  root.querySelectorAll<SVGElement>(".node, .cluster").forEach((node) => {
    const shape = node.querySelector<SVGElement>("rect[style*=fill], polygon[style*=fill], path[style*=fill], circle[style*=fill]")
    const label = node.querySelector<SVGElement>(".label, .cluster-label")
    const fill = shape?.style.fill
    if (!fill || !label || label.style.fill || label.style.color) return
    const color = textOn(fill)
    if (color) label.querySelectorAll<SVGElement>("text, tspan").forEach((text) => text.style.setProperty("fill", color, "important"))
  })
}

/** The SVG without anything that runs or loads, and its own size. Null when it holds no drawing. */
export function safeMermaidSvg(svg: string): { html: string; size: Size | null } | null {
  const parser = new DOMParser()
  const xml = parser.parseFromString(svg, "image/svg+xml").documentElement
  const root = xml?.tagName.toLowerCase() === "svg" ? xml : parser.parseFromString(svg, "text/html").querySelector("svg")
  if (!root) return null
  stripUnsafeNodes(root)
  polish(root)
  const size = parseSvgDimensions(root)
  root.setAttribute("style", "display: block; max-width: 100%")
  return { html: new XMLSerializer().serializeToString(root), size }
}

function stripUnsafeNodes(root: Element) {
  root.querySelectorAll("script, iframe, object, embed").forEach((el) => el.remove())
  const all = [root, ...Array.from(root.querySelectorAll("*"))]
  for (const el of all) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase()
      const val = attr.value.trim().toLowerCase()
      if (name.startsWith("on") || ((name === "href" || name === "xlink:href") && val.startsWith("javascript:"))) {
        el.removeAttribute(attr.name)
      }
    }
  }
}
