"use client"

import { useEffect, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { Popover } from "radix-ui"
import { Button } from "@/components/base/buttons/button"
import { MENU_LABEL, MENU_PANEL, MENU_ROW } from "@/components/base/dropdown/menu-styles"
import { ChevronDownIcon, ClusterIcon, DoorIcon, HubIcon, type AppIconType } from "@/components/ui/icons"
import { cx } from "@/utils/cx"
import { FileIcon } from "./file-icons"

/** The place in the city's toolbar where the network puts its lists. */
export const NETWORK_TOOLS_ID = "network-tools"

export const BAR_BUTTON = "h-7 px-2.5 text-[12.5px]"
export const BAR_MENU_BUTTON = cx(BAR_BUTTON, "data-[state=open]:bg-(--selected) data-[state=open]:text-text-primary")

const ROW = cx(MENU_ROW, "w-full min-w-0 text-left text-(--cream) transition-colors hover:bg-(--hover)")
const COUNT = "shrink-0 text-[12px] tabular-nums text-(--dim)"

function Insight({ label, hint, icon, count, children }: { label: string; hint: string; icon: AppIconType; count: number; children: ReactNode }) {
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <Button variant="quiet" size="xs" leadingIcon={icon} trailingIcon={ChevronDownIcon} disabled={count === 0} title={hint} aria-label={label} className={cx(BAR_MENU_BUTTON, "@max-[640px]:[&>span]:hidden")}>
          <span className="hidden @[640px]:inline">{label}</span>
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="center"
          sideOffset={6}
          aria-label={label}
          className={cx(MENU_PANEL, "max-h-[min(420px,var(--radix-popover-content-available-height))] w-[320px] outline-none")}
        >
          <p className={MENU_LABEL}>{hint}</p>
          {children}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1)

/** The lists of the network, as menus of the toolbar. Choosing a row closes its menu, so the graph is in view. */
export function NetworkTools({
  entryPoints,
  hubs,
  clusters,
  tracing,
  onFile,
  onCluster,
  onTrace,
}: {
  entryPoints: { path: string; label: string; reachable: number }[]
  hubs: { path: string; label: string; inDegree: number }[]
  clusters: { id: number; label: string; color: string; files: string[]; ids: string[] }[]
  /** The file whose links are being followed. */
  tracing: string | null
  onFile: (path: string) => void
  onCluster: (ids: string[]) => void
  onTrace: (path: string | null) => void
}) {
  const [place, setPlace] = useState<HTMLElement | null>(null)
  useEffect(() => setPlace(document.getElementById(NETWORK_TOOLS_ID)), [])
  if (!place) return null

  return createPortal(
    <>
      <Insight label="Entry points" hint="Files that nothing else imports" icon={DoorIcon} count={entryPoints.length}>
        {entryPoints.map(({ path, label, reachable }) => (
          <div key={path} className="flex items-center gap-1">
            <Popover.Close onClick={() => onFile(path)} title={path} className={ROW}>
              <FileIcon name={fileName(path)} className="!size-3.5 shrink-0" />
              <span className="min-w-0 flex-1 truncate">{label}</span>
              <span className={COUNT} title={`${reachable} files can be reached from here`}>{reachable}</span>
            </Popover.Close>
            <Popover.Close asChild>
              <Button
                variant="quiet"
                size="xs"
                aria-pressed={tracing === path}
                title="Highlight everything this file reaches"
                onClick={() => onTrace(tracing === path ? null : path)}
                className="shrink-0"
              >
                {tracing === path ? "Stop" : "Trace"}
              </Button>
            </Popover.Close>
          </div>
        ))}
      </Insight>
      <Insight label="Hubs" hint="The files most others import" icon={HubIcon} count={hubs.length}>
        {hubs.map(({ path, label, inDegree }) => (
          <Popover.Close key={path} onClick={() => onFile(path)} title={`${path}: imported by ${inDegree} files`} className={ROW}>
            <FileIcon name={fileName(path)} className="!size-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{label}</span>
            <span className={COUNT}>{inDegree}</span>
          </Popover.Close>
        ))}
      </Insight>
      <Insight label="Clusters" hint="Files that import each other" icon={ClusterIcon} count={clusters.length}>
        {clusters.map(({ id, label, color, files, ids }) => (
          <Popover.Close key={id} onClick={() => onCluster(ids)} title="Zoom to this cluster" className={cx(ROW, "py-1.5")}>
            <span className="size-2.5 shrink-0 rounded-full" style={{ background: color }} aria-hidden="true" />
            <span className="min-w-0 flex-1">
              <span className="block truncate">{label}</span>
              <span className="block truncate text-[12px] text-(--dim)">{files.slice(0, 3).join(", ")}</span>
            </span>
            <span className={COUNT}>{files.length}</span>
          </Popover.Close>
        ))}
      </Insight>
    </>,
    place,
  )
}
