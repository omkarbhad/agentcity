import { createTheme } from "@openuidev/react-ui"

const FONT_UI =
  '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", "Segoe UI", system-ui, sans-serif'
const FONT_MONO =
  '"SF Mono", var(--font-dm-mono), ui-monospace, SFMono-Regular, Menlo, monospace'

/**
 * CodeCity OpenUI themes — built once at module scope.
 *
 * NOTE on OpenUI token semantics (from @openuidev/react-components/defaultTheme):
 *   - `background`: outer shell / sidebar canvas
 *   - `foreground`: main chat panel surface (NOT text color!)
 *   - `textNeutralPrimary` / `textNeutralSecondary`: text colors
 */
export const codecityDark = createTheme({
  fontBody: FONT_UI,
  fontHeading: FONT_UI,
  fontLabel: FONT_UI,
  fontCode: FONT_MONO,
  fontNumbers: FONT_MONO,
  background: "#0e0e10",
  foreground: "#131316",
  popoverBackground: "#1a1a1f",
  sunkLight: "rgba(255, 255, 255, 0.025)",
  sunk: "rgba(255, 255, 255, 0.045)",
  sunkDeep: "rgba(255, 255, 255, 0.08)",
  elevatedLight: "rgba(255, 255, 255, 0.04)",
  elevated: "rgba(255, 255, 255, 0.075)",
  elevatedStrong: "rgba(255, 255, 255, 0.13)",
  elevatedIntense: "rgba(255, 255, 255, 0.22)",
  overlay: "rgba(0, 0, 0, 0.62)",
  highlightSubtle: "rgba(255, 255, 255, 0.03)",
  highlight: "rgba(255, 255, 255, 0.06)",
  highlightStrong: "rgba(255, 255, 255, 0.1)",
  invertedBackground: "#ececf0",
  textNeutralPrimary: "#ececf0",
  textNeutralSecondary: "#a6a6b2",
  textNeutralTertiary: "#787886",
  textNeutralLink: "#79c0ff",
  textBrand: "#ef4444",
  textAccentPrimary: "#ffffff",
  interactiveAccentDefault: "#ef4444",
  interactiveAccentHover: "#f87171",
  interactiveAccentPressed: "#dc2626",
  interactiveAccentDisabled: "rgba(239, 68, 68, 0.35)",
  borderDefault: "rgba(255, 255, 255, 0.075)",
  borderInteractive: "rgba(255, 255, 255, 0.14)",
  borderInteractiveEmphasis: "rgba(255, 255, 255, 0.24)",
  borderInteractiveSelected: "#ef4444",
  borderAccent: "rgba(239, 68, 68, 0.4)",
  borderAccentEmphasis: "#ef4444",
  borderAccentSelected: "#ef4444",
  chatUserResponseBg: "#232329",
  chatUserResponseText: "#ececf0",
  defaultChartPalette: [
    "#ef4444",
    "#3dd4ff",
    "#22c55e",
    "#ff8a3d",
    "#a78bfa",
    "#f472b6",
  ],
})

export const codecityLight = createTheme({
  fontBody: FONT_UI,
  fontHeading: FONT_UI,
  fontLabel: FONT_UI,
  fontCode: FONT_MONO,
  fontNumbers: FONT_MONO,
  background: "#f5f5f6",
  foreground: "#ffffff",
  popoverBackground: "#ffffff",
  sunkLight: "rgba(15, 15, 20, 0.02)",
  sunk: "rgba(15, 15, 20, 0.04)",
  sunkDeep: "rgba(15, 15, 20, 0.075)",
  elevatedLight: "rgba(15, 15, 20, 0.03)",
  elevated: "rgba(15, 15, 20, 0.06)",
  elevatedStrong: "rgba(15, 15, 20, 0.11)",
  elevatedIntense: "rgba(15, 15, 20, 0.18)",
  overlay: "rgba(0, 0, 0, 0.32)",
  highlightSubtle: "rgba(15, 15, 20, 0.025)",
  highlight: "rgba(15, 15, 20, 0.05)",
  highlightStrong: "rgba(15, 15, 20, 0.085)",
  invertedBackground: "#111113",
  textNeutralPrimary: "#111113",
  textNeutralSecondary: "#4a4a50",
  textNeutralTertiary: "#6b6b72",
  textNeutralLink: "#0969da",
  textBrand: "#dc2626",
  textAccentPrimary: "#ffffff",
  interactiveAccentDefault: "#dc2626",
  interactiveAccentHover: "#ef4444",
  interactiveAccentPressed: "#b91c1c",
  interactiveAccentDisabled: "rgba(220, 38, 38, 0.35)",
  borderDefault: "rgba(15, 15, 20, 0.08)",
  borderInteractive: "rgba(15, 15, 20, 0.15)",
  borderInteractiveEmphasis: "rgba(15, 15, 20, 0.26)",
  borderInteractiveSelected: "#dc2626",
  borderAccent: "rgba(220, 38, 38, 0.35)",
  borderAccentEmphasis: "#dc2626",
  borderAccentSelected: "#dc2626",
  chatUserResponseBg: "#f0f0f3",
  chatUserResponseText: "#111113",
  defaultChartPalette: [
    "#dc2626",
    "#0284c7",
    "#16a34a",
    "#ea580c",
    "#7c3aed",
    "#db2777",
  ],
})
