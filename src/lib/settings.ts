"use client"

import { useEffect, useState } from "react"
import { create } from "zustand"
import { persist } from "zustand/middleware"

/** Icon set used by the file tree. */
export type FileIconTheme = "material" | "bearded"

export const FILE_ICON_THEMES: { key: FileIconTheme; label: string; description: string }[] = [
  { key: "material", label: "Material", description: "Material Icon Theme, crisp full colour" },
  { key: "bearded", label: "Bearded", description: "Bearded Icons, colourful glyphs" },
]

/** Primary UI font. */
export type UiFont = "instrument" | "inter" | "geist" | "jakarta" | "system"

export const UI_FONTS: { key: UiFont; label: string; family: string; preview: string }[] = [
  {
    key: "instrument",
    label: "Instrument Sans",
    family: 'var(--font-instrument), -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif',
    preview: "Clean editorial geometric sans",
  },
  {
    key: "geist",
    label: "Geist",
    family: 'var(--font-geist-sans), -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif',
    preview: "Crisp Vercel developer sans",
  },
  {
    key: "inter",
    label: "Inter",
    family: 'var(--font-inter), -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif',
    preview: "Neutral high-legibility UI",
  },
  {
    key: "jakarta",
    label: "Plus Jakarta",
    family: '"Plus Jakarta Sans Variable", -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif',
    preview: "Warm modern rounded sans",
  },
  {
    key: "system",
    label: "SF Pro / System",
    family: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif',
    preview: "Native macOS system font",
  },
]

/** Monospace / code font. */
export type MonoFont = "jetbrains" | "geistMono" | "sfMono" | "ibmPlex" | "firaCode"

export const MONO_FONTS: { key: MonoFont; label: string; family: string; preview: string }[] = [
  {
    key: "jetbrains",
    label: "JetBrains Mono",
    family: '"JetBrains Mono Variable", ui-monospace, SFMono-Regular, Menlo, monospace',
    preview: "const fn = (x) => x !== 0",
  },
  {
    key: "geistMono",
    label: "Geist Mono",
    family: 'var(--font-geist-mono), ui-monospace, SFMono-Regular, Menlo, monospace',
    preview: "const fn = (x) => x !== 0",
  },
  {
    key: "sfMono",
    label: "SF Mono",
    family: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
    preview: "const fn = (x) => x !== 0",
  },
  {
    key: "ibmPlex",
    label: "IBM Plex Mono",
    family: '"IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
    preview: "const fn = (x) => x !== 0",
  },
  {
    key: "firaCode",
    label: "Fira Code",
    family: '"Fira Code Variable", ui-monospace, SFMono-Regular, Menlo, monospace',
    preview: "const fn = (x) => x !== 0",
  },
]

/** Colour scheme; "system" follows the OS. */
export type Appearance = "system" | "dark" | "light"

export const APPEARANCES: { key: Appearance; label: string }[] = [
  { key: "system", label: "System" },
  { key: "dark", label: "Dark" },
  { key: "light", label: "Light" },
]

/** 3D city terrain / environment style. */
export type TerrainStyle = "plain" | "seawall" | "organic" | "plinth"

export const TERRAIN_STYLES: { key: TerrainStyle; label: string; hint: string }[] = [
  { key: "plain", label: "Infinite", hint: "Original endless asphalt grid" },
  { key: "seawall", label: "Harbor", hint: "Architectural concrete seawall & promenade" },
  { key: "organic", label: "Coastal", hint: "Organic shore, sandy slope & turquoise shallows" },
  { key: "plinth", label: "Diorama", hint: "Sculpted cliff plinth rising from deep water" },
]

/** Whether island styles wrap the city in one landmass or separate district clusters. */
export type IslandLayout = "single" | "archipelago"

export const ISLAND_LAYOUTS: { key: IslandLayout; label: string; hint: string }[] = [
  { key: "single", label: "Single Island", hint: "One landmass hugging the entire city" },
  { key: "archipelago", label: "Archipelago", hint: "Separate district islands linked by bridges" },
]

import type { IslandFolderDepth } from "@/lib/visualization/island-folder-depth"
export type { IslandFolderDepth }

