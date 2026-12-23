import { compareNames, type FileTreeSortMode } from "@/lib/file-order"

export const EXPAND_ALL_LIMIT = 1500

export interface ExpandCollapseState {
  canExpandAll: boolean
  canCollapseAll: boolean
  overLimit: boolean
  disabledReason: string | null
}

export function getExpandCollapseState(
  allFolderPaths: readonly string[],
  expandedFolders: ReadonlySet<string>,
  rootExpanded: boolean,
  limit: number = EXPAND_ALL_LIMIT
): ExpandCollapseState {
  const canCollapseAll = rootExpanded || expandedFolders.size > 0
  if (allFolderPaths.length > limit) {
    return {
      canExpandAll: false,
      canCollapseAll,
      overLimit: true,
      disabledReason: `Expand all is disabled above ${limit} folders`,
    }
  }
  // Nothing loaded: expanding would change nothing, so the button is off.
  if (allFolderPaths.length === 0) {
    return { canExpandAll: false, canCollapseAll, overLimit: false, disabledReason: null }
  }
  const allExpanded = rootExpanded && allFolderPaths.every((folder) => expandedFolders.has(folder))
  return {
    canExpandAll: !allExpanded,
    canCollapseAll,
    overLimit: false,
    disabledReason: null,
  }
}

export interface RootToggleAction { action: "expand" | "collapse"; disabled: boolean; title: string }
export interface RootHeaderModel { showHiddenBadge: boolean; toolbarSticky: boolean }

export function getRootToggleAction(state: ExpandCollapseState): RootToggleAction {
  if (state.canCollapseAll) return { action: "collapse", disabled: false, title: "Collapse all folders" }
  if (state.overLimit) return { action: "expand", disabled: true, title: state.disabledReason ?? `Expand all is disabled above ${EXPAND_ALL_LIMIT} folders` }
  if (state.canExpandAll) return { action: "expand", disabled: false, title: "Expand all folders" }
  return { action: "expand", disabled: true, title: "No folders to expand" }
}

export function shouldShowPathActions(path: string): boolean { return path.trim().length > 0 }

export function getRootHeaderModel(input: { hiddenCount: number; multiSelectMode: boolean; multiSelectedCount: number; hiddenMenuOpen: boolean }): RootHeaderModel {
  return { showHiddenBadge: input.hiddenCount > 0, toolbarSticky: input.multiSelectMode || input.multiSelectedCount > 0 || input.hiddenMenuOpen }
}

interface SortedNode { name: string; isFile: boolean; lines?: number }

export function compareTreeEntries(a: SortedNode, b: SortedNode, mode: FileTreeSortMode): number {
  if (a.isFile !== b.isFile) return a.isFile ? 1 : -1
  if (mode === "name-desc") return compareNames(b.name, a.name)
  if (mode === "lines" && a.lines !== b.lines) return (b.lines ?? 0) - (a.lines ?? 0)
  if (mode === "type" && a.isFile) {
    const ending = (name: string) => (name.includes(".") ? name.split(".").pop()!.toLowerCase() : "")
    const byEnding = compareNames(ending(a.name), ending(b.name))
    if (byEnding !== 0) return byEnding
  }
  return compareNames(a.name, b.name)
}

export function getRevealLabel(platform?: string): string {
  const value = (platform ?? (typeof navigator !== "undefined" ? navigator.platform : "")).toLowerCase()
  if (value.includes("mac")) return "Reveal in Finder"
  if (value.includes("win")) return "Show in Explorer"
  return "Show in folder"
}
