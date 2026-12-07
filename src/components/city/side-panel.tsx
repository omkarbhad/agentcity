"use client"

import { useMemo, useState, useCallback } from "react"
import {
  ArrowLeftIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ArrowRightIcon,
  XIcon,
  CopyIcon,
  GithubIcon,
  PackageIcon,
  CodeXmlIcon,
  FileCodeIcon,
  CheckIcon,
  BoxIcon,
} from "@/components/ui/icons"
import type { AppIconType } from "@/components/ui/icons"
import { Counter } from "@/components/base/badges/counter"
import { Chip } from "@/components/base/badges/chip"
import { StatusDot } from "@/components/base/badges/status-dot"
import { Button as BuiButton, ButtonLink as BuiButtonLink } from "@/components/base/buttons/button"
import { FileIcon } from "./file-icons"
import { AppIcon } from "@/components/ui/app-icon"
import type { CitySnapshot } from "@/lib/types/city"
import { useCityStore } from "./use-city-store"
import { useEditorStore } from "./use-editor-store"
import { UNKNOWN_COLOR } from "@/lib/theme"

function getGitHubFileUrl(repoUrl: string, filePath: string): string | null {
  if (!/^https?:\/\/(www\.)?github\.com\//.test(repoUrl)) return null
  return `${repoUrl.replace(/\.git$/, "")}/blob/HEAD/${filePath}`
}

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return "—"
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

interface SidePanelProps {
  snapshot: CitySnapshot
}

type Detail = "functions" | "types" | "imports" | "importedBy" | "packages"

const iconButton =
  "flex size-7 shrink-0 items-center justify-center rounded-[8px] text-(--muted) transition-[color,background-color] hover:bg-(--bg-raised) hover:text-(--cream)"
const listRow =
  "flex h-8 w-full items-center gap-2 rounded-[8px] px-2.5 text-left text-[12.5px] transition-colors"

function DetailRow({
  icon,
  label,
  count,
  onOpen,
}: {
  icon: AppIconType
  label: string
  count: number
  onOpen: () => void
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="group flex h-9 w-full items-center gap-2.5 rounded-[10px] px-2.5 text-left text-[12.5px] text-(--cream-dark) transition-[color,background-color,transform] duration-150 hover:bg-(--bg-card) hover:text-(--cream) active:scale-[0.99]"
    >
      <span className="flex size-6 shrink-0 items-center justify-center rounded-[7px] bg-(--bg-card) text-(--muted) transition-colors group-hover:bg-(--bg-raised) group-hover:text-(--cream)">
        <AppIcon icon={icon} className="size-3.5" />
      </span>
      <span className="min-w-0 flex-1 truncate font-medium">{label}</span>
      <Counter color="neutral">{count.toLocaleString()}</Counter>
      <AppIcon
        icon={ChevronRightIcon}
        className="size-3 shrink-0 text-(--dim) transition-transform group-hover:translate-x-0.5 group-hover:text-(--cream-dark)"
      />
    </button>
  )
}

export function SidePanel({ snapshot }: SidePanelProps) {
  const selectedFile = useCityStore((s) => s.selectedFile)
  const selectFile = useCityStore((s) => s.selectFile)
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

  const districtColor = useMemo(() => {
    if (!file) return UNKNOWN_COLOR
    return snapshot.districts.find((d) => d.name === file.district)?.color ?? UNKNOWN_COLOR
  }, [file, snapshot.districts])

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
  const cplxTone = file.complexity <= 10 ? "ok" : file.complexity <= 25 ? "med" : "high"
  const cplxDotColor = cplxTone === "ok" ? "green" : cplxTone === "med" ? "yellow" : "red"
  const cplxColorClass =
    cplxTone === "ok"
      ? "text-(--sev-ok)"
      : cplxTone === "med"
        ? "text-(--sev-med)"
        : "text-(--sev-high)"
  const cplxLabel = cplxTone === "ok" ? "Low" : cplxTone === "med" ? "Medium" : "High"
  const githubUrl = repoUrl ? getGitHubFileUrl(repoUrl, file.path) : null
  const packages = file.externalImports ?? []
  const symbolCount = file.functions.length + file.types.length + (file.classes?.length ?? 0)
  const detail = openDetail?.path === file.path ? openDetail.detail : null
  const open = (next: Detail) => setOpenDetail({ path: file.path, detail: next })

  const details: { key: Detail; icon: AppIconType; label: string; count: number }[] = [
    { key: "functions", icon: CodeXmlIcon, label: "Functions", count: file.functions.length },
    { key: "types", icon: FileCodeIcon, label: "Types", count: file.types.length },
    { key: "imports", icon: ArrowRightIcon, label: "Imports", count: file.imports.length },
    { key: "importedBy", icon: ArrowLeftIcon, label: "Used by", count: file.importedBy.length },
    { key: "packages", icon: PackageIcon, label: "Packages", count: packages.length },
  ]
  const populatedDetails = details.filter((d) => d.count > 0)
  const current = details.find((d) => d.key === detail)

  return (
    <div className="flex h-full flex-col overflow-hidden bg-transparent">
      {/* Header */}
      <div className="flex shrink-0 items-start gap-2.5 border-b border-(--border-pixel) px-3.5 py-3">
        <FileIcon name={fileName} className="mt-0.5 !size-7 shrink-0" />
        <div className="min-w-0 flex-1">
          <button
            type="button"
            onClick={() => openCodeViewer(file.path)}
            title={`Open ${file.path}`}
            className="block w-full truncate text-left text-[13.5px] font-semibold tracking-[-0.01em] text-(--cream) transition-colors hover:text-primary"
          >
            {fileName}
          </button>
          <div className="mt-0.5 flex items-center gap-1.5 text-[11.5px] text-(--muted)" title={file.path}>
            <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: districtColor }} />
            <span className="truncate">{folder || "Root"}</span>
            {file.language && (
              <>
                <span className="text-(--dim)">·</span>
                <span className="shrink-0 capitalize">{file.language}</span>
              </>
            )}
          </div>
        </div>
        <button
          onClick={() => selectFile(null, null)}
          aria-label="Close file details"
          title="Close (Esc)"
          className={iconButton}
        >
          <AppIcon icon={XIcon} className="size-3.5" />
        </button>
      </div>

      {current ? (
        <div key={current.key} className="cc-drill-in flex min-h-0 flex-1 flex-col">
          <div className="flex h-10 shrink-0 items-center gap-1 border-b border-(--border-pixel) pl-2 pr-3.5">
            <button
              type="button"
              onClick={() => setOpenDetail(null)}
              aria-label={`Back to overview from ${current.label}`}
              className="group flex h-7 min-w-0 items-center gap-1 rounded-[8px] pl-1 pr-2 text-[12.5px] font-medium text-(--cream) transition-colors hover:bg-(--bg-raised)"
            >
              <AppIcon icon={ChevronLeftIcon} className="size-3.5 shrink-0 text-(--muted) group-hover:text-(--cream)" />
              <span className="truncate">{current.label}</span>
            </button>
            <span className="flex-1" />
            <Counter color="neutral">{current.count.toLocaleString()}</Counter>
          </div>

          <div className="flex-1 overflow-y-auto overscroll-contain p-2 scroll-thin">
            {detail === "functions" &&
              file.functions.map((fn, i) => (
                <button
                  key={`${fn.name}-${i}`}
                  type="button"
                  onClick={() => openCodeViewer(file.path, fn.name)}
                  title={`Open ${fn.name} in the source viewer`}
                  className={`${listRow} text-(--cream-dark) hover:bg-(--bg-raised) hover:text-(--cream)`}
                >
                  <span className="min-w-0 flex-1 truncate font-mono text-[12px]">{fn.name}</span>
                  {fn.exported && <span className="shrink-0 text-[10.5px] text-(--muted)">exp</span>}
                  <span className="w-8 shrink-0 text-right font-mono text-[11px] tabular-nums text-(--muted)">
                    {fn.lines}
                  </span>
                </button>
              ))}

            {detail === "types" &&
              file.types.map((t, i) => (
                <div key={`${t.name}-${i}`} className={`${listRow} text-(--cream-dark)`}>
                  <span className="min-w-0 flex-1 truncate font-mono text-[12px]">{t.name}</span>
                  <span className="shrink-0 text-[11px] text-(--muted)">{t.kind}</span>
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
                    className={`${listRow} text-(--cream-dark) hover:bg-(--bg-raised) hover:text-(--cream)`}
                  >
                    <FileIcon name={name} className="!size-3.5 shrink-0" />
                    <span className="min-w-0 flex-1 truncate">{name}</span>
                    <span
                      className="max-w-[42%] shrink-0 truncate text-[11px] text-(--muted)"
                      dir="rtl"
                    >
                      {path.slice(0, Math.max(0, path.length - name.length - 1))}
                    </span>
                  </button>
                )
              })}

            {detail === "packages" &&
              packages.map((name, i) => (
                <div key={`${name}-${i}`} className={`${listRow} font-mono text-[12px] text-(--cream-dark)`}>
                  <span className="min-w-0 flex-1 truncate">{name}</span>
                </div>
              ))}
          </div>
        </div>
      ) : (
        <div className="flex-1 space-y-3 overflow-y-auto overscroll-contain p-3.5 scroll-thin">
          {/* Primary action row */}
          <div className="flex items-center gap-1.5">
            {isViewingInEditor ? (
              <BuiButton
                type="button"
                variant="primary"
                size="small"
                onClick={() => activateTab(null)}
                className="min-w-0 flex-1 gap-1.5"
              >
                <AppIcon icon={BoxIcon} className="size-3.5" />
                Focus in 3D City
              </BuiButton>
            ) : (
              <BuiButton
                type="button"
                variant="primary"
                size="small"
                onClick={() => openCodeViewer(file.path)}
                className="min-w-0 flex-1 gap-1.5"
              >
                <AppIcon icon={CodeXmlIcon} className="size-3.5" />
                Open file
              </BuiButton>
            )}
            <BuiButton
              type="button"
              variant="secondary"
              size="small"
              onClick={handleCopyPath}
              aria-label="Copy file path"
              title={copied ? "Copied" : "Copy path"}
              className="size-8 shrink-0 px-0"
            >
              <AppIcon icon={copied ? CheckIcon : CopyIcon} className={`size-3.5 ${copied ? "text-(--sev-ok)" : ""}`} />
            </BuiButton>
            {githubUrl && (
              <BuiButtonLink
                variant="secondary"
                size="small"
                href={githubUrl}
                target="_blank"
                rel="noopener noreferrer"
                title="Open on GitHub"
                aria-label="Open file on GitHub"
                className="size-8 shrink-0 px-0"
              >
                <AppIcon icon={GithubIcon} className="size-3.5" />
              </BuiButtonLink>
            )}
          </div>

          {/* 2×2 Metric Bento Grid */}
          <div className="grid grid-cols-2 gap-2">
            <div className="rounded-[12px] border border-(--border-pixel) bg-(--bg-card)/65 px-3 py-2.5">
              <div className="text-[11px] font-medium text-(--muted)">Lines</div>
              <div className="mt-1 font-mono text-[17px] font-semibold tabular-nums leading-none text-(--cream)">
                {file.lines.toLocaleString()}
              </div>
            </div>

            <div className="rounded-[12px] border border-(--border-pixel) bg-(--bg-card)/65 px-3 py-2.5" title={`${cplxLabel} complexity`}>
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-(--muted)">Complexity</span>
                <StatusDot color={cplxDotColor} halo={false} />
              </div>
              <div className="mt-1 flex items-center gap-1.5">
                <span className={`font-mono text-[17px] font-semibold tabular-nums leading-none ${cplxColorClass}`}>
                  {file.complexity}
                </span>
                <Chip
                  variant="caption"
                  color={cplxTone === "ok" ? "lime" : cplxTone === "med" ? "orange" : "rose"}
                  className="py-0 text-[10px]"
                >
                  {cplxLabel}
                </Chip>
              </div>
            </div>

            <div className="rounded-[12px] border border-(--border-pixel) bg-(--bg-card)/65 px-3 py-2.5">
              <div className="text-[11px] font-medium text-(--muted)">Symbols</div>
              <div className="mt-1 font-mono text-[15px] font-semibold tabular-nums leading-none text-(--cream)">
                {symbolCount.toLocaleString()}
              </div>
            </div>

            <div className="rounded-[12px] border border-(--border-pixel) bg-(--bg-card)/65 px-3 py-2.5">
              <div className="text-[11px] font-medium text-(--muted)">Graph</div>
              <div className="mt-1 font-mono text-[12.5px] font-medium tabular-nums leading-none text-(--cream-dark)">
                {file.importedBy.length} in · {file.imports.length} out
              </div>
            </div>
          </div>

          {(file.isReactComponent || file.hasUnusedExports) && (
            <div className="flex flex-wrap items-center gap-1.5">
              {file.isReactComponent && (
                <span className="rounded-full border border-(--sev-low)/25 bg-(--sev-low)/10 px-2 py-0.5 text-[11px] font-medium text-(--sev-low)">
                  React component
                </span>
              )}
              {file.hasUnusedExports && (
                <span className="rounded-full border border-(--sev-high)/25 bg-(--sev-high)/10 px-2 py-0.5 text-[11px] font-medium text-(--sev-high)">
                  Unused exports
                </span>
              )}
            </div>
          )}

          {/* Populated structure sections (no wall of empty 0 rows) */}
          {populatedDetails.length > 0 && (
            <nav aria-label="File contents" className="space-y-0.5">
              <p className="px-1 pb-1 text-[11px] font-medium text-(--muted)">Structure &amp; Links</p>
              {populatedDetails.map((d) => (
                <DetailRow key={d.key} icon={d.icon} label={d.label} count={d.count} onOpen={() => open(d.key)} />
              ))}
            </nav>
          )}

          {/* File Properties card */}
          <div className="rounded-[12px] border border-(--border-pixel) bg-(--bg-card)/45 p-3">
            <p className="mb-2 text-[11px] font-medium text-(--muted)">Properties</p>
            <dl className="space-y-1.5 text-[12px]">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-(--muted)">Path</dt>
                <dd className="min-w-0 truncate font-mono text-[11px] text-(--cream-dark)" title={file.path}>
                  {file.path}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-(--muted)">District</dt>
                <dd className="flex items-center gap-1.5 truncate text-(--cream-dark)">
                  <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: districtColor }} />
                  <span className="truncate">{file.district}</span>
                </dd>
              </div>
              {file.sizeBytes ? (
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-(--muted)">Size</dt>
                  <dd className="font-mono text-[11.5px] tabular-nums text-(--cream-dark)">
                    {formatBytes(file.sizeBytes)}
                  </dd>
                </div>
              ) : null}
              {file.language && (
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-(--muted)">Type</dt>
                  <dd className="capitalize text-(--cream-dark)">{file.language}</dd>
                </div>
              )}
            </dl>
          </div>
        </div>
      )}
    </div>
  )
}
