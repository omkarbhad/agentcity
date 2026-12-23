"use client"

import { useEffect, useRef, useState } from "react"
import { Breadcrumb, BreadcrumbItem } from "@/components/base/breadcrumb/breadcrumb"
import { Button } from "@/components/base/buttons/button"
import { Input } from "@/components/base/input/input"
import { PencilIcon } from "@/components/ui/icons"
import { useHorizontalWheel } from "@/lib/use-horizontal-wheel"
import { cx } from "@/utils/cx"
import { FileIcon } from "./file-icons"

interface PathBarProps {
  rootLabel?: string
  /** Folder names between the root and the file. */
  folders: string[]
  fileName: string
  /** Full path shown when typing a path by hand. */
  fullPath: string
  /** Whether the current segment represents a folder. */
  currentIsFolder?: boolean
  /** `-1` is the root; otherwise the index into `folders`. */
  onFolderClick?: (index: number) => void
  /** Click the current file segment (e.g. to reveal it in the sidebar). */
  onFileClick?: () => void
  /** Go to a typed path. Resolve to an error message to keep the field open. */
  onSubmitPath?: (path: string) => Promise<string | null> | string | null
  /** Drawn as the heading of a page. */
  title?: boolean
  className?: string
}

/**
 * Where a file is: click a folder to go to it, or the pencil (or double-click) to type a path.
 * Scrolls sideways with the wheel, without a scrollbar.
 */
export function PathBar({ rootLabel, folders, fileName, fullPath, currentIsFolder = false, onFolderClick, onFileClick, onSubmitPath, title = false, className }: PathBarProps) {
  const navRef = useRef<HTMLElement>(null)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(fullPath)
  const [error, setError] = useState<string | null>(null)
  useHorizontalWheel(navRef)

  useEffect(() => {
    // Keep the file name (the end of the path) in view, also when the window changes size.
    const el = navRef.current
    if (!el) return
    const observer = new ResizeObserver(() => {
      el.scrollLeft = el.scrollWidth
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [fullPath, editing])

  const startEdit = () => {
    if (!onSubmitPath) return
    setDraft(fullPath)
    setError(null)
    setEditing(true)
  }

  const submit = async () => {
    if (!onSubmitPath) return
    const value = draft.trim()
    if (!value || value === fullPath) {
      setEditing(false)
      return
    }
    const err = await onSubmitPath(value)
    if (err) setError(err)
    else setEditing(false)
  }

  const text = title ? "text-[22px] font-medium leading-8 tracking-[-0.02em]" : undefined
  const current = (
    <>
      {!title && <FileIcon name={fileName} folder={currentIsFolder} className="!size-3.5 shrink-0" />}
      {fileName}
    </>
  )

  if (editing) {
    return (
      <div className={cx("relative min-w-[220px] flex-1", className)}>
        <Input
          aria-label="Go to path"
          size="small"
          autoFocus
          value={draft}
          onChange={(v) => {
            setDraft(v)
            setError(null)
          }}
          onFocus={(e) => e.currentTarget.select()}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault()
              void submit()
            } else if (e.key === "Escape") {
              e.preventDefault()
              setEditing(false)
            }
          }}
          onBlur={() => {
            if (!error) setEditing(false)
          }}
          isInvalid={Boolean(error)}
          placeholder="Type a path and press Enter"
          className="w-full"
          fieldClassName="h-7"
        />
        {error ? (
          <p role="alert" className="glass-float absolute left-0 top-full z-20 mt-1.5 max-w-full rounded-[10px] px-2.5 py-1.5 text-[12px] text-(--sev-high)">
            {error}
          </p>
        ) : null}
      </div>
    )
  }

  return (
    <div className={cx("group/path flex min-w-0 items-center gap-0.5", className)} onDoubleClick={startEdit}>
      <Breadcrumb
        ref={navRef}
        aria-label="File path"
        onScroll={(e) => e.currentTarget.toggleAttribute("data-cut", e.currentTarget.scrollLeft > 0)}
        className="min-w-0 data-cut:[mask-image:linear-gradient(to_right,transparent,black_32px)]"
      >
        {rootLabel ? <BreadcrumbItem onClick={() => onFolderClick?.(-1)} className={text}>{rootLabel}</BreadcrumbItem> : null}
        {folders.map((folder, i) => (
          <BreadcrumbItem key={`${folder}-${i}`} onClick={() => onFolderClick?.(i)} className={text}>
            {folder}
          </BreadcrumbItem>
        ))}
        <BreadcrumbItem current onClick={onFileClick} className={cx(text, title && "text-(--cream)")}>
          {title ? <h1>{current}</h1> : current}
        </BreadcrumbItem>
      </Breadcrumb>
      {onSubmitPath ? (
        <Button
          variant="quiet"
          size="xs"
          iconOnly
          leadingIcon={PencilIcon}
          onClick={startEdit}
          title="Type a path"
          aria-label="Type a path"
          className="size-6 shrink-0 opacity-0 transition-opacity focus-visible:opacity-100 group-hover/path:opacity-100 group-focus-within/path:opacity-100"
        />
      ) : null}
    </div>
  )
}
