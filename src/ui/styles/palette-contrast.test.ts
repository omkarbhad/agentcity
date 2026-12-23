import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"

function relativeLuminance(hex: string): number {
  const clean = hex.trim().replace(/^#/, "")
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
    throw new Error(`Expected 6-digit hex color, received "${hex}"`)
  }
  const channels = [0, 2, 4].map((offset) => {
    const srgb = parseInt(clean.slice(offset, offset + 2), 16) / 255
    return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]
}

export function wcagContrast(fgHex: string, bgHex: string): number {
  const [lighter, darker] = [relativeLuminance(fgHex), relativeLuminance(bgHex)].sort((a, b) => b - a)
  return (lighter + 0.05) / (darker + 0.05)
}

function collectBlockVars(css: string, selectorRegex: RegExp): Record<string, string> {
  const vars: Record<string, string> = {}
  for (const match of css.matchAll(selectorRegex)) {
    const body = match[1] ?? ""
    for (const decl of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
      vars[decl[1]] = decl[2].trim()
    }
  }
  return vars
}

const globalsPath = resolve(process.cwd(), "src/ui/styles/globals.css")
const globalsCss = readFileSync(globalsPath, "utf8")

const glassCss = readFileSync(resolve(process.cwd(), "src/ui/styles/glass.css"), "utf8")

const dark = collectBlockVars(globalsCss, /(?:^|\n):root\s*\{([\s\S]*?)\n\}/g)
const light = collectBlockVars(globalsCss, /(?:^|\n):root\[data-theme="light"\]\s*\{([\s\S]*?)\n\}/g)

function requireHex(vars: Record<string, string>, token: string, label: string): string {
  const value = vars[token]
  expect(value, `${label} missing ${token}`).toBeDefined()
  expect(value, `${label} ${token} must be a 6-digit hex color`).toMatch(/^#[0-9a-fA-F]{6}$/)
  return value
}

/** Relative luminance of `oklch(L% C H)`. */
function oklchLuminance(l: number, c: number, h: number): number {
  const a = c * Math.cos((h * Math.PI) / 180)
  const b = c * Math.sin((h * Math.PI) / 180)
  const [L, M, S] = [
    l + 0.3963377774 * a + 0.2158037573 * b,
    l - 0.1055613458 * a - 0.0638541728 * b,
    l - 0.0894841775 * a - 1.291485548 * b,
  ].map((v) => v ** 3)
  const clamp = (v: number) => Math.min(1, Math.max(0, v))
  return (
    0.2126 * clamp(4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S) +
    0.7152 * clamp(-1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S) +
    0.0722 * clamp(-0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S)
  )
}

describe("palette contrast (WCAG 2.1 AA)", () => {
  const text = ["--cream", "--muted", "--dim", "--brand-ink", "--syn-comment", "--sev-high", "--sev-med", "--sev-ok", "--sev-low"]
  const surfaces = ["--bg-deep", "--bg", "--bg-card", "--bg-raised"]

  it.each([
    ["dark", dark],
    ["light", light],
  ] as const)("reads at 4.5:1 or better on every %s surface", (label, vars) => {
    for (const token of text) {
      const fg = requireHex(vars, token, label)
      for (const surface of surfaces) {
        // Status and code colours sit on a pane, not on a hovered row.
        if (surface === "--bg-raised" && /^--(sev|syn)/.test(token)) continue
        const bg = requireHex(vars, surface, label)
        const ratio = wcagContrast(fg, bg)
        expect(ratio, `${label} ${token} on ${surface} = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  it("reads on the accent red, at rest and under the pointer", () => {
    const [, rest, hover, text] = glassCss.match(/--glass-lit: ([^;]+);\s*--glass-lit-hover: ([^;]+);\s*--glass-lit-text: (#\w{6});/) ?? []
    const reds = [...`${rest} ${hover}`.matchAll(/#\w{6}/g)].map(([stop]) => stop)
    expect(reds).toHaveLength(4)
    for (const red of [...reds, dark["--brand"], light["--brand"]]) expect(wcagContrast(text, red)).toBeGreaterThanOrEqual(4.5)
  })

  it("keeps white letters readable on Cody's light in every colour, down to where a letter ends", () => {
    const lights = [...glassCss.matchAll(/--light-h: (\d+); --light-c: ([\d.]+); --light-turn: ([\d.-]+);/g)]
    const bar = glassCss.match(/\n\.glass-light \{[^}]*?background: ([^;]+);/)?.[1] ?? ""
    const stops = [...bar.matchAll(/oklch\((\d+)% calc\(([\d.]+) \* [^)]+\)\) calc\(var\(--light-h\) ([+-]) (\d+) \* [^)]+\)\)\) (\d+)%/g)]
    expect(lights).toHaveLength(6)
    expect(stops).toHaveLength(8)
    for (const [, hue, strength, turn] of lights) {
      for (const [, l, c, sign, by, at] of stops) {
        if (Number(at) > 62) continue
        const h = Number(hue) + Number(sign + by) * Number(turn)
        const ratio = 1.05 / (oklchLuminance(Number(l) / 100, Number(c) * Number(strength), h) + 0.05)
        expect(ratio, `white on hue ${hue} at ${at}%`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  it("unifies Markdown .hljs-* syntax colors onto var(--syn-*) instead of hardcoded hexes", () => {
    const hljsStart = globalsCss.indexOf(".cc-github-md .cc-md-pre .hljs-comment")
    expect(hljsStart).toBeGreaterThan(-1)
    const hljsEnd = globalsCss.indexOf("/* ── Jupyter Notebook code", hljsStart)
    expect(hljsEnd).toBeGreaterThan(hljsStart)
    const hljsBlock = globalsCss.slice(hljsStart, hljsEnd)

    expect(hljsBlock).toContain("var(--syn-comment)")
    expect(hljsBlock).toContain("var(--syn-keyword)")
    expect(hljsBlock).toContain("var(--syn-string)")
    expect(hljsBlock).toContain("var(--syn-number)")
    expect(hljsBlock).toContain("var(--syn-function)")
    expect(hljsBlock).toContain("var(--syn-type)")
    expect(hljsBlock).toContain("var(--syn-property)")
    expect(hljsBlock).toContain("var(--syn-tag)")
    expect(hljsBlock).not.toMatch(/#[0-9a-fA-F]{3,6}/)
  })

  it.each([
    ["dark", dark],
    ["light", light],
  ] as const)("keeps %s hairlines visible, and stronger under the pointer", (label, vars) => {
    const line = requireHex(vars, "--border-pixel", label)
    const hover = requireHex(vars, "--border-light", label)
    for (const surface of ["--bg-deep", "--bg", "--bg-card"]) {
      const bg = requireHex(vars, surface, label)
      expect(wcagContrast(line, bg), `${label} --border-pixel on ${surface}`).toBeGreaterThanOrEqual(1.15)
      expect(wcagContrast(hover, bg)).toBeGreaterThan(wcagContrast(line, bg))
    }
  })
})
