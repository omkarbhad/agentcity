import type { IconProps } from "@phosphor-icons/react"

/** A coding agent: a soft face that looks aside, drawn to sit among the Phosphor icons. */
export const AgentIcon = ({ size = "1em", className }: IconProps) => (
  <svg viewBox="0 0 256 256" width={size} height={size} fill="none" aria-hidden className={className}>
    <path
      d="M128 36C186 36 220 62 220 124C220 190 188 218 128 218C68 218 36 190 36 124C36 62 70 36 128 36Z"
      stroke="currentColor"
      strokeWidth="18"
    />
    <rect x="101" y="92" width="24" height="56" rx="12" fill="currentColor" />
    <rect x="157" y="92" width="24" height="56" rx="12" fill="currentColor" />
  </svg>
)
