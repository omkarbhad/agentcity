"use client"

import * as React from "react"
import { usePathname, useRouter } from "next/navigation"
import Link from "next/link"
import {
  Building2Icon,
  ChevronDownIcon,
  ChevronRightIcon,
  FlameIcon,
  FolderOpenIcon,
  GithubIcon,
  LogOutIcon,
  SettingsIcon,
} from "@/components/ui/icons"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { openSettings } from "@/lib/open-settings"
import { fetchProjects, type Project } from "@/lib/projects"
import { useCityGroups } from "@/lib/city-groups"
import { Sidebar, SidebarTrigger, useSidebar } from "@codecity/ui/components/sidebar"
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
import { BELOW_WINDOW_BUTTONS, BESIDE_WINDOW_BUTTONS, shellIconButton, ThemeToggle, useReserveTrafficLights } from "@/components/window-frame"
import { cx } from "@/utils/cx"

function normalizeUrl(url: string | undefined): string {
  return (url ?? "").trim().toLowerCase().replace(/\.git$/, "").replace(/\/+$/, "")
}

/** One line of the sidebar, for a link or a button. The page you are on keeps its pane, with a red icon. */
const row =
  "flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-full px-3 text-left text-[13px] text-(--muted) transition-colors hover:bg-(--hover) hover:text-(--cream) aria-[current=page]:bg-(--selected) aria-[current=page]:text-(--cream) aria-[current=page]:[&>svg]:text-(--brand-ink) disabled:cursor-default disabled:opacity-60"

/** The same line as a round icon, in the closed sidebar. */
const railItem =
  "flex size-9 items-center justify-center rounded-full text-(--muted) transition-colors hover:bg-(--hover) hover:text-(--cream) aria-[current=page]:bg-(--selected) aria-[current=page]:text-(--brand-ink)"

const PAGES = [
  { href: "/dashboard", label: "My cities", icon: Building2Icon },
  { href: "/browse", label: "File explorer", icon: FolderOpenIcon },
  { href: "/trending", label: "Trending", icon: FlameIcon },
] as const

function SidebarSection({ label, children }: { label: string; children: React.ReactNode }) {
  const [open, setOpen] = React.useState(true)
  return (
    <section>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="group/sec flex h-8 w-full cursor-pointer items-center gap-1 rounded-full px-3 text-[12px] text-(--dim) transition-colors hover:text-(--cream)"
      >
        {label}
        <AppIcon
          icon={open ? ChevronDownIcon : ChevronRightIcon}
          className={cx("size-3 transition-opacity", open && "opacity-0 group-hover/sec:opacity-100 group-focus-visible/sec:opacity-100")}
        />
      </button>
      {open && children}
    </section>
  )
}

/** owner/repo, with the owner quieter than the name. */
function RepoName({ name }: { name: string }) {
  const slash = name.indexOf("/")
  return (
    <span className="min-w-0 truncate">
      {slash > 0 && <span className="text-(--dim)">{name.slice(0, slash + 1)}</span>}
      <span className="text-(--cream)">{name.slice(slash + 1)}</span>
    </span>
  )
}

