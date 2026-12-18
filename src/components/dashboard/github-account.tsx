"use client"

import { useEffect, useRef, useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { open } from "@tauri-apps/plugin-shell"
import { Button } from "@/components/base/buttons/button"
import { ArrowUpRightIcon, CopyIcon, GithubIcon, LogOutIcon, RefreshCwIcon } from "@/components/ui/icons"
import type { Project } from "@/lib/projects"
import {
  getGithubProfile,
  githubImportCliSession,
  githubLoginPoll,
  githubLoginStart,
  logoutGithub,
  type DeviceCodeResponse,
  type GitHubRepoSummary,
  type GitHubUser,
} from "@/lib/tauri"

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`

/** The facts under the account name. Follower numbers wait for the full profile. */
export function accountFacts(repos: GitHubRepoSummary[], projects: Project[], followers?: number): string[] {
  const hidden = repos.filter((r) => r.private).length
  const cities = projects.filter((p) => p.status === "COMPLETED" && p.repoUrl?.includes("github.com")).length
  return [
    count(repos.length, "repository", "repositories") + (hidden > 0 ? ` (${hidden} private)` : ""),
    count(cities, "city built", "cities built"),
    ...(followers === undefined ? [] : [count(followers, "follower")]),
  ]
}

/** Poll GitHub until the user confirms the code. Resolves false when `stopped` says to give up. */
async function waitForSignIn(device: DeviceCodeResponse, stopped: () => boolean): Promise<boolean> {
  const deadline = Date.now() + device.expires_in * 1000
  let seconds = Math.max(device.interval, 5)
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, seconds * 1000))
    if (stopped()) return false
    const result = await githubLoginPoll(device.device_code)
    if (stopped()) return false
    if (result.connected) return true
    if (result.error === "slow_down") seconds += 5
    else if (result.error !== "authorization_pending") {
      throw new Error(result.error_description ?? result.error ?? "GitHub sign-in failed")
    }
  }
  throw new Error("The GitHub code expired. Try again.")
}

function SignIn({ onDone }: { onDone: () => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const [device, setDevice] = useState<DeviceCodeResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Bumped by Cancel and on unmount, so an older attempt knows to stop.
  const attempt = useRef(0)
  useEffect(() => () => void attempt.current++, [])

  async function signIn() {
    const mine = ++attempt.current
    const stopped = () => attempt.current !== mine
    setBusy(true)
    setError(null)
    try {
      // Reuse the `gh` command line session when there is one.
      const viaCli = await githubImportCliSession().then(
        () => true,
        () => false,
      )
      if (stopped()) return
      if (!viaCli) {
        const started = await githubLoginStart()
        if (stopped()) return
        setDevice(started)
        await open(started.verification_uri)
        if (!(await waitForSignIn(started, stopped))) return
      }
      await onDone()
    } catch (err) {
      if (!stopped()) setError(err instanceof Error ? err.message : "GitHub sign-in failed")
    } finally {
      if (!stopped()) {
        setBusy(false)
        setDevice(null)
      }
    }
  }

  function cancel() {
    attempt.current++
    setBusy(false)
    setDevice(null)
  }

  return (
    <>
      <div className="min-w-0 flex-1">
        <h2 className="text-[14px] font-semibold text-text-primary">
          {device ? "Enter this code on GitHub" : "Connect GitHub"}
        </h2>
        {device ? (
          <p className="mt-0.5 font-mono text-[18px] font-semibold tracking-wider text-text-primary select-all">
            {device.user_code}
          </p>
        ) : (
          <p className="mt-0.5 text-[12.5px] text-text-secondary">
            See your repositories here and turn private ones into cities. Your token stays in the system keychain.
          </p>
        )}
        {error && (
          <p role="alert" className="mt-1 text-[12px] text-text-error-primary">
            {error}
          </p>
        )}
      </div>
      {device && (
        <>
          <Button
            variant="secondary"
            size="small"
            leadingIcon={CopyIcon}
            onClick={() => void navigator.clipboard?.writeText(device.user_code).catch(() => {})}
          >
            Copy code
          </Button>
          <Button variant="secondary" size="small" onClick={() => void open(device.verification_uri)}>
            Open GitHub
          </Button>
        </>
      )}
      {busy ? (
        <Button variant="quiet" size="small" onClick={cancel}>
          Cancel
        </Button>
      ) : (
        <Button size="small" leadingIcon={GithubIcon} onClick={() => void signIn()}>
          Sign in
        </Button>
      )}
    </>
  )
}

/** GitHub account bar above the repository list: sign in, or who is signed in and what they have. */
export function GitHubAccount({
  user,
  repos,
  projects,
  refreshing,
  onRefresh,
}: {
  user: GitHubUser | null
  repos: GitHubRepoSummary[]
  projects: Project[]
  refreshing: boolean
  onRefresh: () => void
}) {
  const queryClient = useQueryClient()
  const { data: profile } = useQuery({
    queryKey: ["github-profile", user?.login],
    enabled: Boolean(user),
    staleTime: 10 * 60 * 1000,
    queryFn: () => getGithubProfile(),
  })

  async function reloadAccount() {
    await Promise.all(["me", "github-user", "github-repos"].map((key) => queryClient.invalidateQueries({ queryKey: [key] })))
  }

  async function signOut() {
    await logoutGithub()
    queryClient.removeQueries({ queryKey: ["github-repos"] })
    queryClient.removeQueries({ queryKey: ["github-profile"] })
    await reloadAccount()
  }

  return (
    <section
      aria-label="GitHub account"
      className="flex flex-wrap items-center gap-3 rounded-lg border border-separator-border bg-background-secondary-default px-4 py-3"
    >
      {user ? (
        <>
          {user.avatar_url ? (
            <img src={user.avatar_url} alt="" className="size-10 rounded-full" />
          ) : (
            <GithubIcon className="size-8 text-text-tertiary" aria-hidden />
          )}
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-[14px] font-semibold text-text-primary">
              {user.name || user.login}
              {user.name && <span className="ml-1.5 font-normal text-text-tertiary">{user.login}</span>}
            </h2>
            <p className="truncate text-[12.5px] tabular-nums text-text-secondary">
              {accountFacts(repos, projects, profile?.followers).join(", ")}
            </p>
          </div>
          <Button variant="quiet" size="small" leadingIcon={RefreshCwIcon} disabled={refreshing} onClick={onRefresh}>
            {refreshing ? "Refreshing" : "Refresh"}
          </Button>
          <Button
            variant="quiet"
            size="small"
            leadingIcon={ArrowUpRightIcon}
            onClick={() => void open(profile?.htmlUrl ?? `https://github.com/${user.login}`)}
          >
            Profile
          </Button>
          <Button variant="quiet" size="small" leadingIcon={LogOutIcon} onClick={() => void signOut()}>
            Sign out
          </Button>
        </>
      ) : (
        <SignIn onDone={reloadAccount} />
      )}
    </section>
  )
}
