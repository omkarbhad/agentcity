export const EXPAND_ALL_LIMIT = 1500

export interface HiddenItemEntry {
  kind: "extension" | "path"
  value: string
  label: string
}

export interface HiddenItemsSummary {
  totalCount: number
  pathCount: number
  extensionCount: number
  items: HiddenItemEntry[]
}

export function getHiddenItemsSummary(
  hiddenPaths: ReadonlySet<string>,
  hiddenExtensions: ReadonlySet<string>
): HiddenItemsSummary {
  const extItems: HiddenItemEntry[] = [...hiddenExtensions]
    .sort((a, b) => a.localeCompare(b))
    .map((ext) => ({
      kind: "extension",
      value: ext,
      label: ext.startsWith(".") ? `*${ext}` : `*.${ext}`,
    }))
  const pathItems: HiddenItemEntry[] = [...hiddenPaths]
    .sort((a, b) => a.localeCompare(b))
    .map((p) => ({
      kind: "path",
      value: p,
      label: p,
    }))
  const items = [...extItems, ...pathItems]
  return {
    totalCount: items.length,
    pathCount: pathItems.length,
    extensionCount: extItems.length,
    items,
  }
}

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

export type FileTreeSortMode = "name-asc" | "name-desc" | "type"

export function compareTreeEntries(
  a: { name: string; isFile: boolean },
  b: { name: string; isFile: boolean },
  mode: FileTreeSortMode
): number {
  if (a.isFile !== b.isFile) return a.isFile ? 1 : -1
  if (mode === "name-desc") return b.name.localeCompare(a.name)
  if (mode === "type" && a.isFile) {
    const extA = a.name.includes(".") ? a.name.split(".").pop()!.toLowerCase() : ""
    const extB = b.name.includes(".") ? b.name.split(".").pop()!.toLowerCase() : ""
    if (extA !== extB) return extA.localeCompare(extB)
  }
  return a.name.localeCompare(b.name)
}

export function getRevealLabel(platform?: string): string {
  const value = (platform ?? (typeof navigator !== "undefined" ? navigator.platform : "")).toLowerCase()
  if (value.includes("mac")) return "Reveal in Finder"
  if (value.includes("win")) return "Show in Explorer"
  return "Show in folder"
}
