"use client"

import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { cn } from "@codecity/ui/lib/utils"
import { findProjectIcon, isTauri } from "@/lib/tauri"
import { INK, MASCOT_COLORS } from "@/lib/visualization/mascot-characters"

// Colours of the tile shown for a project without an icon. Its name picks one, so it stays the same.
const TILES = MASCOT_COLORS.filter(({ id }) => id !== "white").map(({ id, shades }) => ({
  background: `radial-gradient(120% 120% at 20% 0%, ${shades[1]}, ${shades[3]} 55%, ${shades[4]})`,
  color: id === "yellow" || id === "green" ? INK : "#fff",
}))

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
  /** When false, skip falling back to the GitHub owner avatar and show the letter tile instead. */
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
          "inline-flex size-4 shrink-0 items-center justify-center overflow-hidden rounded-[27%] bg-(--bg-card) ring-1 ring-inset ring-(--border-pixel) select-none",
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

  // Drawn as a picture, so the letter keeps its share of the tile at every size.
  return (
    <span
      aria-hidden="true"
      style={TILES[hashName(name.toLowerCase()) % TILES.length]}
      className={cn("inline-flex size-4 shrink-0 overflow-hidden rounded-[27%] select-none", className)}
    >
      <svg viewBox="0 0 24 24" className="size-full" fill="currentColor">
        <text x="12" y="12.4" fontSize="14" fontWeight="650" textAnchor="middle" dominantBaseline="central">
          {getInitial(name)}
        </text>
      </svg>
    </span>
  )
}
