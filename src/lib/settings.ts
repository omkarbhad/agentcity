"use client"

import { useEffect, useState } from "react"
import { create } from "zustand"
import { persist } from "zustand/middleware"
import type { SpeechSettings } from "@/lib/speech"
import { DEFAULT_ORDER, type FileOrder, type FileTreeSortMode, type GroupBy } from "@/lib/file-order"
import { CHARACTERS, MASCOT_COLORS } from "@/lib/visualization/mascot-characters"

/** Primary UI font. */
export type UiFont = "instrument" | "inter" | "geist" | "jakarta" | "system"

export const UI_FONTS: { key: UiFont; label: string; family: string }[] = [
  {
    key: "instrument",
    label: "Instrument Sans",
    family: 'var(--font-instrument), -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif',
  },
  {
    key: "geist",
    label: "Geist",
    family: 'var(--font-geist-sans), -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif',
  },
  {
    key: "inter",
    label: "Inter",
    family: 'var(--font-inter), -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif',
  },
  {
    key: "jakarta",
    label: "Plus Jakarta",
    family: '"Plus Jakarta Sans Variable", -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif',
  },
  {
    key: "system",
    label: "SF Pro / System",
    family: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif',
  },
]

/** Monospace / code font. */
export type MonoFont = "jetbrains" | "geistMono" | "sfMono" | "ibmPlex" | "firaCode"

