"use client"

import { useEffect, useMemo, useRef, type ComponentType, type KeyboardEvent } from "react"
import { Button } from "@/components/base/buttons/button"
import { CloseButton } from "@/components/base/buttons/close-button"
import {
  ContextMenu,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/base/context-menu/context-menu"
import { SpinnerGlyph } from "@/components/base/spinner/spinner"
import { AppIcon } from "@/components/ui/app-icon"
import { GitCommitHorizontalIcon } from "@/components/ui/icons"
import { WindowDragArea } from "@/components/window-frame"
import { useHorizontalWheel } from "@/lib/use-horizontal-wheel"
import { cx } from "@/utils/cx"
import { FileIcon } from "./file-icons"

export interface ChromeTabItem {
  id: string
  name: string
  title?: string
  pinned?: boolean
  /** A Git diff: it has its own icon and, not being a file, cannot be pinned. */
  diff?: boolean
  /** The city of one folder, which cannot be pinned either. */
  city?: boolean
  dirty?: boolean
  loading?: boolean
}

interface ChromeTabsProps {
  items: ChromeTabItem[]
  activeId: string | null
  onActivate: (id: string) => void
  onClose: (id: string) => void
  onCloseOthers?: (id: string) => void
  onCloseAll?: () => void
  onTogglePin?: (id: string) => void
  /** What is behind the files (the city, the folder): the first tab, which cannot be closed. */
  home: { label: string; icon: ComponentType<{ className?: string }>; onActivate: () => void }
}

const tabClass = (on: boolean) =>
  cx(
    "group relative flex h-7 shrink-0 cursor-pointer items-center rounded-full text-[13px] transition-colors duration-150",
    on ? "bg-(--selected) text-text-primary" : "text-text-secondary hover:bg-(--hover) hover:text-text-primary",
  )

/** Activates a tab with Enter or Space, but leaves the keys of the button inside it alone. */
const onTabKey = (activate: () => void) => (e: KeyboardEvent) => {
  if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return
  e.preventDefault()
  activate()
}

/** The open files. Pinned ones come first, as icons. The strip scrolls sideways with the wheel. */
export function ChromeTabs({
  items,
  activeId,
  onActivate,
  onClose,
  onCloseOthers,
  onCloseAll,
  onTogglePin,
  home,
}: ChromeTabsProps) {
  const scrollRef = useRef<HTMLDivElement>(null)
  useHorizontalWheel(scrollRef)

  const ordered = useMemo(
    () => [...items.filter((t) => t.pinned), ...items.filter((t) => !t.pinned)],
    [items],
  )

  useEffect(() => {
    const el = scrollRef.current?.querySelector<HTMLElement>('[data-active-tab="true"]')
    el?.scrollIntoView({ block: "nearest", inline: "nearest" })
  }, [activeId, items.length])

  return (
    <div
      role="tablist"
      aria-label="Open files"
      className="flex h-10 min-w-0 flex-1 items-center gap-1 px-1"
    >
      <div
        role="tab"
        tabIndex={0}
        aria-selected={activeId === null}
        onClick={home.onActivate}
        onKeyDown={onTabKey(home.onActivate)}
        className={cx(tabClass(activeId === null), "gap-1.5 pl-2 pr-3")}
      >
        <home.icon className="size-4" aria-hidden="true" />
        {home.label}
      </div>
      <div ref={scrollRef} className="no-scrollbar flex h-full min-w-0 flex-1 items-center gap-1 overflow-x-auto">
        {ordered.map((tab) => {
          const on = tab.id === activeId
          const icon = tab.loading ? (
            <SpinnerGlyph size="xs" />
          ) : tab.diff ? (
            <AppIcon icon={GitCommitHorizontalIcon} className="size-3.5" />
          ) : (
            <FileIcon name={tab.name} folder={tab.city} className="!size-3.5 shrink-0" />
          )
          const canPin = Boolean(onTogglePin) && !tab.diff && !tab.city
          return (
            <ContextMenuTrigger key={tab.id}>
              <div
                role="tab"
                tabIndex={0}
                aria-selected={on}
                data-active-tab={on ? "true" : undefined}
                title={tab.title ?? tab.name}
                onClick={() => onActivate(tab.id)}
                onKeyDown={onTabKey(() => onActivate(tab.id))}
                onAuxClick={(e) => {
                  if (e.button === 1 && !tab.pinned) onClose(tab.id)
                }}
                className={cx(tabClass(on), tab.pinned ? "w-8 justify-center" : "gap-1.5 pl-2 pr-1.5")}
              >
                <span className="flex size-4 shrink-0 items-center justify-center">{icon}</span>
                {!tab.pinned ? (
                  <>
                    <span className="max-w-[160px] truncate">{tab.name}</span>
                    <span className="relative flex size-5 shrink-0 items-center justify-center">
                      <CloseButton
                        size="xs"
                        aria-label={`Close ${tab.name}`}
                        onClick={(e) => {
                          e.stopPropagation()
                          onClose(tab.id)
                        }}
                        className={cx(
                          "peer transition-opacity",
                          (tab.dirty || !on) && "opacity-0 group-hover:opacity-100 focus-visible:opacity-100",
                        )}
                      />
                      {tab.dirty && (
                        <span
                          role="img"
                          aria-label="Unsaved changes"
                          className="pointer-events-none absolute size-1.5 rounded-full bg-text-secondary group-hover:hidden peer-focus-visible:hidden"
                        />
                      )}
                    </span>
                  </>
                ) : tab.dirty ? (
                  <span role="img" aria-label="Unsaved changes" className="absolute right-1 top-1 size-1.5 rounded-full bg-text-secondary" />
                ) : null}
              </div>
              <ContextMenu
                aria-label={`${tab.name} actions`}
                disabledKeys={items.length <= 1 ? ["others"] : []}
                onAction={(key) => {
                  if (key === "pin") onTogglePin?.(tab.id)
                  else if (key === "close") onClose(tab.id)
                  else if (key === "others") onCloseOthers?.(tab.id)
                  else if (key === "all") onCloseAll?.()
                }}
              >
                {canPin ? <ContextMenuItem id="pin">{tab.pinned ? "Unpin tab" : "Pin tab"}</ContextMenuItem> : null}
                {canPin ? <ContextMenuSeparator /> : null}
                <ContextMenuItem id="close">Close</ContextMenuItem>
                {onCloseOthers ? <ContextMenuItem id="others">Close other tabs</ContextMenuItem> : null}
                {onCloseAll ? <ContextMenuItem id="all">Close all tabs</ContextMenuItem> : null}
              </ContextMenu>
            </ContextMenuTrigger>
          )
        })}
        <WindowDragArea />
      </div>
      {onCloseAll && items.length > 1 ? (
        <Button variant="quiet" size="xs" onClick={onCloseAll} title="Close all tabs" className="text-[12px]">
          Close all
        </Button>
      ) : null}
    </div>
  )
}
