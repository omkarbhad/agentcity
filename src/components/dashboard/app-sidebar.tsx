"use client"

import * as React from "react"
import { useRouter, usePathname } from "next/navigation"
import Link from "next/link"
import {
  Building2Icon,
  ChevronDownIcon,
  ChevronRightIcon,
  FlameIcon,
  FolderOpenIcon,
  GithubIcon,
  LogOutIcon,
  UserIcon,
} from "@/components/ui/icons"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { fetchProjects, type Project } from "@/lib/projects"
import { useCityGroups } from "@/lib/city-groups"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarGroup,
  SidebarTrigger,
  useSidebar,
} from "@codecity/ui/components/sidebar"
import { Counter } from "@/components/base/badges/counter"
import { IconButton } from "@/components/base/buttons/icon-button"
import { SpinnerGlyph } from "@/components/base/spinner/spinner"
import {
  enqueueAnalysis,
  githubGetUser,
  isTauri,
  listTrendingGithubRepos,
  logoutGithub,
} from "@/lib/tauri"
import { UpdateButton } from "@/components/dashboard/update-button"
import { AppIcon } from "@/components/ui/app-icon"
import { LogoMark } from "@/components/logo"
import { ProjectIcon } from "@/components/project-icon"
import { Button as BuiButton } from "@/components/base/buttons/button"
import { SidebarFrameNav, ThemeToggle, TRAFFIC_LIGHTS_HEIGHT, useReserveTrafficLights } from "@/components/window-frame"

function normalizeUrl(url: string | undefined): string {
  return (url ?? "").trim().toLowerCase().replace(/\.git$/, "").replace(/\/+$/, "")
}

function SidebarSection({
  label,
  badge,
  defaultOpen = true,
  more,
  children,
}: {
  label: string
  badge?: React.ReactNode
  defaultOpen?: boolean
  /** Shown under the items: a link to the full list. */
  more?: { href: string; label: string }
  children: React.ReactNode
}) {
  const [open, setOpen] = React.useState(defaultOpen)
  return (
    <SidebarGroup className="px-2 py-1">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="group/sec mb-1 flex h-6 w-full cursor-pointer items-center justify-between rounded-[7px] px-2 text-[11px] font-semibold uppercase tracking-[0.04em] text-(--muted) transition-colors hover:bg-(--bg-raised)/60 hover:text-(--cream-dark)"
      >
        <span className="flex items-center gap-1.5">
          {label}
          {badge}
        </span>
        <AppIcon
          icon={open ? ChevronDownIcon : ChevronRightIcon}
          className="size-3 text-(--dim) transition-colors group-hover/sec:text-(--muted)"
        />
      </button>
      {open && children}
      {open && more && (
        <Link
          href={more.href}
          className="mt-0.5 flex h-7 items-center gap-1 rounded-[8px] px-2 text-[12px] text-(--muted) transition-colors hover:bg-(--bg-raised)/75 hover:text-(--cream)"
        >
          {more.label}
          <AppIcon icon={ChevronRightIcon} className="size-3" />
        </Link>
      )}
    </SidebarGroup>
  )
}