export const MONO_FONTS: { key: MonoFont; label: string; family: string }[] = [
  {
    key: "jetbrains",
    label: "JetBrains Mono",
    family: '"JetBrains Mono Variable", ui-monospace, SFMono-Regular, Menlo, monospace',
  },
  {
    key: "geistMono",
    label: "Geist Mono",
    family: 'var(--font-geist-mono), ui-monospace, SFMono-Regular, Menlo, monospace',
  },
  {
    key: "sfMono",
    label: "SF Mono",
    family: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
  },
  {
    key: "ibmPlex",
    label: "IBM Plex Mono",
    family: '"IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
  },
  {
    key: "firaCode",
    label: "Fira Code",
    family: '"Fira Code Variable", ui-monospace, SFMono-Regular, Menlo, monospace',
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
  { key: "plain", label: "Infinite", hint: "Open ground without a shore" },
  { key: "seawall", label: "Harbor", hint: "Islands behind a stone quay" },
  { key: "organic", label: "Coastal", hint: "Islands with sand and shallow water" },
  { key: "plinth", label: "Diorama", hint: "Islands on cliffs in deep water" },
]

/** Whether island styles wrap the city in one landmass or separate district clusters. */
export type IslandLayout = "single" | "archipelago"

export const ISLAND_LAYOUTS: { key: IslandLayout; label: string; hint: string }[] = [
  { key: "single", label: "One island", hint: "The whole project on one island" },
  { key: "archipelago", label: "One per folder", hint: "Every folder gets its own island, joined by bridges" },
]

import type { IslandFolderDepth } from "@/lib/visualization/island-folder-depth"
export type { IslandFolderDepth }

/** How deep folders become islands of their own. */
export const FOLDER_DEPTHS: { key: `${IslandFolderDepth}`; label: string; hint: string }[] = [
  { key: "1", label: "1 level", hint: "Top-level folders become islands" },
  { key: "2", label: "2 levels", hint: "Folders up to 2 levels deep become islands" },
  { key: "3", label: "3 levels", hint: "Folders up to 3 levels deep become islands" },
]

/** What the assistant is called and how it looks. The light in its message box has the same colour. */
export interface CodyLook {
  name: string
  color: string
  icon: string
}

interface SettingsState {
  cody: CodyLook
  setCody: (change: Partial<CodyLook>) => void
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
  /** The sidebar on the left of every page, and the file details that open on the right with a selected building. */
  sidebarOpen: boolean
  setSidebarOpen: (open: boolean) => void
  detailsOpen: boolean
  setDetailsOpen: (open: boolean) => void
  /** How the home page shows the cities. */
  cityView: "grid" | "list"
  setCityView: (view: "grid" | "list") => void
  /** How the file manager and its tree sort files, and the headings the file manager puts them under. */
  fileOrder: FileOrder
  setFileOrder: (order: FileOrder) => void
  fileGroups: GroupBy
  setFileGroups: (groups: GroupBy) => void
  /** How the files of a project are sorted beside its city. */
  treeSort: FileTreeSortMode
  setTreeSort: (mode: FileTreeSortMode) => void
  indentGuides: boolean
  /** Light highlighting for plain-text code blocks in Markdown. */
  textHighlight: boolean
  setTextHighlight: (on: boolean) => void
  uiFont: UiFont
  monoFont: MonoFont
  setIndentGuides: (on: boolean) => void
  setUiFont: (font: UiFont) => void
  setMonoFont: (font: MonoFont) => void
  /** The language Markdown is translated into with one click, and the model that does it. Empty: ask, and Cody's. */
  translateTo: string
  setTranslateTo: (code: string) => void
  translateModel: string
  setTranslateModel: (model: string) => void
  /** The voice that reads files aloud. */
  speech: SpeechSettings
  setSpeech: (change: Partial<SpeechSettings>) => void
  /** Ask GitHub for a newer version of the app by itself. */
  checkForUpdates: boolean
  setCheckForUpdates: (on: boolean) => void
}

/** UI preferences, kept on this device (localStorage). */
export const useSettings = create<SettingsState>()(
  persist(
    (set) => ({
      cody: { name: "Cody", color: MASCOT_COLORS[0].value, icon: CHARACTERS[0].id },
      setCody: (change) => set(({ cody }) => ({ cody: { ...cody, ...change } })),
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
      sidebarOpen: true,
      setSidebarOpen: (sidebarOpen) => set({ sidebarOpen }),
      detailsOpen: true,
      setDetailsOpen: (detailsOpen) => set({ detailsOpen }),
      cityView: "grid",
      setCityView: (cityView) => set({ cityView }),
      fileOrder: DEFAULT_ORDER,
      setFileOrder: (fileOrder) => set({ fileOrder }),
      fileGroups: "none",
      setFileGroups: (fileGroups) => set({ fileGroups }),
      treeSort: "name-asc",
      setTreeSort: (treeSort) => set({ treeSort }),
      indentGuides: true,
      textHighlight: true,
      setTextHighlight: (textHighlight) => set({ textHighlight }),
      uiFont: "instrument",
      monoFont: "jetbrains",
      setIndentGuides: (indentGuides) => set({ indentGuides }),
      setUiFont: (uiFont) => set({ uiFont }),
      setMonoFont: (monoFont) => set({ monoFont }),
      translateTo: "",
      setTranslateTo: (translateTo) => set({ translateTo }),
      translateModel: "",
      setTranslateModel: (translateModel) => set({ translateModel }),
      speech: { source: "computer", rate: 1, systemVoice: "", provider: { model: "", voice: "" }, server: { url: "", model: "", voice: "" } },
      setSpeech: (change) => set(({ speech }) => ({ speech: { ...speech, ...change } })),
      checkForUpdates: true,
      setCheckForUpdates: (checkForUpdates) => set({ checkForUpdates }),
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

/** What the assistant is called. */
export const useCodyName = () => useSettings((s) => s.cody.name.trim() || "Cody")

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

/** Puts the resolved scheme, Cody's light and the selected fonts on <html>. Mount once. */
export function ThemeApplier() {
  const theme = useResolvedTheme()
  const uiFont = useSettings((s) => s.uiFont)
  const monoFont = useSettings((s) => s.monoFont)
  const light = useSettings((s) => MASCOT_COLORS.find(({ value }) => value === s.cody.color)?.id)

  useEffect(() => {
    document.documentElement.dataset.light = light ?? "red"
  }, [light])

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
