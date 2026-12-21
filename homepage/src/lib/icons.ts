// Phosphor icons (regular), inlined as SVG strings.
import arrowRight from "@phosphor-icons/core/regular/arrow-right.svg?raw"
import downloadSimple from "@phosphor-icons/core/regular/download-simple.svg?raw"
import githubLogo from "@phosphor-icons/core/regular/github-logo.svg?raw"
import plus from "@phosphor-icons/core/regular/plus.svg?raw"
import terminalWindow from "@phosphor-icons/core/regular/terminal-window.svg?raw"
import buildings from "@phosphor-icons/core/regular/buildings.svg?raw"
import appleLogo from "@phosphor-icons/core/regular/apple-logo.svg?raw"
import windowsLogo from "@phosphor-icons/core/regular/windows-logo.svg?raw"
import linuxLogo from "@phosphor-icons/core/regular/linux-logo.svg?raw"

export const ICONS = {
  "arrow-right": arrowRight,
  "download-simple": downloadSimple,
  "github-logo": githubLogo,
  "plus": plus,
  "terminal-window": terminalWindow,
  "buildings": buildings,
  "apple-logo": appleLogo,
  "windows-logo": windowsLogo,
  "linux-logo": linuxLogo,
} as const

export type IconName = keyof typeof ICONS
