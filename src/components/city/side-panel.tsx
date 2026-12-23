"use client"

import { useCallback, useMemo, useState, type ReactNode } from "react"
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon, CopyIcon, GithubIcon } from "@/components/ui/icons"
import { Button, ButtonLink } from "@/components/base/buttons/button"
import { CloseButton } from "@/components/base/buttons/close-button"
import { FileIcon } from "./file-icons"
import { AppIcon } from "@/components/ui/app-icon"
import type { CitySnapshot } from "@/lib/types/city"
import { useCityStore } from "./use-city-store"
import { useSettings } from "@/lib/settings"
import { useEditorStore } from "./use-editor-store"
import { getFileColor } from "@/lib/district-colors"
import { isUnused } from "@/lib/unused-files"

function getGitHubFileUrl(repoUrl: string, filePath: string): string | null {
  if (!/^https?:\/\/(www\.)?github\.com\//.test(repoUrl)) return null
  return `${repoUrl.replace(/\.git$/, "")}/blob/HEAD/${filePath}`
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

type Detail = "functions" | "types" | "imports" | "importedBy" | "packages"

const ROW = "flex min-h-8 w-full items-center gap-2 rounded-[10px] px-3 text-left text-[13px]"
const LINK_ROW = `${ROW} cursor-pointer text-(--cream-dark) transition-colors duration-150 hover:bg-(--hover) hover:text-(--cream)`

/** One fact about the file. */
function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="flex min-h-8 items-baseline justify-between gap-4 px-3 py-1.5 text-[13px]">
      <dt className="shrink-0 text-(--dim)">{name}</dt>
      <dd className="min-w-0 truncate text-right tabular-nums text-(--cream)">{children}</dd>
    </div>
  )
}

