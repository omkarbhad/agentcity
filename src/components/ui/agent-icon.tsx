import type { IconProps } from "./icons"

/** A coding agent: a soft face that looks aside, filled like the other icons, with the eyes cut out. */
export const AgentIcon = ({ size = "1em", className }: IconProps) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="currentColor" aria-hidden className={className}>
    <path
      fillRule="evenodd"
      d="M12 2.6c5.9 0 9.4 2.7 9.4 9s-3.4 9.8-9.4 9.8-9.4-3.5-9.4-9.8 3.5-9 9.4-9ZM10.6 8.2c-.7 0-1.2.5-1.2 1.2v3.2a1.2 1.2 0 0 0 2.4 0V9.4c0-.7-.5-1.2-1.2-1.2Zm5.2 0c-.7 0-1.2.5-1.2 1.2v3.2a1.2 1.2 0 0 0 2.4 0V9.4c0-.7-.5-1.2-1.2-1.2Z"
    />
  </svg>
)
