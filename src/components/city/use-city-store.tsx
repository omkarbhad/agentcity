"use client"

import { create } from "zustand"
import type { LayoutMode } from "@/lib/types/city"

export type VisualizationMode =
  | "dependencies"
  | "complexity"
  | "unused"
  | "filesize"
  | "types"

export type ViewDimension = "2d" | "3d" | "network"

interface CodeViewerState {
  filePath: string
  functionName: string | null
}

interface CityState {
  selectedFile: string | null
  selectedIndex: number | null
  hoveredFile: string | null
  hoveredIndex: number | null
  visualizationMode: VisualizationMode
  viewDimension: ViewDimension
  layoutMode: LayoutMode
  searchQuery: string
  hiddenExtensions: Set<string>
  hiddenPaths: Set<string>
  showBuildingLabels: boolean
  /** Agent mode: show which coding agents are working in the project, and on what. */
  agentMode: boolean
  /** Render 3D/2D Sky-Arc trails between files touched by agents. */
  showAgentTrails: boolean
  /** Include read/search hops in agent trails (when false, edit/create/delete hops only). */
  agentTrailIncludeReads: boolean
  /** Focus a single agent session ID, or null to show all visible sessions. */
  selectedAgentSessionId: string | null
  /** Agent profile IDs toggled off in the Agents panel filter chips. */
  hiddenAgentIds: Set<string>
  /** Replay step index (null = live head). */
  agentTrailCursor: number | null
  highlightedFiles: Set<string>
  repoUrl: string
  codeViewer: CodeViewerState | null
  setHighlightedFiles: (files: string[]) => void
  setRepoUrl: (url: string) => void
  selectFile: (path: string | null, index?: number | null) => void
  hoverFile: (path: string | null, index?: number | null) => void
  setMode: (mode: VisualizationMode) => void
  setViewDimension: (dim: ViewDimension) => void
  setLayoutMode: (mode: LayoutMode) => void
  setSearch: (query: string) => void
  toggleExtension: (ext: string) => void
  showAllExtensions: () => void
  hideAllExtensions: (allExts: string[]) => void
  togglePathVisibility: (path: string) => void
  showAllPaths: () => void
  toggleBuildingLabels: () => void
  setAgentMode: (on: boolean) => void
  setShowAgentTrails: (show: boolean) => void
  setAgentTrailIncludeReads: (include: boolean) => void
  setSelectedAgentSessionId: (sessionId: string | null) => void
  toggleHiddenAgentId: (agentId: string) => void
  setAgentTrailCursor: (cursor: number | null) => void
  openCodeViewer: (filePath: string, functionName?: string | null) => void
  closeCodeViewer: () => void
  resetProjectState: () => void
}

export const useCityStore = create<CityState>((set) => ({
  selectedFile: null,
  selectedIndex: null,
  hoveredFile: null,
  hoveredIndex: null,
  visualizationMode: "dependencies",
  viewDimension: "3d",
  layoutMode: "folder",
  searchQuery: "",
  hiddenExtensions: new Set<string>(),
  hiddenPaths: new Set<string>(),
  showBuildingLabels: true,
  agentMode: false,
  showAgentTrails: true,
  agentTrailIncludeReads: true,
  selectedAgentSessionId: null,
  hiddenAgentIds: new Set<string>(),
  agentTrailCursor: null,
  highlightedFiles: new Set<string>(),
  repoUrl: "",
  codeViewer: null,
  setHighlightedFiles: (files) => set({ highlightedFiles: new Set(files) }),
  setRepoUrl: (url) => set({ repoUrl: url }),
  selectFile: (path, index = null) =>
    set((state) => {
      const nextIndex = index ?? null
      if (state.selectedFile === path && state.selectedIndex === nextIndex) return state
      return { selectedFile: path, selectedIndex: nextIndex }
    }),
  hoverFile: (path, index = null) =>
    set((state) => {
      const nextIndex = index ?? null
      if (state.hoveredFile === path && state.hoveredIndex === nextIndex) return state
      return { hoveredFile: path, hoveredIndex: nextIndex }
    }),
  setMode: (mode) => set({ visualizationMode: mode }),
  setViewDimension: (dim) => set({ viewDimension: dim }),
  setLayoutMode: (mode) => set({ layoutMode: mode }),
  setSearch: (query) => set({ searchQuery: query }),
  toggleExtension: (ext) =>
    set((state) => {
      const next = new Set(state.hiddenExtensions)
      if (next.has(ext)) next.delete(ext)
      else next.add(ext)
      return { hiddenExtensions: next }
    }),
  showAllExtensions: () => set({ hiddenExtensions: new Set<string>() }),
  hideAllExtensions: (allExts) => set({ hiddenExtensions: new Set(allExts) }),
  togglePathVisibility: (path) =>
    set((state) => {
      const next = new Set(state.hiddenPaths)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return { hiddenPaths: next }
    }),
  showAllPaths: () => set({ hiddenPaths: new Set<string>() }),
  toggleBuildingLabels: () =>
    set((state) => ({ showBuildingLabels: !state.showBuildingLabels })),
  setAgentMode: (on) => set({ agentMode: on }),
  setShowAgentTrails: (show) => set({ showAgentTrails: show }),
  setAgentTrailIncludeReads: (include) => set({ agentTrailIncludeReads: include }),
  setSelectedAgentSessionId: (sessionId) => set({ selectedAgentSessionId: sessionId }),
  toggleHiddenAgentId: (agentId) =>
    set((state) => {
      const next = new Set(state.hiddenAgentIds)
      if (next.has(agentId)) next.delete(agentId)
      else next.add(agentId)
      return { hiddenAgentIds: next }
    }),
  setAgentTrailCursor: (cursor) => set({ agentTrailCursor: cursor }),
  openCodeViewer: (filePath, functionName = null) =>
    set({ codeViewer: { filePath, functionName: functionName ?? null } }),
  closeCodeViewer: () => set({ codeViewer: null }),
  resetProjectState: () =>
    set({
      selectedFile: null,
      selectedIndex: null,
      hoveredFile: null,
      hoveredIndex: null,
      searchQuery: "",
      hiddenExtensions: new Set<string>(),
      hiddenPaths: new Set<string>(),
      highlightedFiles: new Set<string>(),
      selectedAgentSessionId: null,
      agentTrailCursor: null,
      codeViewer: null,
    }),
}))

/**
 * Check if a file path is hidden — either directly or via an ancestor folder.
 */
export function isPathHidden(filePath: string, hiddenPaths: Set<string>): boolean {
  if (hiddenPaths.size === 0) return false
  if (hiddenPaths.has(filePath)) return true
  const segments = filePath.split("/")
  for (let i = 1; i < segments.length; i++) {
    if (hiddenPaths.has(segments.slice(0, i).join("/"))) return true
  }
  return false
}
