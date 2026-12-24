// MingCute icons (filled), the same set as in the app, inlined as SVG strings.
import add from "@mingcute/svg/core-filled/add.svg?raw"
import building from "@mingcute/svg/core-filled/building-5.svg?raw"
import pause from "@mingcute/svg/core-filled/pause.svg?raw"
import play from "@mingcute/svg/core-filled/play.svg?raw"

export const ICONS = { add, building, pause, play }

export type IconName = keyof typeof ICONS
