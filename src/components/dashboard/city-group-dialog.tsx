"use client"

import { useEffect, useMemo, useState } from "react"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@codecity/ui/components/dialog"
import { Button as BuiButton } from "@/components/base/buttons/button"
import { Input } from "@/components/base/input/input"
import { SearchField } from "@/components/base/search-field/search-field"
import { CheckIcon } from "@/components/ui/icons"
import { AppIcon } from "@/components/ui/app-icon"
import { ProjectIcon } from "@/components/project-icon"
import { CITY_GROUP_COLORS, type CityGroup } from "@/lib/city-groups"
import type { Project } from "@/lib/projects"

export function CityGroupDialog({
  open,
  onOpenChange,
  projects,
  editingGroup,
  initialProjectIds,
  onSave,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  projects: Project[]
  editingGroup: CityGroup | null
  initialProjectIds?: string[]
  onSave: (data: { id?: string; name: string; color: string; projectIds: string[] }) => void
}) {
  const [name, setName] = useState("")
  const [color, setColor] = useState<string>(CITY_GROUP_COLORS[0].value)
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [filter, setFilter] = useState("")

  useEffect(() => {
    if (!open) return
    if (editingGroup) {
      setName(editingGroup.name)
      setColor(editingGroup.color)
      setSelected(new Set(editingGroup.projectIds))
    } else {
      setName("")
      setColor(CITY_GROUP_COLORS[0].value)
      setSelected(new Set(initialProjectIds ?? []))
    }
    setFilter("")
  }, [open, editingGroup, initialProjectIds])

  const filteredProjects = useMemo(() => {
    const q = filter.trim().toLowerCase()
    if (!q) return projects
    return projects.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        (p.repoUrl ?? "").toLowerCase().includes(q),
    )
  }, [projects, filter])

  const toggleProject = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[460px] overflow-hidden rounded-[18px] border border-(--border-pixel) bg-(--bg) p-5 shadow-(--shadow-lg)">
        <DialogHeader>
          <DialogTitle className="text-[15px] font-semibold text-(--cream)">
            {editingGroup ? "Edit city group" : "Create city group"}
          </DialogTitle>
          <DialogDescription className="text-[12.5px] text-(--muted)">
            Cluster related codebases together on your dashboard.
          </DialogDescription>
        </DialogHeader>

        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (!name.trim()) return
            onSave({
              id: editingGroup?.id,
              name: name.trim(),
              color,
              projectIds: [...selected],
            })
            onOpenChange(false)
          }}
          className="space-y-4 pt-1"
        >
          <div className="space-y-2">
            <label className="text-[11.5px] font-medium text-(--muted)">Group name</label>
            <Input
              autoFocus
              value={name}
              onChange={setName}
              aria-label="Group name"
              placeholder="e.g. AI Agents, Eval Suites, Core Infra…"
            />
          </div>

          <div className="space-y-2">
            <label className="text-[11.5px] font-medium text-(--muted)">Accent color</label>
            <div className="flex items-center gap-2">
              {CITY_GROUP_COLORS.map((swatch) => {
                const active = color === swatch.value
                return (
                  <button
                    key={swatch.id}
                    type="button"
                    onClick={() => setColor(swatch.value)}
                    title={swatch.label}
                    aria-label={swatch.label}
                    aria-pressed={active}
                    className={`flex size-6 cursor-pointer items-center justify-center rounded-full transition-transform ${
                      active ? "scale-110 ring-2 ring-(--cream) ring-offset-2 ring-offset-(--bg)" : "hover:scale-105"
                    }`}
                    style={{ backgroundColor: swatch.value }}
                  >
                    {active && <AppIcon icon={CheckIcon} className="size-3 text-white" />}
                  </button>
                )
              })}
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-[11.5px] font-medium text-(--muted)">
                Cities ({selected.size} selected)
              </label>
              {selected.size > 0 && (
                <button
                  type="button"
                  onClick={() => setSelected(new Set())}
                  className="cursor-pointer text-[11px] text-(--muted) hover:text-(--cream)"
                >
                  Clear
                </button>
              )}
            </div>

            {projects.length > 6 && (
              <SearchField
                aria-label="Filter cities"
                placeholder="Filter cities…"
                size="small"
                shape="rounded"
                value={filter}
                onChange={setFilter}
              />
            )}

            <div className="max-h-52 space-y-0.5 overflow-y-auto rounded-[12px] border border-(--border-pixel) bg-(--bg-deep)/40 p-1.5 scroll-thin">
              {filteredProjects.length === 0 ? (
                <p className="px-2 py-4 text-center text-[12px] text-(--muted)">No matching cities</p>
              ) : (
                filteredProjects.map((project) => {
                  const checked = selected.has(project.id)
                  const shortName = project.name.split("/").pop() ?? project.name
                  return (
                    <button
                      key={project.id}
                      type="button"
                      onClick={() => toggleProject(project.id)}
                      className={`flex w-full cursor-pointer items-center gap-2 rounded-[8px] px-2 py-1.5 text-left text-[12.5px] transition-colors ${
                        checked
                          ? "bg-(--bg-raised) text-(--cream)"
                          : "text-(--cream-dark) hover:bg-(--bg-card) hover:text-(--cream)"
                      }`}
                    >
                      <span
                        className={`flex size-4 shrink-0 items-center justify-center rounded-[4px] border transition-colors ${
                          checked
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-(--border-light) bg-transparent"
                        }`}
                      >
                        {checked && <AppIcon icon={CheckIcon} className="size-2.5" />}
                      </span>
                      <ProjectIcon name={shortName} repoUrl={project.repoUrl} className="size-4 shrink-0" />
                      <span className="min-w-0 flex-1 truncate">{project.name}</span>
                    </button>
                  )
                })
              )}
            </div>
          </div>

          <DialogFooter className="gap-2 pt-1">
            <BuiButton type="button" variant="secondary" size="small" onClick={() => onOpenChange(false)}>
              Cancel
            </BuiButton>
            <BuiButton type="submit" variant="primary" size="small" disabled={!name.trim()}>
              {editingGroup ? "Save group" : "Create group"}
            </BuiButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