/** The selected building's file: what it is, and the files and functions it leads to. */
export function SidePanel({ snapshot }: { snapshot: CitySnapshot }) {
  const selectedFile = useCityStore((s) => s.selectedFile)
  const selectFile = useCityStore((s) => s.selectFile)
  const setDetailsOpen = useSettings((s) => s.setDetailsOpen)
  const repoUrl = useCityStore((s) => s.repoUrl)
  const openCodeViewer = useCityStore((s) => s.openCodeViewer)
  const activeTab = useEditorStore((s) => s.active)
  const activateTab = useEditorStore((s) => s.activate)
  const [copied, setCopied] = useState(false)
  const [openDetail, setOpenDetail] = useState<{ path: string; detail: Detail } | null>(null)

  const file = useMemo(() => {
    if (!selectedFile) return null
    return snapshot.files.find((f) => f.path === selectedFile) ?? null
  }, [selectedFile, snapshot.files])

  const handleCopyPath = useCallback(() => {
    if (!file) return
    navigator.clipboard.writeText(file.path).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1800)
    })
  }, [file])

  const handleNavigate = useCallback(
    (path: string) => {
      const idx = snapshot.files.findIndex((f) => f.path === path)
      selectFile(path, idx >= 0 ? idx : undefined)
    },
    [snapshot.files, selectFile]
  )

  if (!file) return null

  const fileName = file.path.split("/").pop() ?? file.path
  const folder = file.path.includes("/") ? file.path.slice(0, file.path.lastIndexOf("/")) : ""
  const isViewingInEditor = activeTab === file.path
  const [complexity, complexityColor] =
    file.complexity <= 10 ? ["low", ""] : file.complexity <= 25 ? ["medium", "text-(--sev-med)"] : ["high", "text-(--sev-high)"]
  const githubUrl = repoUrl ? getGitHubFileUrl(repoUrl, file.path) : null
  const packages = file.externalImports ?? []

  const details: { key: Detail; label: string; count: number }[] = [
    { key: "functions", label: "Functions", count: file.functions.length },
    { key: "types", label: "Types", count: file.types.length },
    { key: "imports", label: "Imports", count: file.imports.length },
    { key: "importedBy", label: "Used by", count: file.importedBy.length },
    { key: "packages", label: "Packages", count: packages.length },
  ]
  const current = openDetail?.path === file.path ? details.find((d) => d.key === openDetail.detail) : undefined
  const detail = current?.key

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex shrink-0 items-start gap-3 px-3 pb-3 pt-2.5">
        <FileIcon name={fileName} className="mt-0.5 !size-6 shrink-0" />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[15px] font-medium leading-snug tracking-[-0.01em] text-(--cream)" title={file.path}>{fileName}</h2>
          <p className="truncate text-[12.5px] text-(--dim)" title={file.path}>{folder || "Top folder"}</p>
        </div>
        <CloseButton
          size="sm"
          onClick={() => setDetailsOpen(false)}
          aria-label="Close file details"
          title="Close and keep closed"
        />
      </div>

      {current ? (
        <div key={current.key} className="cc-drill-in flex min-h-0 flex-1 flex-col">
          <div className="flex shrink-0 items-center gap-1 pb-1 pr-3">
            <Button
              variant="quiet"
              size="small"
              leadingIcon={ChevronLeftIcon}
              onClick={() => setOpenDetail(null)}
              aria-label={`Back from ${current.label}`}
              className="min-w-0 text-[13px]"
            >
              <span className="truncate">{current.label}</span>
            </Button>
            <span className="ml-auto text-[13px] tabular-nums text-(--dim)">{current.count.toLocaleString()}</span>
          </div>

          <div className="scroll-thin flex-1 overflow-y-auto overscroll-contain pb-2">
            {detail === "functions" &&
              file.functions.map((fn, i) => (
                <button
                  key={`${fn.name}-${i}`}
                  type="button"
                  onClick={() => openCodeViewer(file.path, fn.name)}
                  title={`Open ${fn.name}, ${fn.lines} lines${fn.exported ? ", exported" : ""}`}
                  className={LINK_ROW}
                >
                  <span className={`min-w-0 flex-1 truncate ${fn.exported ? "text-(--cream)" : ""}`}>{fn.name}</span>
                  <span className="w-10 shrink-0 text-right tabular-nums text-(--dim)">{fn.lines}</span>
                </button>
              ))}

            {detail === "types" &&
              file.types.map((t, i) => (
                <div key={`${t.name}-${i}`} className={`${ROW} text-(--cream-dark)`}>
                  <span className="min-w-0 flex-1 truncate">{t.name}</span>
                  <span className="shrink-0 text-(--dim)">{t.kind}</span>
                </div>
              ))}

            {(detail === "imports" || detail === "importedBy") &&
              (detail === "imports" ? file.imports : file.importedBy).map((path, i) => {
                const name = path.split("/").pop() ?? path
                return (
                  <button
                    key={`${path}-${i}`}
                    type="button"
                    onClick={() => handleNavigate(path)}
                    title={`Go to ${path}`}
                    className={LINK_ROW}
                  >
                    <FileIcon name={name} className="!size-4 shrink-0" />
                    <span className="min-w-0 flex-1 truncate">{name}</span>
                    <span className="max-w-[42%] shrink-0 truncate text-[12px] text-(--dim)" dir="rtl">
                      {path.slice(0, Math.max(0, path.length - name.length - 1))}
                    </span>
                  </button>
                )
              })}

            {detail === "packages" &&
              packages.map((name, i) => (
                <div key={`${name}-${i}`} className={`${ROW} text-(--cream-dark)`}>
                  <span className="min-w-0 flex-1 truncate">{name}</span>
                </div>
              ))}
          </div>
        </div>
      ) : (
        <div className="scroll-thin flex-1 overflow-y-auto overscroll-contain pb-3">
          <div className="flex items-center gap-1 px-3 pb-3">
            <Button
              variant="secondary"
              size="small"
              onClick={() => (isViewingInEditor ? activateTab(null) : openCodeViewer(file.path))}
              className="mr-1 text-[13px]"
            >
              {isViewingInEditor ? "Show in the city" : "Open file"}
            </Button>
            <Button
              variant="quiet"
              size="small"
              iconOnly
              leadingIcon={copied ? CheckIcon : CopyIcon}
              onClick={handleCopyPath}
              aria-label="Copy file path"
              title={copied ? "Copied" : "Copy path"}
            />
            {githubUrl && (
              <ButtonLink
                variant="quiet"
                size="small"
                iconOnly
                leadingIcon={GithubIcon}
                href={githubUrl}
                target="_blank"
                rel="noopener noreferrer"
                title="Open on GitHub"
                aria-label="Open file on GitHub"
              />
            )}
          </div>

          <dl>
            <Fact name="Lines">{file.lines.toLocaleString()}</Fact>
            <Fact name="Complexity">
              <span className={complexityColor}>{file.complexity}, {complexity}</span>
            </Fact>
            {file.sizeBytes ? <Fact name="Size">{formatBytes(file.sizeBytes)}</Fact> : null}
            {file.language && (
              <Fact name="Type">
                <span className="capitalize">{file.language}</span>
                {file.isReactComponent && ", React component"}
              </Fact>
            )}
            <Fact name="District">
              <span className="mr-2 inline-block size-2 rounded-full" style={{ backgroundColor: getFileColor(snapshot, file) }} aria-hidden="true" />
              {file.district}
            </Fact>
            {isUnused(file) && <Fact name="Imported by">nothing</Fact>}
          </dl>

          <nav aria-label="In this file" className="mt-2 border-t border-(--border-pixel) pt-2">
            {details.filter((d) => d.count > 0).map((d) => (
              <button key={d.key} type="button" onClick={() => setOpenDetail({ path: file.path, detail: d.key })} className={LINK_ROW}>
                <span className="min-w-0 flex-1 truncate">{d.label}</span>
                <span className="tabular-nums text-(--dim)">{d.count.toLocaleString()}</span>
                <AppIcon icon={ChevronRightIcon} className="size-3 shrink-0 text-(--dim)" />
              </button>
            ))}
          </nav>
        </div>
      )}
    </div>
  )
}
