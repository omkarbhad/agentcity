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
