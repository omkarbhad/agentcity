"use client"

import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { cn } from "@codecity/ui/lib/utils"
import { findProjectIcon, isTauri } from "@/lib/tauri"

// Deterministic BoardUI-harmonized tint pairs (light + dark) for fallback per-project monograms.
const PALETTES = [
  "bg-blue-500/15 text-blue-600 ring-blue-500/20 dark:bg-blue-500/20 dark:text-blue-300 dark:ring-blue-400/25",
  "bg-emerald-500/15 text-emerald-700 ring-emerald-500/20 dark:bg-emerald-500/20 dark:text-emerald-300 dark:ring-emerald-400/25",
  "bg-violet-500/15 text-violet-700 ring-violet-500/20 dark:bg-violet-500/20 dark:text-violet-300 dark:ring-violet-400/25",
  "bg-amber-500/15 text-amber-700 ring-amber-500/20 dark:bg-amber-500/20 dark:text-amber-300 dark:ring-amber-400/25",
  "bg-rose-500/15 text-rose-700 ring-rose-500/20 dark:bg-rose-500/20 dark:text-rose-300 dark:ring-rose-400/25",
  "bg-cyan-500/15 text-cyan-700 ring-cyan-500/20 dark:bg-cyan-500/20 dark:text-cyan-300 dark:ring-cyan-400/25",
  "bg-indigo-500/15 text-indigo-700 ring-indigo-500/20 dark:bg-indigo-500/20 dark:text-indigo-300 dark:ring-indigo-400/25",
  "bg-orange-500/15 text-orange-700 ring-orange-500/20 dark:bg-orange-500/20 dark:text-orange-300 dark:ring-orange-400/25",
] as const

function hashName(name: string): number {
  let h = 2166136261
  for (let i = 0; i < name.length; i++) {
    h ^= name.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

function getInitial(name: string): string {
  const leaf = name.includes("/") ? name.split("/").pop() ?? name : name
  const cleaned = leaf.replace(/^[^a-zA-Z0-9]+/, "")
  return (cleaned[0] ?? leaf[0] ?? "P").toUpperCase()
}

function getGithubOwnerAvatar(repoUrl?: string): string | null {
  if (!repoUrl) return null
  const raw = repoUrl.trim()
  const urlMatch = raw.match(/^(?:https?:\/\/(?:www\.)?github\.com\/|git@github\.com:)([^/\s]+)\/[^/\s#?]+/i)
  if (urlMatch) {
    return `https://github.com/${encodeURIComponent(urlMatch[1])}.png?size=64`
  }
  if (!raw.startsWith("/") && !raw.startsWith("~") && !raw.startsWith(".") && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\.git)?\/?$/.test(raw)) {
    const owner = raw.split("/")[0]
    return `https://github.com/${encodeURIComponent(owner)}.png?size=64`
  }
  return null
}

export function ProjectIcon({
  name,
  repoUrl,
  imageUrl,
  allowGithubAvatar = true,
  className,
}: {
  name: string
  /** Optional local path or GitHub repo URL used to auto-discover the repo's logo/favicon. */
  repoUrl?: string
  /** Optional direct image URL (e.g. GitHub owner avatar for Trending/Org repos). */
  imageUrl?: string
  /** When false, skip falling back to the GitHub owner avatar and use the colored monogram placeholder instead. */
  allowGithubAvatar?: boolean
  className?: string
}) {
  const [failedUri, setFailedUri] = useState<string | null>(null)
  const { data: discoveredUri, isFetched } = useQuery({
    queryKey: ["project-icon", repoUrl ?? ""],
    enabled: Boolean(repoUrl) && !imageUrl && isTauri(),
    queryFn: () => findProjectIcon(repoUrl!),
    staleTime: Infinity,
    gcTime: 1000 * 60 * 30,
  })
  const ghAvatar = allowGithubAvatar && (!isTauri() || isFetched) ? getGithubOwnerAvatar(repoUrl) : null
  const iconUri = imageUrl || discoveredUri || ghAvatar
  const imgFailed = Boolean(iconUri && failedUri === iconUri)

  if (iconUri && !imgFailed) {
    return (
      <span
        aria-hidden="true"
        className={cn(
          "inline-flex size-4 shrink-0 items-center justify-center overflow-hidden rounded-[5px] bg-(--bg-card) ring-1 ring-inset ring-(--border-pixel) select-none",
          className
        )}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={iconUri}
          alt=""
          draggable={false}
          onError={() => setFailedUri(iconUri)}
          className="size-full object-cover"
        />
      </span>
    )
  }

  const palette = PALETTES[hashName(name.toLowerCase()) % PALETTES.length]
  const letter = getInitial(name)

  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex size-4 shrink-0 items-center justify-center rounded-[5px] text-[10px] font-bold leading-none ring-1 ring-inset select-none",
        palette,
        className
      )}
    >
      {letter}
    </span>
  )
}
