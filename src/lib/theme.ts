import { useResolvedTheme } from "@/lib/settings"
import { DISTRICT_COLORS } from "@/lib/district-colors"

// Theme values for code that cannot read CSS variables: canvas, WebGL and
// vis-network colours. Keep in sync with src/ui/styles/globals.css (BoardUI palette).

export const THEME = {
  bg: "#171717",
  bgDeep: "#121212",
  bgRaised: "#2e2e2e",
  bgCard: "#262626",
  border: "#262626",
  borderLight: "#404040",
  cream: "#fafafa",
  creamDark: "#a3a3a3",
  muted: "#969696",
  dim: "#525252",
  lime: "#ef4444",
  limeShadow: "#7f1d1d",
  sevHigh: "#f43f5e",
  sevMed: "#f97316",
  sevLow: "#3392ff",
} as const

/** Dependency direction, the same everywhere: imports out vs. imported by. */
export const OUTGOING_COLOR = THEME.sevHigh
export const INCOMING_COLOR = THEME.sevLow

/** Fallback for a file whose district colour is unknown. */
export const UNKNOWN_COLOR = THEME.muted

/** Categorical palette (communities, groups), the district colours from globals.css. */
export const DISTRICT_PALETTE = DISTRICT_COLORS

/** UI font for canvas text (vis-network). */
export const UI_FONT = '"Instrument Sans", -apple-system, BlinkMacSystemFont, sans-serif'

/** A full set of canvas colours (THEME is the dark one). */
export type Palette = Record<keyof typeof THEME, string>

/** Light-mode counterpart of THEME (matches globals.css [data-theme="light"] / BoardUI). */
export const LIGHT_THEME: Palette = {
  bg: "#ffffff",
  bgDeep: "#f7f7f7",
  bgRaised: "#ebebeb",
  bgCard: "#f7f7f7",
  border: "#ebebeb",
  borderLight: "#d4d4d4",
  cream: "#0a0a0a",
  creamDark: "#525252",
  muted: "#737373",
  dim: "#a3a3a3",
  lime: "#dc2626",
  limeShadow: "#7f1d1d",
  sevHigh: "#e11d48",
  sevMed: "#ea580c",
  sevLow: "#155dfc",
}

/** Canvas colours for the current scheme. */
export function usePalette(): Palette {
  return useResolvedTheme() === "light" ? LIGHT_THEME : THEME
}

/** How the 3D city is lit and coloured: dusk in dark mode, clean studio daylight in light mode. */
export interface SceneLook {
  sky: { zenith: string; horizon: string; glow: string }
  fog: string
  /** Multiplies the size-based fog density (day air is clearer than dusk haze). */
  fogScale: number
  ground: string
  /** Colour of the grid lines on the ground around the city. */
  groundLine: string
  hemi: { sky: string; ground: string; intensity: number }
  ambient: { color: string; intensity: number }
  key: { color: string; intensity: number }
  fill: { color: string; intensity: number }
  /** Low light from the camera side that lifts the walls facing the viewer (neutral, not tinted). */
  warm: { color: string; intensity: number }
  windowGlow: number
  /** Strength of the studio reflections on glass and metal. */
  envIntensity: number
  streetLights: number
}

export const DUSK_SCENE: SceneLook = {
  sky: { zenith: "#0a0a0c", horizon: "#141417", glow: "#1e1e24" },
  fog: "#141417",
  fogScale: 0.9,
  ground: "#111114",
  groundLine: "#242429",
  hemi: { sky: "#d4d8e4", ground: "#2a2a30", intensity: 0.8 },
  ambient: { color: "#737380", intensity: 0.45 },
  key: { color: "#ffffff", intensity: 2.3 },
  fill: { color: "#b8c4e0", intensity: 0.65 },
  warm: { color: "#f0f2f8", intensity: 0.3 },
  windowGlow: 0.5,
  envIntensity: 0.18,
  streetLights: 0.45,
}

const DAY_SCENE: SceneLook = {
  sky: { zenith: "#e8ecf2", horizon: "#f5f6f8", glow: "#ffffff" },
  fog: "#f5f6f8",
  fogScale: 0.35,
  ground: "#f0f1f4",
  groundLine: "#e2e4e9",
  hemi: { sky: "#ffffff", ground: "#b4b8c2", intensity: 1.05 },
  ambient: { color: "#ffffff", intensity: 0.35 },
  key: { color: "#ffffff", intensity: 2.2 },
  fill: { color: "#e5e8f0", intensity: 0.6 },
  warm: { color: "#ffffff", intensity: 0.25 },
  windowGlow: 0.08,
  envIntensity: 0.14,
  streetLights: 0,
}

export function useSceneLook(): SceneLook {
  return useResolvedTheme() === "light" ? DAY_SCENE : DUSK_SCENE
}