export function AppSidebar({
  user,
  ...props
}: React.ComponentProps<typeof Sidebar> & {
  user?: { name: string | null; image: string | null; email?: string } | null
}) {
  const pathname = usePathname()
  const router = useRouter()
  const queryClient = useQueryClient()
  const reserveLights = useReserveTrafficLights()
  const { state, isMobile, setOpen } = useSidebar()
  const collapsed = state === "collapsed" && !isMobile
  const [sidebarError, setSidebarError] = React.useState<string | null>(null)

  const groups = useCityGroups((s) => s.groups)
  const hydrateGroups = useCityGroups((s) => s.hydrate)
  React.useEffect(() => {
    hydrateGroups()
  }, [hydrateGroups])

  const { data: githubUser = null } = useQuery({
    queryKey: ["me"],
    enabled: isTauri(),
    queryFn: async () => {
      const profile = await githubGetUser()
      if (!profile) return null
      return {
        name: profile.login,
        image: profile.avatar_url,
      }
    },
  })

  const activeUser = user ?? githubUser

  async function handleLogout(e: React.MouseEvent) {
    e.preventDefault()
    e.stopPropagation()
    await logoutGithub()
    await queryClient.invalidateQueries({ queryKey: ["me"] })
    await queryClient.invalidateQueries({ queryKey: ["github-user"] })
    queryClient.removeQueries({ queryKey: ["github-repos"] })
  }

  const isRepos = pathname.startsWith("/repos") || pathname.startsWith("/explore")
  const isDashboard = pathname.startsWith("/dashboard")
  const isBrowse = pathname.startsWith("/browse")
  const isTrending = pathname.startsWith("/trending")

  const { data: projects = [] } = useQuery<Project[]>({
    queryKey: ["projects"],
    queryFn: fetchProjects,
  })

  const completedProjects = React.useMemo(
    () => projects.filter((p) => p.status === "COMPLETED").slice(0, 6),
    [projects],
  )
  const activeCount = projects.filter((p) => p.status === "PROCESSING" || p.status === "PENDING").length

  const [queueingTrendingId, setQueueingTrendingId] = React.useState<number | null>(null)
  const { data: trendingRepos = [] } = useQuery({
    queryKey: ["github-trending-repos"],
    enabled: isTauri(),
    staleTime: 1000 * 60 * 30,
    queryFn: listTrendingGithubRepos,
  })

  // Deduplicate Trending against cities you've already built so the sidebar never repeats the same repos.
  const freshTrending = React.useMemo(() => {
    const existingUrls = new Set(projects.map((p) => normalizeUrl(p.repoUrl)))
    const existingNames = new Set(projects.map((p) => p.name.trim().toLowerCase()))
    const filtered = trendingRepos.filter(
      (r) =>
        !existingUrls.has(normalizeUrl(r.html_url)) &&
        !existingNames.has(r.full_name.trim().toLowerCase()),
    )
    return filtered.slice(0, 5)
  }, [trendingRepos, projects])

  async function handleTrendingClick(repo: { id: number; html_url: string }) {
    setQueueingTrendingId(repo.id)
    try {
      const result = await enqueueAnalysis(repo.html_url)
      await queryClient.invalidateQueries({ queryKey: ["projects"] })
      router.push(`/analyze?id=${encodeURIComponent(result.projectId)}`)
    } catch (err) {
      setSidebarError(err instanceof Error ? err.message : "Could not queue trending repo")
      setOpen(true)
    } finally {
      setQueueingTrendingId(null)
    }
  }

  // Collapsed icon rail
  if (collapsed) {
    const railButton = (active: boolean) =>
      `flex size-9 items-center justify-center rounded-[10px] transition-[color,background-color,transform] duration-150 active:scale-[0.97] ${
        active
          ? "bg-(--bg-raised) text-(--cream)"
          : "text-(--muted) hover:bg-(--bg-raised) hover:text-(--cream)"
      }`
    const group =
      "flex flex-col items-center gap-1 rounded-[14px] border border-(--border-pixel) bg-(--bg) p-1"
    return (
      <Sidebar variant="inset" collapsible="icon" {...props}>
        <div
          data-tauri-drag-region
          className="flex h-full flex-col items-center"
          style={{ paddingTop: reserveLights ? TRAFFIC_LIGHTS_HEIGHT + 6 : 4 }}
        >
          <nav aria-label="Pages" className={group}>
            <SidebarTrigger className={railButton(false)} title="Show sidebar" />
            <span className="h-px w-5 bg-(--border-pixel)" aria-hidden="true" />
            <Link
              href="/dashboard"
              title="My cities"
              aria-label="My cities"
              aria-current={isDashboard ? "page" : undefined}
              className={railButton(isDashboard)}
            >
              <AppIcon icon={Building2Icon} className="size-[17px]" />
            </Link>
            <Link
              href="/browse"
              title="File explorer"
              aria-label="File explorer"
              aria-current={isBrowse ? "page" : undefined}
              className={railButton(isBrowse)}
            >
              <AppIcon icon={FolderOpenIcon} className="size-[17px]" />
            </Link>
            <Link
              href="/trending"
              title="Trending"
              aria-label="Trending"
              aria-current={isTrending ? "page" : undefined}
              className={railButton(isTrending)}
            >
              <AppIcon icon={FlameIcon} className="size-[17px]" />
            </Link>
          </nav>
          <div data-tauri-drag-region className="flex-1" />
          <div className={group}>
            <div className="flex size-9 items-center justify-center">
              <ThemeToggle />
            </div>
            <Link
              href="/repos"
              title={activeUser?.name ? `${activeUser.name} · GitHub & repos` : "GitHub · Sign in & repos"}
              aria-label={activeUser?.name ? `${activeUser.name} GitHub profile and repos` : "GitHub profile and repos"}
              aria-current={isRepos ? "page" : undefined}
              className={railButton(isRepos)}
            >
              {activeUser?.image ? (
                <img
                  src={activeUser.image}
                  alt=""
                  className="size-6 rounded-full border border-(--border-pixel) object-cover"
                />
              ) : (
                <AppIcon icon={GithubIcon} className="size-[17px]" />
              )}
            </Link>
          </div>
        </div>
      </Sidebar>
    )
  }

  const navItemClass =
    "h-8.5 gap-2.5 rounded-[9px] px-2.5 text-[13px] font-medium text-(--cream-dark) transition-colors hover:bg-(--bg-raised)/75 hover:text-(--cream) data-[active=true]:bg-(--bg-raised) data-[active=true]:text-(--cream) [&_svg]:text-(--muted) data-[active=true]:[&_svg]:text-(--cream)"

  return (
    <Sidebar variant="inset" collapsible="icon" {...props}>
      {/* Clean BoardUI Header */}
      <SidebarHeader className="gap-0 p-0">
        <div
          data-tauri-drag-region
          className="-mt-1 flex h-[36px] items-center justify-end pr-1"
          style={{ paddingLeft: reserveLights ? 72 : 4 }}
        >
          <SidebarFrameNav />
        </div>
        <div className="flex items-center justify-between gap-2 px-3 pb-2.5 pt-0.5">
          <Link href="/dashboard" className="flex min-w-0 flex-1 items-center gap-2">
            <LogoMark className="size-5.5 shrink-0" />
            <span className="truncate text-[14.5px] font-semibold tracking-[-0.015em] text-(--cream)">
              Agentcity
            </span>
          </Link>
          <div className="flex shrink-0 items-center gap-0.5">
            <ThemeToggle />
            <UpdateButton />
          </div>
        </div>
      </SidebarHeader>

      <SidebarContent className="no-scrollbar gap-1 pt-0.5">
        {/* Primary Navigation */}
        <SidebarGroup className="px-2 pb-1.5">
          <SidebarMenu className="gap-0.5">
            <SidebarMenuItem>
              <SidebarMenuButton asChild isActive={isDashboard} className={navItemClass}>
                <Link href="/dashboard" className="flex items-center justify-between">
                  <span className="flex min-w-0 items-center gap-2.5">
                    <AppIcon icon={Building2Icon} className="size-4 shrink-0" />
                    <span className="truncate">My cities</span>
                  </span>
                  {activeCount > 0 ? (
                    <span className="flex items-center gap-1 text-[11px] text-primary">
                      <SpinnerGlyph size="xs" />
                      {activeCount}
                    </span>
                  ) : projects.length > 0 ? (
                    <Counter color="neutral">{projects.length}</Counter>
                  ) : null}
                </Link>
              </SidebarMenuButton>
            </SidebarMenuItem>

            <SidebarMenuItem>
              <SidebarMenuButton asChild isActive={isBrowse} className={navItemClass}>
                <Link href="/browse">
                  <AppIcon icon={FolderOpenIcon} className="size-4 shrink-0" />
                  <span className="truncate">File explorer</span>
                </Link>
              </SidebarMenuButton>
            </SidebarMenuItem>

            <SidebarMenuItem>
              <SidebarMenuButton asChild isActive={isTrending} className={navItemClass}>
                <Link href="/trending">
                  <AppIcon icon={FlameIcon} className="size-4 shrink-0" />
                  <span className="truncate">Trending</span>
                </Link>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarGroup>

        <div className="mx-3 border-t border-(--border-pixel)/60" />

        {/* City Groups (when any exist) */}
        {groups.length > 0 && (
          <SidebarSection label="Groups">
            <SidebarMenu className="gap-0.5">
              {groups.map((g) => (
                <SidebarMenuItem key={g.id}>
                  <SidebarMenuButton
                    asChild
                    className="h-7.5 rounded-[8px] px-2 text-[12.5px] text-(--cream-dark) transition-colors hover:bg-(--bg-raised)/75 hover:text-(--cream)"
                  >
                    <Link href="/dashboard" className="flex items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-2">
                        <span
                          className="size-2 shrink-0 rounded-full"
                          style={{ backgroundColor: g.color }}
                        />
                        <span className="truncate">{g.name}</span>
                      </span>
                      <span className="shrink-0 text-[11px] tabular-nums text-(--muted)">
                        {g.projectIds.length}
                      </span>
                    </Link>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarSection>
        )}

        {/* Recent Cities */}
        <SidebarSection label="Recent">
          <SidebarMenu className="gap-0.5">
            {completedProjects.map((project) => {
              const [owner, repo] = project.name.includes("/") ? project.name.split("/") : [null, project.name]
              return (
                <SidebarMenuItem key={project.id}>
                  <SidebarMenuButton
                    asChild
                    className="group h-7.5 rounded-[8px] px-2 text-[12.5px] text-(--cream-dark) transition-colors hover:bg-(--bg-raised)/75 hover:text-(--cream)"
                  >
                    <Link href={`/project?id=${encodeURIComponent(project.id)}`} className="flex items-center gap-2">
                      <ProjectIcon name={repo} repoUrl={project.repoUrl} className="size-4 shrink-0 rounded-[5px]" />
                      <span className="min-w-0 truncate">
                        {owner && <span className="text-(--muted)">{owner}/</span>}
                        <span className="font-medium text-(--cream)">{repo}</span>
                      </span>
                    </Link>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              )
            })}
            {completedProjects.length === 0 && (
              <p className="px-2 py-2 text-[11.5px] text-(--muted)">No cities yet</p>
            )}
          </SidebarMenu>
        </SidebarSection>

        {/* Trending (deduplicated against your existing cities) */}
        {freshTrending.length > 0 && (
          <SidebarSection
            label="Trending"
            badge={<AppIcon icon={FlameIcon} className="size-3 text-primary" />}
            more={{ href: "/trending", label: "See all trending" }}
          >
            <div className="space-y-0.5">
              {freshTrending.map((repo) => {
                const [owner, name] = repo.full_name.split("/")
                const isQueueing = queueingTrendingId === repo.id

                return (
                  <BuiButton
                    key={repo.id}
                    type="button"
                    variant="quiet"
                    size="small"
                    onClick={() => handleTrendingClick(repo)}
                    disabled={isQueueing}
                    aria-busy={isQueueing}
                    title={`Build a city from ${repo.full_name}`}
                    className="group h-7.5 w-full justify-start rounded-[8px] px-2 text-left text-[12.5px] font-normal text-(--cream-dark) hover:bg-(--bg-raised)/75 hover:text-(--cream) disabled:opacity-60 [&>span]:min-w-0 [&>span]:flex-1 [&>span]:justify-start"
                  >
                    {isQueueing ? (
                      <SpinnerGlyph size="xs" />
                    ) : (
                      <ProjectIcon
                        name={name}
                        repoUrl={repo.html_url}
                        imageUrl={`https://github.com/${encodeURIComponent(owner)}.png?size=64`}
                        className="size-4 shrink-0 rounded-[5px]"
                      />
                    )}
                    <span className="min-w-0 truncate">
                      <span className="text-(--muted)">{owner}/</span>
                      <span className="text-(--cream-dark) group-hover:text-(--cream)">{name}</span>
                    </span>
                  </BuiButton>
                )
              })}
            </div>
          </SidebarSection>
        )}
      </SidebarContent>

      {/* Unified GitHub Profile & Repos footer card */}
      <SidebarFooter className="border-t border-(--border-pixel)/60 p-2">
        {sidebarError && (
          <p className="mb-1.5 px-1 text-[11px] leading-4 text-(--sev-high)">{sidebarError}</p>
        )}
        <div
          className={`group/gh flex items-center gap-2 rounded-[11px] border p-1.5 transition-colors ${
            isRepos
              ? "border-(--border-light) bg-(--bg-raised)"
              : "border-(--border-pixel) bg-(--bg-card)/60 hover:border-(--border-light) hover:bg-(--bg-raised)/70"
          }`}
        >
          <Link
            href="/repos"
            aria-current={isRepos ? "page" : undefined}
            className="flex min-w-0 flex-1 items-center gap-2.5 px-1 py-0.5"
          >
            {activeUser?.image ? (
              <img
                src={activeUser.image}
                alt=""
                className="size-7 shrink-0 rounded-[8px] border border-(--border-pixel) object-cover"
              />
            ) : (
              <div className="flex size-7 shrink-0 items-center justify-center rounded-[8px] border border-(--border-pixel) bg-(--bg-raised) text-(--cream)">
                <AppIcon icon={activeUser?.name ? UserIcon : GithubIcon} className="size-4" />
              </div>
            )}
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-[12.5px] font-medium leading-tight text-(--cream)">
                {activeUser?.name ? activeUser.name : "GitHub"}
              </span>
              <span className="truncate text-[11px] leading-tight text-(--muted)">
                {activeUser?.name ? "Profile & repos" : "Sign in & repos"}
              </span>
            </div>
            {!activeUser?.name && (
              <AppIcon icon={ChevronRightIcon} className="size-3.5 shrink-0 text-(--muted)" />
            )}
          </Link>
          {activeUser?.name && (
            <IconButton
              icon={LogOutIcon}
              size="small"
              onClick={handleLogout}
              title="Sign out of GitHub"
              aria-label="Sign out of GitHub"
              className="size-6 shrink-0 border-transparent bg-transparent text-(--muted) opacity-0 transition-opacity hover:bg-(--bg-card) hover:text-(--cream) group-hover/gh:opacity-100 focus:opacity-100"
            />
          )}
        </div>
      </SidebarFooter>
    </Sidebar>
  )
}
