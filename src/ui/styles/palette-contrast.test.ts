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

const darkRootVars = collectBlockVars(globalsCss, /(?:^|\n):root\s*\{([\s\S]*?)\n\}/g)
const darkThemeVars = collectBlockVars(globalsCss, /(?:^|\n)@theme\s*\{([\s\S]*?)\n\}/g)
const darkClassVars = collectBlockVars(globalsCss, /(?:^|\n)\.dark\s*\{([\s\S]*?)\n\}/g)
const lightVars = collectBlockVars(globalsCss, /(?:^|\n):root\[data-theme="light"\]\s*\{([\s\S]*?)\n\}/g)

function requireHex(vars: Record<string, string>, token: string, label: string): string {
  const value = vars[token]
  expect(value, `${label} missing ${token}`).toBeDefined()
  expect(value, `${label} ${token} must be a 6-digit hex color`).toMatch(/^#[0-9a-fA-F]{6}$/)
  return value
}

describe("globals.css WCAG 2.1 AA palette contrast", () => {
  it("keeps all Light mode text, icon, syntax, and semantic pairs >= 4.5:1 on #ffffff and #f7f7f7", () => {
    const tokensOnBoth = [
      "--cream",
      "--muted",
      "--dim",
      "--color-muted-foreground",
      "--color-text-secondary",
      "--color-text-tertiary",
      "--color-foreground-icon-tertiary",
      "--syn-comment",
      "--sev-high",
      "--sev-med",
      "--sev-ok",
      "--sev-low",
    ]
    for (const token of tokensOnBoth) {
      const fg = requireHex(lightVars, token, "light")
      for (const bg of ["#ffffff", "#f7f7f7"]) {
        const ratio = wcagContrast(fg, bg)
        expect(ratio, `LIGHT ${token} (${fg}) on ${bg} = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5)
      }
    }
    const primary = requireHex(lightVars, "--color-primary", "light")
    expect(wcagContrast("#ffffff", primary), `LIGHT #ffffff on --color-primary (${primary})`).toBeGreaterThanOrEqual(4.5)
  })

  it("keeps all Dark mode text, icon-tertiary, syntax, semantic, and primary-label pairs >= 4.5:1", () => {
    const darkOnBoth = [
      ["root", darkRootVars, "--cream"],
      ["root", darkRootVars, "--muted"],
      ["root", darkRootVars, "--dim"],
      ["root", darkRootVars, "--syn-comment"],
      ["dark", darkClassVars, "--color-foreground-icon-tertiary"],
    ] as const
    for (const [label, map, token] of darkOnBoth) {
      const fg = requireHex(map, token, label)
      for (const bg of ["#171717", "#262626"]) {
        const ratio = wcagContrast(fg, bg)
        expect(ratio, `DARK ${token} (${fg}) on ${bg} = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5)
      }
    }
    for (const token of ["--sev-high", "--sev-med", "--sev-ok", "--sev-low"]) {
      const fg = requireHex(darkRootVars, token, "root")
      const ratio = wcagContrast(fg, "#171717")
      expect(ratio, `DARK ${token} (${fg}) on #171717 = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5)
    }
    const primary = requireHex(darkThemeVars, "--color-primary", "@theme")
    expect(wcagContrast("#ffffff", primary), `DARK #ffffff on --color-primary (${primary})`).toBeGreaterThanOrEqual(4.5)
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

  it("keeps Dark border and separator tokens visibly distinct from #262626 and #171717", () => {
    const darkBorderTokens = [
      ["root", darkRootVars, "--border-pixel"],
      ["dark", darkClassVars, "--color-separator-border"],
    ] as const
    for (const [label, map, token] of darkBorderTokens) {
      const fg = requireHex(map, token, label)
      const onCard = wcagContrast(fg, "#262626")
      const onBg = wcagContrast(fg, "#171717")
      expect(onCard, `DARK ${token} (${fg}) on #262626 = ${onCard.toFixed(2)}:1`).toBeGreaterThanOrEqual(1.15)
      expect(onBg, `DARK ${token} (${fg}) on #171717 = ${onBg.toFixed(2)}:1`).toBeGreaterThanOrEqual(1.35)
    }
  })

  it("keeps Light --border-strong >= 1.4:1 on #ffffff and strictly stronger than --border-pixel", () => {
    const borderPixel = requireHex(lightVars, "--border-pixel", "light")
    const borderStrong = requireHex(lightVars, "--border-strong", "light")
    const pixelRatio = wcagContrast(borderPixel, "#ffffff")
    const strongRatio = wcagContrast(borderStrong, "#ffffff")
    expect(strongRatio, `LIGHT --border-strong (${borderStrong}) on #ffffff = ${strongRatio.toFixed(2)}:1`).toBeGreaterThanOrEqual(1.4)
    expect(strongRatio, `LIGHT --border-strong (${strongRatio.toFixed(2)}:1) must exceed --border-pixel (${pixelRatio.toFixed(2)}:1)`).toBeGreaterThan(pixelRatio)
  })
})
