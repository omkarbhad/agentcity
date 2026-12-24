"use client"

import { useEffect, useMemo, useState } from "react"
import { useRouter } from "next/navigation"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Button } from "@/components/base/buttons/button"
import { CloseButton } from "@/components/base/buttons/close-button"
import { Counter } from "@/components/base/badges/counter"
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control"
import { AppIcon } from "@/components/ui/app-icon"
import { EmptyState } from "@/components/ui/empty-state"
import { ChevronDownIcon, ChevronRightIcon, LayoutGridIcon, ListIcon, PlusIcon } from "@/components/ui/icons"
import { SidebarPage } from "@/components/window-frame"
import { useCityGroups, type CityGroup } from "@/lib/city-groups"
import { forgetCityPictures } from "@/lib/city-thumbnail"
import { fetchProjects, type Project } from "@/lib/projects"
import { useSettings } from "@/lib/settings"
import { cancelProject, deleteProject as deleteProjectTauri, refreshAnalysis } from "@/lib/tauri"
import { cx } from "@/utils/cx"
import { shortNumber } from "@/lib/short-number"
import { CityCard, LIST_COLUMNS } from "./city-card"
import { CityGroupDialog } from "./city-group-dialog"

const GRID = "grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] items-start gap-4"

/** What the page asks for first, last and in between: work underway, finished cities, then the rest. */
const order = ({ status }: Project) => (status === "PROCESSING" || status === "PENDING" ? 0 : status === "COMPLETED" ? 1 : 2)

