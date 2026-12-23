import { createTheme } from "@openuidev/react-ui"

/** The parts of an answer that OpenUI draws, in the colours of the window (globals.css, glass.css). */
const colors = {
  fontBody: "var(--font-sans)",
  fontHeading: "var(--font-sans)",
  fontLabel: "var(--font-sans)",
  fontNumbers: "var(--font-sans)",
  fontCode: "var(--font-mono)",
  background: "var(--bg-deep)",
  foreground: "var(--bg-card)",
  popoverBackground: "var(--bg-card)",
  sunkLight: "var(--hover)",
  sunk: "var(--glass-well)",
  sunkDeep: "var(--selected)",
  elevatedLight: "var(--hover)",
  elevated: "var(--glass-well)",
  elevatedStrong: "var(--selected)",
  elevatedIntense: "var(--bg-on)",
  overlay: "rgb(0 0 0 / 0.5)",
  highlightSubtle: "var(--hover)",
  highlight: "var(--hover)",
  highlightStrong: "var(--selected)",
  invertedBackground: "var(--cream)",
  textNeutralPrimary: "var(--cream)",
  textNeutralSecondary: "var(--cream-dark)",
  textNeutralTertiary: "var(--dim)",
  textNeutralLink: "var(--md-link)",
  textBrand: "var(--cream)",
  textAccentPrimary: "var(--bg)",
  interactiveAccentDefault: "var(--cream)",
  interactiveAccentHover: "var(--cream-dark)",
  interactiveAccentPressed: "var(--cream-dark)",
  interactiveAccentDisabled: "var(--selected)",
  borderDefault: "var(--border-pixel)",
  borderInteractive: "var(--border-light)",
  borderInteractiveEmphasis: "var(--dim)",
  borderInteractiveSelected: "var(--cream)",
  borderAccent: "var(--border-light)",
  borderAccentEmphasis: "var(--cream)",
  borderAccentSelected: "var(--cream)",
}

export const codecityDark = createTheme({
  ...colors,
  defaultChartPalette: ["#60a5fa", "#4ade80", "#fb923c", "#a78bfa", "#fb7185", "#22d3ee"],
})

export const codecityLight = createTheme({
  ...colors,
  defaultChartPalette: ["#2563eb", "#16a34a", "#ea580c", "#7c3aed", "#e11d48", "#0891b2"],
})
