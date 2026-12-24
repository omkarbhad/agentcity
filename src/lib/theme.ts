import { useResolvedTheme, type TerrainStyle } from "@/lib/settings"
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
  /** 1 for a night sky with stars, 0 for a day sky with clouds. */
  stars: 0 | 1
  /** Island & ocean colours matched to this lighting mood. */
  island: {
    deck: string
    deckGrain: string
    /** Each island theme has its own sea: harbor blue, a turquoise coast, deep ink around the cliffs. */
    sea: Record<Exclude<TerrainStyle, "plain">, { deep: string; shallow: string }>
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
  fogScale: 0.45,
  ground: "#21252e",
  groundLine: "#565f70",
  hemi: { sky: "#c6d6ee", ground: "#2a2f3b", intensity: 1.25 },
  ambient: { color: "#8590a3", intensity: 0.6 },
  key: { color: "#e4f0ff", intensity: 2.5 },
  fill: { color: "#9ebce8", intensity: 0.72 },
  warm: { color: "#ffddb5", intensity: 0.44 },
  windowGlow: 0.65,
  stars: 1,
  island: {
    deck: "#44464c",
    deckGrain: "#4c4e54",
    sea: {
      seawall: { deep: "#0d2540", shallow: "#1f4f70" },
      organic: { deep: "#0a3344", shallow: "#25909a" },
      plinth: { deep: "#10193a", shallow: "#2b3a6c" },
    },
    waterFoam: "#b8d8ee",
    waterSpecular: "#dbeeff",
    waterCityGlow: "#f5c07a",
    seawall: "#3b4961",
    promenade: "#5d6678",
    sand: "#a08a63",
    grass: "#2f5c43",
    tree: "#1d553a",
    cliff: "#565f80",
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
  groundLine: "#a3b1c6",
  hemi: { sky: "#e3eefc", ground: "#8f98a6", intensity: 1.15 },
  ambient: { color: "#f2f5fa", intensity: 0.4 },
  key: { color: "#fff6e6", intensity: 2.5 },
  fill: { color: "#9dc0ea", intensity: 0.44 },
  warm: { color: "#ffefd6", intensity: 0.22 },
  windowGlow: 0.05,
  stars: 0,
  island: {
    deck: "#aab3c0",
    deckGrain: "#9da7b5",
    sea: {
      seawall: { deep: "#1d5d8f", shallow: "#2587a3" },
      organic: { deep: "#1b7fa6", shallow: "#3cc4bd" },
      plinth: { deep: "#173f73", shallow: "#2f689c" },
    },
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