export function AppSidebar({ activeGroupId }: { activeGroupId?: string | null }) {
  const pathname = usePathname()
  const router = useRouter()
  const queryClient = useQueryClient()
  const reserveLights = useReserveTrafficLights()
  const { open, isMobile, setOpen } = useSidebar()
  const collapsed = !open && !isMobile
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

  async function handleLogout(e: React.MouseEvent) {
    e.preventDefault()
    e.stopPropagation()
    await logoutGithub()
    await queryClient.invalidateQueries({ queryKey: ["me"] })
    await queryClient.invalidateQueries({ queryKey: ["github-user"] })
    queryClient.removeQueries({ queryKey: ["github-repos"] })
  }

  const isRepos = pathname.startsWith("/repos") || pathname.startsWith("/explore")
  const isCurrent = (href: string) => pathname.startsWith(href) && !(href === "/dashboard" && activeGroupId)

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

  const accountIcon = githubUser?.image ? (
    <img src={githubUser.image} alt="" className="size-5 shrink-0 rounded-full object-cover" />
  ) : (
    <AppIcon icon={GithubIcon} className="size-4 shrink-0" />
  )

  // Closed: a rail with the pages and the account
  if (collapsed) {
    return (
      <Sidebar>
        <div
          data-tauri-drag-region
          className="flex h-full flex-col items-center gap-1 pb-3"
          style={{ paddingTop: reserveLights ? BELOW_WINDOW_BUTTONS : 10 }}
        >
          <SidebarTrigger title="Show sidebar" className="mb-2" />
          <nav aria-label="Pages" className="flex flex-col items-center gap-1">
            {PAGES.map(({ href, label, icon }) => (
              <Link
                key={href}
                href={href}
                title={label}
                aria-label={label}
                aria-current={isCurrent(href) ? "page" : undefined}
                className={railItem}
              >
                <AppIcon icon={icon} className="size-[17px]" />
              </Link>
            ))}
          </nav>
          <div data-tauri-drag-region className="flex-1" />
          <button type="button" title="Settings (⌘,)" aria-label="Settings" onClick={() => openSettings()} className={cx(railItem, "cursor-pointer")}>
            <AppIcon icon={SettingsIcon} className="size-[17px]" />
          </button>
          <ThemeToggle />
          <Link
            href="/repos"
            title={githubUser?.name ? `${githubUser.name} on GitHub` : "Sign in to GitHub"}
            aria-label={githubUser?.name ? `${githubUser.name} on GitHub` : "Sign in to GitHub"}
            aria-current={isRepos ? "page" : undefined}
            className={railItem}
          >
            {accountIcon}
          </Link>
        </div>
      </Sidebar>
    )
  }

  return (
    <Sidebar>
      <div
        data-tauri-drag-region
        className="flex h-11 shrink-0 items-center justify-between gap-2 pr-2"
        style={{ paddingLeft: reserveLights ? BESIDE_WINDOW_BUTTONS : 14 }}
      >
        <Link href="/dashboard" className="flex min-w-0 items-center gap-2">
          <LogoMark className="size-6" />
          <span className="truncate text-[14px] font-medium tracking-[-0.01em] text-(--cream)">Agentcity</span>
        </Link>
        <SidebarTrigger title="Hide sidebar" />
      </div>

      <div className="scroll-thin flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-2 pb-4 pt-1">
        <nav aria-label="Pages" className="flex flex-col gap-0.5">
          {PAGES.map(({ href, label, icon }) => (
            <Link key={href} href={href} aria-current={isCurrent(href) ? "page" : undefined} className={row}>
              <AppIcon icon={icon} className="size-4 shrink-0" />
              <span className="min-w-0 flex-1 truncate">{label}</span>
              {href === "/dashboard" && activeCount > 0 && (
                <span className="flex items-center gap-1.5 text-[12px] tabular-nums" title={`${activeCount} being built`}>
                  <SpinnerGlyph size="xs" />
                  {activeCount}
                </span>
              )}
            </Link>
          ))}
        </nav>

        {groups.length > 0 && (
          <SidebarSection label="Groups">
            {groups.map((g) => (
              <Link
                key={g.id}
                href={`/dashboard?group=${encodeURIComponent(g.id)}`}
                aria-current={activeGroupId === g.id ? "page" : undefined}
                className={row}
              >
                <span className="mx-1 size-2 shrink-0 rounded-full" style={{ backgroundColor: g.color }} />
                <span className="min-w-0 flex-1 truncate">{g.name}</span>
                <span className="text-[12px] tabular-nums text-(--dim)">{g.projectIds.length}</span>
              </Link>
            ))}
          </SidebarSection>
        )}

        {completedProjects.length > 0 && (
          <SidebarSection label="Recent">
            {completedProjects.map((project) => (
              <Link key={project.id} href={`/project?id=${encodeURIComponent(project.id)}`} className={row}>
                <ProjectIcon
                  name={project.name.split("/").at(-1) ?? project.name}
                  repoUrl={project.repoUrl}
                  className="size-4 shrink-0"
                />
                <RepoName name={project.name} />
              </Link>
            ))}
          </SidebarSection>
        )}

        {/* Without the cities you already have */}
        {freshTrending.length > 0 && (
          <SidebarSection label="Trending on GitHub">
            {freshTrending.map((repo) => {
              const [owner, name] = repo.full_name.split("/")
              const isQueueing = queueingTrendingId === repo.id
              return (
                <button
                  key={repo.id}
                  type="button"
                  onClick={() => handleTrendingClick(repo)}
                  disabled={isQueueing}
                  aria-busy={isQueueing}
                  title={`Build a city from ${repo.full_name}`}
                  className={row}
                >
                  {isQueueing ? (
                    <SpinnerGlyph size="xs" />
                  ) : (
                    <ProjectIcon
                      name={name}
                      repoUrl={repo.html_url}
                      imageUrl={`https://github.com/${encodeURIComponent(owner)}.png?size=64`}
                      className="size-4 shrink-0"
                    />
                  )}
                  <RepoName name={repo.full_name} />
                </button>
              )
            })}
          </SidebarSection>
        )}
      </div>

      <div className="shrink-0 p-2">
        {sidebarError && <p className="px-3 pb-2 text-[12px] leading-snug text-(--sev-high)">{sidebarError}</p>}
        <div className="flex items-center gap-0.5">
          <button type="button" title="Settings (⌘,)" onClick={() => openSettings()} className={cx(row, "min-w-0 flex-1")}>
            <AppIcon icon={SettingsIcon} className="size-4 shrink-0" />
            Settings
          </button>
          <UpdateButton />
          <ThemeToggle />
        </div>
        <div className="group/gh flex items-center gap-0.5">
          <Link href="/repos" aria-current={isRepos ? "page" : undefined} className={cx(row, "min-w-0 flex-1")}>
            {accountIcon}
            <span className="min-w-0 truncate">{githubUser?.name ?? "Sign in to GitHub"}</span>
          </Link>
          {githubUser?.name && (
            <button
              type="button"
              onClick={handleLogout}
              title="Sign out of GitHub"
              aria-label="Sign out of GitHub"
              className={cx(shellIconButton, "opacity-0 focus-visible:opacity-100 group-hover/gh:opacity-100")}
            >
              <AppIcon icon={LogOutIcon} />
            </button>
          )}
        </div>
      </div>
    </Sidebar>
  )
}