/** The cities of this machine. `groupId` narrows them to one group, picked in the sidebar. */
export function MyProjectsTab({ groupId, onCreateCity }: { groupId: string | null; onCreateCity: () => void }) {
  const queryClient = useQueryClient()
  const router = useRouter()
  const view = useSettings((s) => s.cityView)
  const setView = useSettings((s) => s.setCityView)
  const [groupDialogOpen, setGroupDialogOpen] = useState(false)
  const [editingGroup, setEditingGroup] = useState<CityGroup | null>(null)
  const [initialGroupProjects, setInitialGroupProjects] = useState<string[] | undefined>()

  const groups = useCityGroups((s) => s.groups)
  const hydrateGroups = useCityGroups((s) => s.hydrate)
  const createGroup = useCityGroups((s) => s.createGroup)
  const updateGroup = useCityGroups((s) => s.updateGroup)
  const deleteGroup = useCityGroups((s) => s.deleteGroup)
  const toggleProjectInGroup = useCityGroups((s) => s.toggleProjectInGroup)
  const toggleCollapsed = useCityGroups((s) => s.toggleCollapsed)
  const pruneDeletedProject = useCityGroups((s) => s.pruneDeletedProject)

  useEffect(() => {
    hydrateGroups()
  }, [hydrateGroups])

  const { data: projects = [], isLoading, isError, refetch } = useQuery<Project[]>({
    queryKey: ["projects"],
    queryFn: fetchProjects,
    refetchInterval: (query) => {
      const data = query.state.data as Project[] | undefined
      const hasActive = data?.some((p) => p.status === "PROCESSING" || p.status === "PENDING")
      return hasActive ? 5000 : false
    },
  })

  const [actionError, setActionError] = useState<string | null>(null)
  const [retryingIds, setRetryingIds] = useState<Set<string>>(() => new Set())

  // Work underway first, then finished cities, then what failed or was stopped
  const ordered = useMemo(() => [...projects].sort((a, b) => order(a) - order(b)), [projects])
  const underway = ordered.filter((p) => order(p) === 0)

  function errorText(err: unknown, fallback: string) {
    return err instanceof Error && err.message ? err.message : fallback
  }

  async function handleDelete(id: string) {
    setActionError(null)
    try {
      await deleteProjectTauri(id)
      queryClient.setQueryData<Project[]>(["projects"], (old) =>
        old ? old.filter((p) => p.id !== id) : []
      )
      queryClient.removeQueries({ queryKey: ["project-snapshot", id] })
      forgetCityPictures(id)
      pruneDeletedProject(id)
    } catch (err) {
      setActionError(`Could not remove city: ${errorText(err, "unknown error")}`)
    }
  }

  async function handleCancel(id: string) {
    setActionError(null)
    try {
      await cancelProject(id)
      // The backend keeps the project as CANCELLED, refetch so the card shows "stopped".
      await queryClient.invalidateQueries({ queryKey: ["projects"] })
    } catch (err) {
      setActionError(`Could not stop analysis: ${errorText(err, "unknown error")}`)
    }
  }

  async function handleRetry(project: Project) {
    setActionError(null)
    setRetryingIds((prev) => new Set(prev).add(project.id))
    try {
      await refreshAnalysis(project.id)
      queryClient.removeQueries({ queryKey: ["project-snapshot", project.id] })
      forgetCityPictures(project.id)
      await queryClient.invalidateQueries({ queryKey: ["projects"] })
    } catch (err) {
      setActionError(`Could not retry ${project.name}: ${errorText(err, "unknown error")}`)
    } finally {
      setRetryingIds((prev) => {
        const next = new Set(prev)
        next.delete(project.id)
        return next
      })
    }
  }

  const newCity = (
    <Button leadingIcon={PlusIcon} size="small" onClick={onCreateCity}>
      New city
    </Button>
  )

  if (isLoading) {
    return (
      <SidebarPage title="My cities" tools={newCity}>
        <div className={GRID} aria-busy="true" aria-label="Loading your cities">
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="aspect-[16/10] animate-pulse rounded-[18px] bg-(--bg-card)" style={{ animationDelay: `${i * 90}ms` }} />
          ))}
        </div>
      </SidebarPage>
    )
  }

  // A failed load must not look like an empty library
  if (projects.length === 0) {
    return (
      <SidebarPage title="My cities">
        {isError ? (
          <EmptyState
            tone="danger"
            title="Couldn't load your cities"
            description="The project list didn't load. Your cities are still saved; try again."
            action={<Button variant="secondary" size="small" onClick={() => refetch()}>Try again</Button>}
          />
        ) : (
          <EmptyState title="No cities yet" description="Build one from a GitHub repository or a folder on this computer." action={newCity} />
        )}
      </SidebarPage>
    )
  }

  const totalLines = projects.reduce((sum, p) => sum + (p.status === "COMPLETED" ? (p.lineCount ?? 0) : 0), 0)

  const openNewGroupDialog = (seedProjectId?: string) => {
    setEditingGroup(null)
    setInitialGroupProjects(seedProjectId ? [seedProjectId] : [])
    setGroupDialogOpen(true)
  }

  const openEditGroupDialog = (group: CityGroup) => {
    setEditingGroup(group)
    setInitialGroupProjects(undefined)
    setGroupDialogOpen(true)
  }

  /** `lead` puts the newest finished city first, with twice the room where the page has it. */
  function renderCollection(list: Project[], lead: boolean) {
    // Beside a single other city the large card would leave a hole below that one
    const large = lead && view === "grid" && list.length !== 2 ? list.find((p) => p.status === "COMPLETED") : undefined
    const cards = (large ? [large, ...list.filter((p) => p !== large)] : list).map((project, index) => (
      <CityCard
        key={project.id}
        project={project}
        queued={underway.indexOf(project) > 0}
        view={view}
        lead={project === large}
        groups={groups}
        retrying={retryingIds.has(project.id)}
        index={index}
        onRemove={handleDelete}
        onStop={handleCancel}
        onRetry={handleRetry}
        onToggleGroup={toggleProjectInGroup}
        onNewGroup={openNewGroupDialog}
      />
    ))
    if (view === "grid") {
      return (
        <div className="@container">
          <div className={GRID}>{cards}</div>
        </div>
      )
    }
    return (
      <div className="scroll-thin -mx-3 overflow-x-auto">
        <div className="min-w-[640px]">
          <div className={cx("h-8 px-3 text-[12px] text-(--dim)", LIST_COLUMNS)}>
            <span>City</span>
            <span className="text-right">Files</span>
            <span className="text-right">Lines</span>
            <span className="text-right">Added</span>
          </div>
          {cards}
        </div>
      </div>
    )
  }

  function renderGroup(group: CityGroup, collapsible: boolean) {
    const cities = ordered.filter((p) => group.projectIds.includes(p.id))
    const collapsed = collapsible && Boolean(group.collapsed)
    const name = (
      <>
        <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: group.color }} />
        <h2 className="text-[14px] font-medium text-(--cream)">{group.name}</h2>
        <Counter>{cities.length}</Counter>
      </>
    )
    return (
      <section key={group.id}>
        <div className="group/gh mb-4 flex h-8 items-center justify-between gap-2">
          {collapsible ? (
            <button
              type="button"
              onClick={() => toggleCollapsed(group.id)}
              aria-expanded={!collapsed}
              className="flex cursor-pointer items-center gap-2 text-left"
            >
              {name}
              <AppIcon icon={collapsed ? ChevronRightIcon : ChevronDownIcon} className="size-3 text-(--dim)" />
            </button>
          ) : (
            <div className="flex items-center gap-2">{name}</div>
          )}
          <div className={cx("flex items-center gap-1", collapsible && "opacity-0 transition-opacity focus-within:opacity-100 group-hover/gh:opacity-100")}>
            <Button variant="quiet" size="xs" onClick={() => openEditGroupDialog(group)} aria-label={`Edit ${group.name}`}>
              Edit
            </Button>
            <Button
              variant="quiet"
              size="xs"
              onClick={() => {
                deleteGroup(group.id)
                if (group.id === groupId) router.replace("/dashboard")
              }}
              aria-label={`Delete the group ${group.name}`}
              className="hover:text-(--sev-high)"
            >
              Delete
            </Button>
          </div>
        </div>
        {collapsed ? null : cities.length > 0 ? (
          renderCollection(cities, !collapsible)
        ) : (
          <p className="text-[13px] text-(--muted)">
            Nothing in this group yet. Right-click a city to add it, or{" "}
            <button
              type="button"
              onClick={() => openEditGroupDialog(group)}
              className="cursor-pointer text-(--cream) underline underline-offset-2"
            >
              pick some
            </button>
            .
          </p>
        )}
      </section>
    )
  }

  const activeGroup = groups.find((g) => g.id === groupId)
  const groupedIds = new Set(groups.flatMap((g) => g.projectIds))
  const ungroupedProjects = ordered.filter((p) => !groupedIds.has(p.id))

  return (
    <SidebarPage
      title="My cities"
      facts={
        <>
          <span>{projects.length === 1 ? "1 city" : `${projects.length} cities`}</span>
          {totalLines > 0 && <span>{shortNumber(totalLines)} lines of code</span>}
          {underway.length > 0 && <span>{underway.length} building</span>}
        </>
      }
      tools={
        <>
          <SegmentedControl
            aria-label="Layout"
            selectedKeys={new Set([view])}
            onSelectionChange={(keys) => {
              const first = [...keys][0]
              if (first === "grid" || first === "list") setView(first)
            }}
          >
            <SegmentedControlItem id="grid" className="h-7 px-2.5" aria-label="Grid view">
              <AppIcon icon={LayoutGridIcon} className="size-3.5" />
            </SegmentedControlItem>
            <SegmentedControlItem id="list" className="h-7 px-2.5" aria-label="List view">
              <AppIcon icon={ListIcon} className="size-3.5" />
            </SegmentedControlItem>
          </SegmentedControl>
          <Button variant="secondary" size="small" onClick={() => openNewGroupDialog()}>
            New group
          </Button>
          {newCity}
        </>
      }
    >
      {actionError && (
        <div role="alert" className="mb-6 flex items-center gap-2 rounded-[10px] bg-[color-mix(in_srgb,var(--sev-high)_10%,transparent)] px-3.5 py-2 text-[13px] text-(--sev-high)">
          <span className="min-w-0 flex-1 break-words">{actionError}</span>
          <CloseButton size="xs" onClick={() => setActionError(null)} aria-label="Dismiss error" title="Dismiss" className="text-(--sev-high)" />
        </div>
      )}

      {activeGroup ? (
        renderGroup(activeGroup, false)
      ) : groups.length > 0 ? (
        <div className="space-y-10">
          {groups.map((g) => renderGroup(g, true))}
          {ungroupedProjects.length > 0 && (
            <section>
              <div className="mb-4 flex h-8 items-center gap-2">
                <h2 className="text-[14px] font-medium text-(--cream)">Other cities</h2>
                <Counter>{ungroupedProjects.length}</Counter>
              </div>
              {renderCollection(ungroupedProjects, false)}
            </section>
          )}
        </div>
      ) : (
        renderCollection(ordered, true)
      )}

      <CityGroupDialog
        open={groupDialogOpen}
        onOpenChange={setGroupDialogOpen}
        projects={ordered}
        editingGroup={editingGroup}
        initialProjectIds={initialGroupProjects}
        onSave={({ id, name, color, projectIds }) => {
          if (id) updateGroup(id, { name, color, projectIds })
          else createGroup(name, color, projectIds)
        }}
      />
    </SidebarPage>
  )
}
