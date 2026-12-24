// MingCute icons (filled), the same set as in the app, inlined as SVG strings.
import add from "@mingcute/svg/core-filled/add.svg?raw"
import apple from "@mingcute/svg/core-filled/apple.svg?raw"
import building from "@mingcute/svg/core-filled/building-5.svg?raw"
import download from "@mingcute/svg/core-filled/download-2.svg?raw"
import github from "@mingcute/svg/core-filled/github.svg?raw"
import linux from "@mingcute/svg/core-filled/linux.svg?raw"
import pause from "@mingcute/svg/core-filled/pause.svg?raw"
import play from "@mingcute/svg/core-filled/play.svg?raw"
import windows from "@mingcute/svg/core-filled/windows.svg?raw"

export const ICONS = { add, apple, building, download, github, linux, pause, play, windows } as const

export type IconName = keyof typeof ICONS
