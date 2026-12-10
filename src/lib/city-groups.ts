"use client"

import { create } from "zustand"

export interface CityGroup {
  id: string
  name: string
  color: string
  projectIds: string[]
  collapsed?: boolean
}

export const CITY_GROUP_COLORS = [
  { id: "crimson", label: "Crimson", value: "#dc2626" },
  { id: "amber", label: "Amber", value: "#d97706" },
  { id: "emerald", label: "Emerald", value: "#059669" },
  { id: "sky", label: "Sky", value: "#0284c7" },
  { id: "indigo", label: "Indigo", value: "#4f46e5" },
  { id: "rose", label: "Rose", value: "#e11d48" },
  { id: "slate", label: "Slate", value: "#64748b" },
] as const

const STORAGE_KEY = "agentcity:city-groups"

function loadGroups(): CityGroup[] {
  if (typeof window === "undefined") return []
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (g): g is CityGroup =>
        Boolean(g) &&
        typeof g.id === "string" &&
        typeof g.name === "string" &&
        typeof g.color === "string" &&
        Array.isArray(g.projectIds),
    )
  } catch {
    return []
  }
}

function saveGroups(groups: CityGroup[]) {
  if (typeof window === "undefined") return
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(groups))
  } catch {
    // ignore storage quota errors
  }
}

interface CityGroupState {
  groups: CityGroup[]
  hydrated: boolean
  hydrate: () => void
  createGroup: (name: string, color: string, projectIds?: string[]) => CityGroup
  updateGroup: (id: string, patch: { name?: string; color?: string; projectIds?: string[] }) => void
  deleteGroup: (id: string) => void
  toggleProjectInGroup: (groupId: string, projectId: string) => void
  toggleCollapsed: (id: string) => void
  pruneDeletedProject: (projectId: string) => void
}

export const useCityGroups = create<CityGroupState>()((set, get) => ({
  groups: [],
  hydrated: false,
  hydrate: () => {
    if (get().hydrated) return
    set({ groups: loadGroups(), hydrated: true })
  },
  createGroup: (name, color, projectIds = []) => {
    const trimmed = name.trim() || "Untitled group"
    const group: CityGroup = {
      id: `cg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: trimmed,
      color,
      projectIds: [...new Set(projectIds)],
      collapsed: false,
    }
    const next = [...get().groups, group]
    saveGroups(next)
    set({ groups: next, hydrated: true })
    return group
  },
  updateGroup: (id, patch) => {
    const next = get().groups.map((g) => {
      if (g.id !== id) return g
      return {
        ...g,
        name: patch.name !== undefined ? patch.name.trim() || g.name : g.name,
        color: patch.color ?? g.color,
        projectIds: patch.projectIds !== undefined ? [...new Set(patch.projectIds)] : g.projectIds,
      }
    })
    saveGroups(next)
    set({ groups: next })
  },
  deleteGroup: (id) => {
    const next = get().groups.filter((g) => g.id !== id)
    saveGroups(next)
    set({ groups: next })
  },
  toggleProjectInGroup: (groupId, projectId) => {
    const next = get().groups.map((g) => {
      if (g.id !== groupId) return g
      const has = g.projectIds.includes(projectId)
      return {
        ...g,
        projectIds: has
          ? g.projectIds.filter((id) => id !== projectId)
          : [...g.projectIds, projectId],
      }
    })
    saveGroups(next)
    set({ groups: next })
  },
  toggleCollapsed: (id) => {
    const next = get().groups.map((g) => (g.id === id ? { ...g, collapsed: !g.collapsed } : g))
    saveGroups(next)
    set({ groups: next })
  },
  pruneDeletedProject: (projectId) => {
    const curr = get().groups
    if (!curr.some((g) => g.projectIds.includes(projectId))) return
    const next = curr.map((g) => ({
      ...g,
      projectIds: g.projectIds.filter((id) => id !== projectId),
    }))
    saveGroups(next)
    set({ groups: next })
  },
}))
