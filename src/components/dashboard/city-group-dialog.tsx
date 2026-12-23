"use client"

import { useEffect, useMemo, useState } from "react"
import { Dialog, DialogContent, DialogTitle } from "@codecity/ui/components/dialog"
import { Button } from "@/components/base/buttons/button"
import { SearchField } from "@/components/base/search-field/search-field"
import { CheckIcon } from "@/components/ui/icons"
import { AppIcon } from "@/components/ui/app-icon"
import { ProjectIcon } from "@/components/project-icon"
import { ColorChoices } from "@/components/city/look-editor"
import type { CityGroup } from "@/lib/city-groups"
import type { Project } from "@/lib/projects"
import { MASCOT_COLORS } from "@/lib/visualization/mascot-characters"
import { cx } from "@/utils/cx"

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
  const [color, setColor] = useState<string>(MASCOT_COLORS[0].value)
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
      setColor(MASCOT_COLORS[0].value)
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

  const save = () => {
    if (!name.trim()) return
    onSave({ id: editingGroup?.id, name: name.trim(), color, projectIds: [...selected] })
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        className="sm:max-w-[560px]"
        bar={
          <>
            <DialogTitle className="sr-only">{editingGroup ? `Change ${editingGroup.name}` : "New group"}</DialogTitle>
            <span className="size-3 shrink-0 rounded-full" style={{ backgroundColor: color }} />
            <input
              aria-label="Name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && save()}
              placeholder="Name of the group"
              autoFocus
              maxLength={60}
              spellCheck={false}
              className="min-w-0 flex-1 bg-transparent text-[16px] text-text-primary outline-none placeholder:text-text-tertiary"
            />
          </>
        }
      >
        <div className="shrink-0 px-3 pt-3">
          <ColorChoices value={color} onChange={setColor} />
        </div>
        {projects.length > 6 && (
          <SearchField aria-label="Filter cities" placeholder="Filter" size="small" value={filter} onChange={setFilter} className="shrink-0 px-7 pt-2" />
        )}
        <div role="group" aria-label="Cities" className="min-h-0 overflow-y-auto px-3 pt-2 scroll-thin">
          {filteredProjects.length === 0 && <p className="px-4 py-3 text-[13px] text-(--muted)">No city matches</p>}
          {filteredProjects.map((project) => {
            const checked = selected.has(project.id)
            const shortName = project.name.split("/").pop() ?? project.name
            return (
              <button
                key={project.id}
                type="button"
                role="checkbox"
                aria-checked={checked}
                onClick={() => toggleProject(project.id)}
                className="flex h-10 w-full cursor-pointer items-center gap-3 rounded-[14px] px-4 text-left text-[13px] text-(--cream) transition-colors hover:bg-(--hover)"
              >
                <ProjectIcon name={shortName} repoUrl={project.repoUrl} className="size-5 shrink-0" />
                <span className="min-w-0 flex-1 truncate">{project.name}</span>
                <AppIcon icon={CheckIcon} className={cx("shrink-0 text-(--brand-ink)", !checked && "invisible")} />
              </button>
            )
          })}
        </div>
        <div className="flex shrink-0 items-center gap-4 px-5 pt-2 pb-5">
          <p className="min-w-0 flex-1 px-2 text-[13px] tabular-nums text-(--muted)">
            {selected.size === 0 ? "No cities chosen" : selected.size === 1 ? "1 city" : `${selected.size} cities`}
          </p>
          <Button disabled={!name.trim()} onClick={save}>
            {editingGroup ? "Save" : "Create group"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
