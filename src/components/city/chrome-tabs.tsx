"use client"

import { useEffect, useMemo, useRef, type ReactNode } from "react"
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
import { XIcon } from "@/components/ui/icons"
import { useHorizontalWheel } from "@/lib/use-horizontal-wheel"
import { cx } from "@/utils/cx"
import { FileIcon } from "./file-icons"

export interface ChromeTabItem {
  id: string
  name: string
  title?: string
  pinned?: boolean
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
  /** Fixed tab before the file tabs (e.g. the City or Files tab). */
  leading?: ReactNode
}

/**
 * BoardUI-styled file tabs: compact rounded-2lg tabs with BoardUI's CloseButton,
 * ContextMenu, and SpinnerGlyph. Pinned tabs sit icon-only at the start; the strip
 * scrolls sideways with the mouse wheel with no visible scrollbar.
 */
export function ChromeTabs({
  items,
  activeId,
  onActivate,
  onClose,
  onCloseOthers,
  onCloseAll,
  onTogglePin,
  leading,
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
      {leading}
      <div ref={scrollRef} className="no-scrollbar flex h-full min-w-0 flex-1 items-center gap-1 overflow-x-auto">
        {ordered.map((tab) => {
          const on = tab.id === activeId
          const icon = tab.loading ? (
            <SpinnerGlyph size="xs" />
          ) : (
            <FileIcon name={tab.name} className="!size-3.5 shrink-0" />
          )
          return (
            <ContextMenuTrigger key={tab.id}>
              <div
                role="tab"
                tabIndex={0}
                aria-selected={on}
                data-active-tab={on ? "true" : undefined}
                title={tab.title ?? tab.name}
                onClick={() => onActivate(tab.id)}
                onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && onActivate(tab.id)}
                onAuxClick={(e) => {
                  if (e.button === 1 && !tab.pinned) onClose(tab.id)
                }}
                className={cx(
                  "group relative flex h-7 shrink-0 cursor-pointer items-center rounded-2lg border text-[12.5px] outline-none transition-colors duration-150",
                  "focus-visible:ring-2 focus-visible:ring-border-focus-ring",
                  tab.pinned ? "w-8 justify-center px-0" : "gap-1.5 pl-2 pr-1",
                  on
                    ? "border-border-button-default bg-background-primary-default font-medium text-text-primary shadow-2xs"
                    : "border-transparent text-text-secondary hover:bg-background-primary-hover hover:text-text-primary",
                )}
              >
                <span className="flex size-4 shrink-0 items-center justify-center">{icon}</span>
                {!tab.pinned ? (
                  <>
                    <span className="max-w-[160px] truncate">{tab.name}</span>
                    {tab.dirty ? (
                      <span
                        aria-label="Unsaved changes"
                        className="flex size-5 shrink-0 items-center justify-center"
                      >
                        <span className="size-1.5 rounded-full bg-text-secondary group-hover:hidden" />
                        <CloseButton
                          size="2xs"
                          aria-label={`Close ${tab.name}`}
                          onClick={(e) => {
                            e.stopPropagation()
                            onClose(tab.id)
                          }}
                          className="hidden bg-transparent group-hover:inline-flex"
                        />
                      </span>
                    ) : (
                      <CloseButton
                        size="2xs"
                        aria-label={`Close ${tab.name}`}
                        onClick={(e) => {
                          e.stopPropagation()
                          onClose(tab.id)
                        }}
                        className={cx(
                          "bg-transparent transition-opacity",
                          !on && "opacity-0 group-hover:opacity-100 focus-visible:opacity-100",
                        )}
                      />
                    )}
                  </>
                ) : tab.dirty ? (
                  <span aria-label="Unsaved changes" className="absolute right-1 top-1 size-1.5 rounded-full bg-text-secondary" />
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
                {onTogglePin ? <ContextMenuItem id="pin">{tab.pinned ? "Unpin tab" : "Pin tab"}</ContextMenuItem> : null}
                {onTogglePin ? <ContextMenuSeparator /> : null}
                <ContextMenuItem id="close">Close</ContextMenuItem>
                {onCloseOthers ? <ContextMenuItem id="others">Close other tabs</ContextMenuItem> : null}
                {onCloseAll ? <ContextMenuItem id="all">Close all tabs</ContextMenuItem> : null}
              </ContextMenu>
            </ContextMenuTrigger>
          )
        })}
        <div data-tauri-drag-region className="h-full min-h-8 min-w-4 flex-1 self-stretch" />
      </div>
      {onCloseAll && items.length > 0 ? (
        <Button
          variant="quiet"
          size="xs"
          onClick={onCloseAll}
          title="Close all tabs"
          aria-label="Close all tabs"
          className="h-7 shrink-0 gap-1 rounded-2lg px-2 text-[11.5px] font-medium text-text-secondary hover:text-text-primary"
        >
          <AppIcon icon={XIcon} className="size-3" />
          <span className="hidden md:inline">Close all</span>
        </Button>
      ) : null}
    </div>
  )
}
