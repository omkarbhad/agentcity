"use client"

import type { MouseEvent, ReactNode } from "react"
import { CloseButton } from "@/components/base/buttons/close-button"
import { AppIcon } from "@/components/ui/app-icon"
import { CheckIcon } from "@/components/ui/icons"
import { cx } from "@/utils/cx"

/** Selected rows that touch read as one block. */
export const JOINED = "[[aria-selected=true]+&]:rounded-t-none [&:has(+[aria-selected=true])]:rounded-b-none"

/** One line of a sidebar list: a file, a folder, a place. */
export const treeRow = (on = false) =>
  cx(
    "group relative mx-1 flex h-7 cursor-pointer select-none items-center gap-1.5 rounded-[10px] px-2 text-[13px] transition-colors duration-100",
    on ? cx("bg-(--selected) text-(--cream)", JOINED) : "text-(--cream-dark) hover:bg-(--hover) hover:text-(--cream)",
  )

/** A tool of a row that shows up with the pointer or the keyboard. */
export const ROW_TOOL = "opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100"

/** The name of a part of a sidebar. */
export const SIDEBAR_LABEL = "px-3 pb-1 text-[12px] text-(--dim)"

export function RowCheckbox({ name, checked, onClick }: {
  name: string
  checked: boolean
  onClick: (e: MouseEvent<HTMLButtonElement>) => void
}) {
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-label={checked ? `Deselect ${name}` : `Select ${name}`}
      aria-pressed={checked}
      onClick={(e) => {
        e.stopPropagation()
        onClick(e)
      }}
      className={cx(
        "flex size-3.5 shrink-0 items-center justify-center rounded-[4px] border transition-colors",
        checked ? "border-(--brand) bg-(--brand) text-white" : "border-(--border-light) text-transparent hover:border-(--cream-dark)",
      )}
    >
      <AppIcon icon={CheckIcon} className="size-2.5" />
    </button>
  )
}

/** What can be done with the selected rows, under the list. */
export function SelectionBar({ count, onClear, children }: { count: number; onClear: () => void; children: ReactNode }) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-1 border-t border-(--border-pixel) py-1.5 pl-3 pr-1.5">
      <span className="mr-auto text-[12px] tabular-nums text-(--cream)">{count} selected</span>
      {children}
      <CloseButton size="sm" onClick={onClear} title="Clear selection (Esc)" aria-label="Clear selection" />
    </div>
  )
}