interface SettingsState {
  appearance: Appearance
  setAppearance: (appearance: Appearance) => void
  terrainStyle: TerrainStyle
  setTerrainStyle: (style: TerrainStyle) => void
  islandLayout: IslandLayout
  setIslandLayout: (layout: IslandLayout) => void
  islandFolderDepth: IslandFolderDepth
  setIslandFolderDepth: (depth: IslandFolderDepth) => void
  showTrees: boolean
  setShowTrees: (on: boolean) => void
  fileIconTheme: FileIconTheme
  indentGuides: boolean
  /** Light highlighting for plain-text code blocks in Markdown. */
  textHighlight: boolean
  setTextHighlight: (on: boolean) => void
  uiFont: UiFont
  monoFont: MonoFont
  setFileIconTheme: (theme: FileIconTheme) => void
  setIndentGuides: (on: boolean) => void
  setUiFont: (font: UiFont) => void
  setMonoFont: (font: MonoFont) => void
}

/** UI preferences, kept on this device (localStorage). */
export const useSettings = create<SettingsState>()(
  persist(
    (set) => ({
      appearance: "system",
      setAppearance: (appearance) => set({ appearance }),
      terrainStyle: "seawall",
      setTerrainStyle: (terrainStyle) => set({ terrainStyle }),
      islandLayout: "archipelago",
      setIslandLayout: (islandLayout) => set({ islandLayout }),
      islandFolderDepth: 1,
      setIslandFolderDepth: (islandFolderDepth) => set({ islandFolderDepth }),
      showTrees: true,
      setShowTrees: (showTrees) => set({ showTrees }),
      fileIconTheme: "material",
      indentGuides: true,
      textHighlight: true,
      setTextHighlight: (textHighlight) => set({ textHighlight }),
      uiFont: "instrument",
      monoFont: "jetbrains",
      setFileIconTheme: (fileIconTheme) => set({ fileIconTheme }),
      setIndentGuides: (indentGuides) => set({ indentGuides }),
      setUiFont: (uiFont) => set({ uiFont }),
      setMonoFont: (monoFont) => set({ monoFont }),
    }),
    {
      name: "codecity-settings",
      version: 7,
      migrate: (persisted, version) => {
        const state = (persisted as Partial<SettingsState> | null) ?? {}
        const base =
          version < 4
            ? {
                ...state,
                fileIconTheme: "material" as FileIconTheme,
                uiFont: state.uiFont ?? ("instrument" as UiFont),
                monoFont: state.monoFont ?? ("jetbrains" as MonoFont),
              }
            : state
        const withTerrain =
          version < 5
            ? {
                ...base,
                terrainStyle: base.terrainStyle ?? ("seawall" as TerrainStyle),
                islandLayout: base.islandLayout ?? ("archipelago" as IslandLayout),
              }
            : base
        const withTrees =
          version < 6
            ? {
                ...withTerrain,
                showTrees: withTerrain.showTrees ?? true,
              }
            : withTerrain
        if (version < 7) {
          return {
            ...withTrees,
            islandLayout: "archipelago" as IslandLayout,
            showTrees: withTrees.showTrees ?? true,
          }
        }
        return withTrees
      },
    }
  )
)

/** The scheme actually in use: "dark" or "light". Follows the OS for "system". */
export function useResolvedTheme(): "dark" | "light" {
  const appearance = useSettings((s) => s.appearance)
  const [systemLight, setSystemLight] = useState(false)
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: light)")
    setSystemLight(media.matches)
    const onChange = () => setSystemLight(media.matches)
    media.addEventListener("change", onChange)
    return () => media.removeEventListener("change", onChange)
  }, [])
  if (appearance === "system") return systemLight ? "light" : "dark"
  return appearance
}

/** Puts the resolved scheme and selected fonts on <html>. Mount once. */
export function ThemeApplier() {
  const theme = useResolvedTheme()
  const uiFont = useSettings((s) => s.uiFont)
  const monoFont = useSettings((s) => s.monoFont)

  useEffect(() => {
    const root = document.documentElement
    root.dataset.theme = theme
    root.classList.toggle("dark", theme === "dark")
    root.style.colorScheme = theme
  }, [theme])

  useEffect(() => {
    const root = document.documentElement
    const ui = UI_FONTS.find((f) => f.key === uiFont) ?? UI_FONTS[0]
    const mono = MONO_FONTS.find((f) => f.key === monoFont) ?? MONO_FONTS[0]
    root.style.setProperty("--font-display", ui.family)
    root.style.setProperty("--font-reading", ui.family)
    root.style.setProperty("--font-sans", ui.family)
    root.style.setProperty("--font-mono-stack", mono.family)
    root.style.setProperty("--font-mono", mono.family)
  }, [uiFont, monoFont])

  return null
}
