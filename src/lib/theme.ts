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
  /** Island & ocean colours matched to this lighting mood. */
  island: {
    deck: string
    deckGrain: string
    waterDeep: string
    waterShallow: string
    waterOrganicShallow: string
    waterFoam: string
    waterSpecular: string
    waterCityGlow: string
    seawall: string
    promenade: string
    sand: string
    grass: string
    tree: string
    cliff: string
    bridge: string
    bridgeRail: string
    bridgeGlow: string
  }
}

export const DUSK_SCENE: SceneLook = {
  sky: { zenith: "#050914", horizon: "#101b30", glow: "#1e375a" },
  fog: "#101b30",
  fogScale: 0.78,
  ground: "#12151d",
  groundLine: "#232a38",
  hemi: { sky: "#adc8f2", ground: "#1f2536", intensity: 0.9 },
  ambient: { color: "#6c7a96", intensity: 0.42 },
  key: { color: "#e4f0ff", intensity: 2.5 },
  fill: { color: "#9ebce8", intensity: 0.72 },
  warm: { color: "#ffddb5", intensity: 0.44 },
  windowGlow: 0.65,
  envIntensity: 0.36,
  streetLights: 0.55,
  island: {
    deck: "#131926",
    deckGrain: "#1e283b",
    waterDeep: "#08182c",
    waterShallow: "#12324c",
    waterOrganicShallow: "#144257",
    waterFoam: "#b8d8ee",
    waterSpecular: "#dbeeff",
    waterCityGlow: "#f5c07a",
    seawall: "#242f42",
    promenade: "#4a5873",
    sand: "#726149",
    grass: "#254835",
    tree: "#1d553a",
    cliff: "#343f55",
    bridge: "#313c52",
    bridgeRail: "#7485a3",
    bridgeGlow: "#38bdf8",
  },
}

const DAY_SCENE: SceneLook = {
  sky: { zenith: "#6ea6de", horizon: "#cfe2f4", glow: "#fff6e5" },
  fog: "#cfe2f4",
  fogScale: 0.24,
  ground: "#dce2ec",
  groundLine: "#b7c3d4",
  hemi: { sky: "#cce2ff", ground: "#637288", intensity: 0.72 },
  ambient: { color: "#eef4fc", intensity: 0.18 },
  key: { color: "#fff6e6", intensity: 2.85 },
  fill: { color: "#9dc0ea", intensity: 0.44 },
  warm: { color: "#ffefd6", intensity: 0.22 },
  windowGlow: 0.05,
  envIntensity: 0.3,
  streetLights: 0,
  island: {
    deck: "#5f6b7a",
    deckGrain: "#4c5766",
    waterDeep: "#1d5d8f",
    waterShallow: "#2587a3",
    waterOrganicShallow: "#249aa8",
    waterFoam: "#f4f9ff",
    waterSpecular: "#fffdf6",
    waterCityGlow: "#e8f4ff",
    seawall: "#536073",
    promenade: "#e3ded4",
    sand: "#dcc79e",
    grass: "#5e8f54",
    tree: "#35693c",
    cliff: "#566275",
    bridge: "#8a97aa",
    bridgeRail: "#495569",
    bridgeGlow: "#0284c7",
  },
}

export function useSceneLook(): SceneLook {
  return useResolvedTheme() === "light" ? DAY_SCENE : DUSK_SCENE
}
