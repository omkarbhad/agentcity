"use client"

import type { GitChange } from "@/lib/tauri"
import { splitPath } from "@/lib/git-changes"
import { Button } from "@/components/base/buttons/button"
import type { AppIconType } from "@/components/ui/icons"
import { cx } from "@/utils/cx"
import { FileIcon } from "./file-icons"
import { LineCounts } from "./line-counts"

export const FILE_ROW_HEIGHT = 28

const STATUS: Record<string, { label: string; color: string }> = {
  M: { label: "Modified", color: "text-status-yellow-text" },
  A: { label: "Added", color: "text-status-lime-text" },
  D: { label: "Deleted", color: "text-status-rose-text" },
  R: { label: "Renamed", color: "text-status-blue-text" },
  C: { label: "Copied", color: "text-status-blue-text" },
  T: { label: "Type changed", color: "text-status-yellow-text" },
  U: { label: "Conflict", color: "text-status-rose-text" },
  "?": { label: "New", color: "text-status-lime-text" },
}

export interface RowAction {
  icon: AppIconType
  label: string
  disabled?: boolean
  onClick: () => void
}

/** One changed file: opens its diff, and can carry an action shown on hover. */
export function GitFileRow({ change, onOpen, action }: { change: GitChange; onOpen: () => void; action?: RowAction }) {
  const { name, folder } = splitPath(change.path)
  const status = STATUS[change.status] ?? STATUS.M
  return (
    <div className="group relative" style={{ height: FILE_ROW_HEIGHT }}>
      <button
        type="button"
        onClick={onOpen}
        title={`${status.label}: ${change.oldPath ? `${change.oldPath} → ` : ""}${change.path}`}
        className="flex h-full w-full cursor-pointer items-center gap-1.5 rounded-lg px-2 text-left transition-colors hover:bg-background-primary-hover"
      >
        <FileIcon name={name} className="!size-3.5 shrink-0" />
        <span className={cx("min-w-0 truncate text-[12.5px] text-(--cream)", change.status === "D" && "text-(--muted) line-through")}>
          {name}
        </span>
        <span className="min-w-0 flex-[1_9999_0%] truncate text-[11px] text-(--muted)">{folder}</span>
        {change.additions !== null && change.deletions !== null && (
          <LineCounts additions={change.additions} deletions={change.deletions} />
        )}
        <span aria-label={status.label} className={cx("w-3 shrink-0 text-center font-mono text-[11px] font-semibold", status.color)}>
          {change.status === "?" ? "N" : change.status}
        </span>
      </button>
      {action && <RowActionButton action={action} label={`${action.label} ${name}`} className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100" />}
    </div>
  )
}

/** The heading over a group of files. */
export function GitGroupRow({ label, count, action }: { label: string; count: number; action?: RowAction }) {
  return (
    <div className="relative flex items-center gap-1.5 px-2 text-[11.5px] font-medium text-(--muted)" style={{ height: FILE_ROW_HEIGHT }}>
      {label}
      <span className="tabular-nums">{count.toLocaleString()}</span>
      {action && <RowActionButton action={action} label={action.label} />}
    </div>
  )
}

function RowActionButton({ action, label, className }: { action: RowAction; label: string; className?: string }) {
  return (
    <Button
      variant="secondary"
      size="xs"
      iconOnly
      leadingIcon={action.icon}
      aria-label={label}
      title={label}
      disabled={action.disabled}
      onClick={action.onClick}
      className={cx("absolute right-1 top-1/2 size-5 -translate-y-1/2 rounded-md shadow-none", className)}
    />
  )
}
