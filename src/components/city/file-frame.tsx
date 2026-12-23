"use client"

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { Button } from "@/components/base/buttons/button"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/base/segmented-control/segmented-control"
import { CheckIcon, CopyIcon } from "@/components/ui/icons"
import { useHorizontalWheel } from "@/lib/use-horizontal-wheel"
import { cx } from "@/utils/cx"
import { cleanErrorMessage, type FileKind } from "./editor-utils"
import { SpeakButton } from "./speak-button"
import { useKeyLabel } from "@/lib/use-key-label"
import { ViewerBarProvider, ViewerMessage } from "./viewer-bar"

/** The two ways to show a file: as its viewer draws it, and as plain text. */
export function viewNames(kind: FileKind): [viewer: string, text: string] {
  if (kind === "notebook") return ["Notebook", "Source"]
  if (kind === "table") return ["Table", "Text"]
  if (kind === "json" || kind === "jsonl") return ["Viewer", "Text"]
  return ["Preview", "Source"]
}

/**
 * An open file under one bar: where it is, the tools its viewer adds, saving, the view and its path.
 * Give it the file's path as `key`, so nothing is carried over to the next file.
 */
export function FileFrame({
  name,
  path,
  kind,
  trail,
  loading,
  error,
  text,
  dirty = false,
  onSave,
  readOnly,
  preview,
  onPreviewChange,
  menu,
  children,
}: {
  name: string
  path: string
  kind: FileKind
  trail: ReactNode
  loading: boolean
  error: string | null
  /** What can be read aloud. Absent for files that are not text. */
  text?: string
  dirty?: boolean
  /** Absent when the file cannot be written. */
  onSave?: () => Promise<void>
  /** Why the file cannot be edited, for a file that otherwise could. */
  readOnly?: string
  /** Absent when there is only one way to show the file. */
  preview?: boolean
  onPreviewChange?: (preview: boolean) => void
  menu?: ReactNode
  children: ReactNode
}) {
  const keyLabel = useKeyLabel()
  const [viewerTools, setViewerTools] = useState<HTMLDivElement | null>(null)
  useHorizontalWheel(viewerTools)
  const { save, saving, saveError } = useSave(dirty ? onSave : undefined)
  const ready = !loading && !error

  return (
    <section className="flex h-full min-h-0 flex-1 flex-col">
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-(--border-pixel) pl-3 pr-2">
        <div className="min-w-0 max-w-[40%] shrink">{trail}</div>
        <div ref={setViewerTools} className="no-scrollbar flex min-w-0 flex-1 items-center gap-1 overflow-x-auto" />

        {saveError && (
          <p role="alert" title={saveError} className="max-w-[240px] truncate px-1 text-[12px] text-(--sev-high)">
            {saveError}
          </p>
        )}
        {readOnly && (
          <span title={readOnly} className="shrink-0 px-1 text-[12px] text-(--dim)">Read-only</span>
        )}
        {ready && dirty && onSave && (
          <Button variant="primary" size="xs" disabled={saving} onClick={() => void save()} title={keyLabel("Save (⌘S)")}>
            {saving ? "Saving…" : "Save"}
          </Button>
        )}
        {preview !== undefined && onPreviewChange && (
          <SegmentedControl
            aria-label="File view"
            selectedKeys={new Set([preview ? "preview" : "source"])}
            onSelectionChange={(keys) => onPreviewChange([...keys][0] === "preview")}
          >
            {viewNames(kind).map((label, i) => (
              <SegmentedControlItem key={label} id={i === 0 ? "preview" : "source"} className="h-6 px-2.5 text-[12px]">
                {label}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        )}
        {ready && text?.trim() && <SpeakButton text={text} fileKey={path} />}
        <CopyPathButton path={path} />
        {menu}
      </div>

      <ViewerBarProvider target={viewerTools}>
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
          {loading ? (
            <ViewerMessage>Loading {name}…</ViewerMessage>
          ) : error ? (
            <ViewerMessage error>{error}</ViewerMessage>
          ) : (
            <div className="relative min-h-0 flex-1 overflow-hidden">{children}</div>
          )}
        </div>
      </ViewerBarProvider>
    </section>
  )
}

/** Saves with ⌘S too, one write at a time so an older one never lands after a newer one. */
function useSave(onSave?: () => Promise<void>) {
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const busy = useRef(false)

  const save = useCallback(async () => {
    if (!onSave || busy.current) return
    busy.current = true
    setSaving(true)
    setSaveError(null)
    try {
      await onSave()
    } catch (e) {
      setSaveError(cleanErrorMessage(e instanceof Error ? e.message : String(e)))
    } finally {
      busy.current = false
      setSaving(false)
    }
  }, [onSave])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "s") return
      e.preventDefault()
      void save()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [save])

  return { save, saving, saveError }
}

/** Copies a path, and says so for a moment. */
export function CopyPathButton({ path, className }: { path: string; className?: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <Button
      variant="quiet"
      size="xs"
      iconOnly
      leadingIcon={copied ? CheckIcon : CopyIcon}
      title={copied ? "Copied" : `Copy path: ${path}`}
      aria-label={copied ? "Path copied" : "Copy path"}
      onClick={(e) => {
        e.stopPropagation()
        void navigator.clipboard.writeText(path).then(() => {
          setCopied(true)
          window.setTimeout(() => setCopied(false), 1500)
        })
      }}
      className={cx("size-7", className)}
    />
  )
}
