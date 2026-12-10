"use client"

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import {
  ArticleIcon,
  BookOpenIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  FileZipIcon,
  ListIcon,
  MinusIcon,
  PlusIcon,
} from "@/components/ui/icons"
import { AppIcon } from "@/components/ui/app-icon"
import { Button as BuiButton } from "@/components/base/buttons/button"
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control"
import {
  inspectEpubFile,
  readEpubChapter,
  type EpubChapterContent,
  type EpubInspectResult,
} from "@/lib/tauri"
import { ArchiveViewer } from "./archive-viewer"
import { SpeakButton } from "./speak-button"
import { ViewerBarSlot } from "./viewer-bar"

type ReadingMode = "book" | "viewer"
type FontFamily = "serif" | "sans"

const PREFS_KEY = "codecity:epub-prefs"
const PROGRESS_KEY = "codecity:epub-progress"

interface EpubPrefs {
  mode: ReadingMode
  fontSize: number
  fontFamily: FontFamily
}

function loadPrefs(): EpubPrefs {
  if (typeof window === "undefined") return { mode: "book", fontSize: 16, fontFamily: "serif" }
  try {
    const raw = localStorage.getItem(PREFS_KEY)
    if (!raw) return { mode: "book", fontSize: 16, fontFamily: "serif" }
    const parsed = JSON.parse(raw) as Partial<EpubPrefs>
    return {
      mode: parsed.mode === "viewer" ? "viewer" : "book",
      fontSize: typeof parsed.fontSize === "number" ? Math.max(13, Math.min(24, parsed.fontSize)) : 16,
      fontFamily: parsed.fontFamily === "sans" ? "sans" : "serif",
    }
  } catch {
    return { mode: "book", fontSize: 16, fontFamily: "serif" }
  }
}

function savePrefs(prefs: EpubPrefs) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs))
  } catch {
    // ignore storage errors
  }
}

function loadBookChapter(bookKey: string): number {
  if (typeof window === "undefined" || !bookKey) return 0
  try {
    const raw = localStorage.getItem(PROGRESS_KEY)
    if (!raw) return 0
    const map = JSON.parse(raw) as Record<string, number>
    return typeof map[bookKey] === "number" ? map[bookKey] : 0
  } catch {
    return 0
  }
}

function saveBookChapter(bookKey: string, chapterIndex: number) {
  if (!bookKey) return
  try {
    const raw = localStorage.getItem(PROGRESS_KEY)
    const map = raw ? (JSON.parse(raw) as Record<string, number>) : {}
    map[bookKey] = chapterIndex
    // Keep only the last 40 books
    const keys = Object.keys(map)
    if (keys.length > 40) delete map[keys[0]]
    localStorage.setItem(PROGRESS_KEY, JSON.stringify(map))
  } catch {
    // ignore storage errors
  }
}

function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 B"
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function EpubViewer({
  repoUrl,
  filePath,
  path,
  displayPath,
}: {
  repoUrl?: string
  filePath?: string
  path?: string
  displayPath?: string
}) {
  const bookKey = displayPath ?? filePath ?? path ?? ""
  const [prefs, setPrefs] = useState<EpubPrefs>(loadPrefs)
  const [tocOpen, setTocOpen] = useState(true)
  const [inspectZip, setInspectZip] = useState(false)

  const [book, setBook] = useState<EpubInspectResult | null>(null)
  const [loadingBook, setLoadingBook] = useState(true)
  const [bookError, setBookError] = useState<string | null>(null)

  const [chapterIndex, setChapterIndex] = useState(0)
  const [chapter, setChapter] = useState<EpubChapterContent | null>(null)
  const [loadingChapter, setLoadingChapter] = useState(false)
  const [chapterError, setChapterError] = useState<string | null>(null)
  const [copiedText, setCopiedText] = useState(false)

  // Pending navigation intents after a chapter finishes loading
  const pendingFragmentRef = useRef<string | null>(null)
  const jumpToLastPageRef = useRef(false)

  // Book spread pagination state
  const bookStageRef = useRef<HTMLDivElement>(null)
  const bookViewportRef = useRef<HTMLDivElement>(null)
  const bookColumnsRef = useRef<HTMLDivElement>(null)
  const scrollAreaRef = useRef<HTMLDivElement>(null)
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 })
  const [spreadIndex, setSpreadIndex] = useState(0)
  const [totalSpreads, setTotalSpreads] = useState(1)

  const updatePrefs = useCallback((patch: Partial<EpubPrefs>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch }
      savePrefs(next)
      return next
    })
  }, [])

  // 1. Inspect EPUB metadata, spine, TOC, and cover
  useEffect(() => {
    let live = true
    setLoadingBook(true)
    setBookError(null)
    setBook(null)
    setChapter(null)
    setInspectZip(false)
    void inspectEpubFile({ repoUrl, filePath, path })
      .then((res) => {
        if (!live) return
        setBook(res)
        const saved = loadBookChapter(bookKey)
        const clamped = res.chapters.length > 0 ? Math.max(0, Math.min(saved, res.chapters.length - 1)) : 0
        setChapterIndex(clamped)
      })
      .catch((err) => {
        if (live) setBookError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (live) setLoadingBook(false)
      })
    return () => {
      live = false
    }
  }, [repoUrl, filePath, path, bookKey])

  // 2. Load the active chapter XHTML + inlined images
  const activeChapterMeta = book?.chapters[chapterIndex] ?? null
  useEffect(() => {
    if (!activeChapterMeta) return
    let live = true
    setLoadingChapter(true)
    setChapterError(null)
    saveBookChapter(bookKey, activeChapterMeta.index)
    void readEpubChapter({ repoUrl, filePath, path, chapterHref: activeChapterMeta.href })
      .then((res) => {
        if (!live) return
        setChapter(res)
        setSpreadIndex(0)
      })
      .catch((err) => {
        if (live) setChapterError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (live) setLoadingChapter(false)
      })
    return () => {
      live = false
    }
  }, [repoUrl, filePath, path, bookKey, activeChapterMeta])

  // 3. Measure Book stage container for pixel-exact 1-page / 2-page pagination
  useEffect(() => {
    const el = bookStageRef.current
    if (!el || prefs.mode !== "book") return
    const measure = () => {
      const rect = el.getBoundingClientRect()
      setStageSize({ width: Math.floor(rect.width), height: Math.floor(rect.height) })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [prefs.mode, tocOpen, loadingBook])

  const twoPageSpread = stageSize.width >= 760
  const spreadGap = twoPageSpread ? 56 : 32
  const columnWidth = useMemo(() => {
    if (stageSize.width <= 0) return 400
    return twoPageSpread ? Math.floor((stageSize.width - spreadGap) / 2) : stageSize.width
  }, [stageSize.width, twoPageSpread, spreadGap])
  // Lock viewport to exact integer column math so pages never drift by 0.5px over long chapters.
  const exactViewportWidth = twoPageSpread ? columnWidth * 2 + spreadGap : columnWidth
  const stepWidth = exactViewportWidth + spreadGap

  // Recalculate total spreads whenever chapter HTML, font size, typeface, or viewport changes
  const recalcSpreads = useCallback(() => {
    const viewport = bookViewportRef.current
    if (!viewport || exactViewportWidth <= 0 || columnWidth <= 0) return
    const totalCols = Math.max(1, Math.round((viewport.scrollWidth + spreadGap) / (columnWidth + spreadGap)))
    const colsPerSpread = twoPageSpread ? 2 : 1
    const nextTotal = Math.max(1, Math.ceil(totalCols / colsPerSpread))
    setTotalSpreads(nextTotal)

    if (jumpToLastPageRef.current) {
      jumpToLastPageRef.current = false
      setSpreadIndex(nextTotal - 1)
    } else if (pendingFragmentRef.current) {
      const frag = pendingFragmentRef.current
      pendingFragmentRef.current = null
      const target = viewport.querySelector<HTMLElement>(`[id="${CSS.escape(frag)}"], [name="${CSS.escape(frag)}"]`)
      if (target) {
        const targetLeft = target.offsetLeft
        const targetSpread = Math.max(0, Math.min(nextTotal - 1, Math.floor(targetLeft / Math.max(1, stepWidth))))
        setSpreadIndex(targetSpread)
      } else {
        setSpreadIndex((curr) => Math.min(curr, nextTotal - 1))
      }
    } else {
      setSpreadIndex((curr) => Math.min(curr, nextTotal - 1))
    }
  }, [exactViewportWidth, columnWidth, spreadGap, twoPageSpread, stepWidth])

  // Apply horizontal scroll position whenever spreadIndex or stepWidth updates.
  useEffect(() => {
    const viewport = bookViewportRef.current
    if (!viewport || prefs.mode !== "book") return
    viewport.scrollTo({ left: spreadIndex * stepWidth, behavior: "smooth" })
  }, [spreadIndex, stepWidth, prefs.mode, chapter])

  useLayoutEffect(() => {
    if (prefs.mode !== "book" || !chapter) return
    const raf = requestAnimationFrame(recalcSpreads)
    // Also re-measure once embedded images finish decoding
    const timer = window.setTimeout(recalcSpreads, 120)
    return () => {
      cancelAnimationFrame(raf)
      window.clearTimeout(timer)
    }
  }, [prefs.mode, chapter, prefs.fontSize, prefs.fontFamily, stageSize, recalcSpreads])

  // Scroll to top or anchor fragment when chapter changes in Viewer mode
  useEffect(() => {
    if (prefs.mode !== "viewer" || !chapter) return
    const scroller = scrollAreaRef.current
    if (!scroller) return
    const frag = pendingFragmentRef.current
    pendingFragmentRef.current = null
    if (frag) {
      requestAnimationFrame(() => {
        const target = scroller.querySelector<HTMLElement>(`[id="${CSS.escape(frag)}"], [name="${CSS.escape(frag)}"]`)
        if (target) target.scrollIntoView({ block: "start", behavior: "smooth" })
        else scroller.scrollTo({ top: 0 })
      })
    } else {
      scroller.scrollTo({ top: 0 })
    }
  }, [prefs.mode, chapter])

  const totalChapters = book?.chapters.length ?? 0

  const goPrev = useCallback(() => {
    if (prefs.mode === "book") {
      if (spreadIndex > 0) {
        setSpreadIndex((p) => p - 1)
      } else if (chapterIndex > 0) {
        jumpToLastPageRef.current = true
        setChapterIndex((c) => c - 1)
      }
    } else if (chapterIndex > 0) {
      setChapterIndex((c) => c - 1)
    }
  }, [prefs.mode, spreadIndex, chapterIndex])

  const goNext = useCallback(() => {
    if (prefs.mode === "book") {
      if (spreadIndex + 1 < totalSpreads) {
        setSpreadIndex((p) => p + 1)
      } else if (chapterIndex + 1 < totalChapters) {
        jumpToLastPageRef.current = false
        setChapterIndex((c) => c + 1)
      }
    } else if (chapterIndex + 1 < totalChapters) {
      setChapterIndex((c) => c + 1)
    }
  }, [prefs.mode, spreadIndex, totalSpreads, chapterIndex, totalChapters])

  const canGoPrev = prefs.mode === "book" ? spreadIndex > 0 || chapterIndex > 0 : chapterIndex > 0
  const canGoNext =
    prefs.mode === "book"
      ? spreadIndex + 1 < totalSpreads || chapterIndex + 1 < totalChapters
      : chapterIndex + 1 < totalChapters

  // Keyboard page turning in Book mode (yields to inputs and file tree focus)
  useEffect(() => {
    if (prefs.mode !== "book" || inspectZip) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const target = e.target as HTMLElement | null
      if (target && target.closest('input, textarea, select, [contenteditable="true"], [role="tree"], [role="menu"]')) {
        return
      }
      if (e.key === "ArrowRight" || e.key === "PageDown") {
        e.preventDefault()
        goNext()
      } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
        e.preventDefault()
        goPrev()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [prefs.mode, inspectZip, goNext, goPrev])

  // Internal EPUB cross-reference & footnote links
  const handleContentClick = useCallback(
    (e: React.MouseEvent<HTMLElement>) => {
      const anchor = (e.target as HTMLElement | null)?.closest<HTMLAnchorElement>("a[data-epub-href]")
      if (!anchor || !book) return
      e.preventDefault()
      const rawRef = anchor.dataset.epubHref ?? ""
      const [hrefPart, fragment] = rawRef.split("#")
      const lower = (hrefPart ?? "").toLowerCase()
      const targetChapter = book.chapters.find(
        (ch) => ch.href === hrefPart || ch.href.toLowerCase() === lower
      )
      if (!targetChapter) return
      if (targetChapter.index === chapterIndex) {
        if (fragment) {
          pendingFragmentRef.current = fragment
          if (prefs.mode === "book") {
            recalcSpreads()
          } else {
            const el = scrollAreaRef.current?.querySelector<HTMLElement>(
              `[id="${CSS.escape(fragment)}"], [name="${CSS.escape(fragment)}"]`
            )
            el?.scrollIntoView({ block: "start", behavior: "smooth" })
          }
        }
      } else {
        pendingFragmentRef.current = fragment || null
        jumpToLastPageRef.current = false
        setChapterIndex(targetChapter.index)
      }
    },
    [book, chapterIndex, prefs.mode, recalcSpreads]
  )

  const fontStack =
    prefs.fontFamily === "serif"
      ? '"Iowan Old Style", "Charter", "Palatino Linotype", Georgia, serif'
      : "var(--font-sans)"

  if (inspectZip) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex h-9 shrink-0 items-center justify-between border-b border-(--border-pixel) bg-(--bg-card)/60 px-3 text-[12px]">
          <span className="text-(--muted)">Inspecting EPUB archive contents</span>
          <BuiButton variant="secondary" size="xs" onClick={() => setInspectZip(false)}>
            Back to reader
          </BuiButton>
        </div>
        <div className="min-h-0 flex-1">
          <ArchiveViewer repoUrl={repoUrl} filePath={filePath} path={path} />
        </div>
      </div>
    )
  }

  if (bookError) {
    return <div className="p-6 text-[13px] text-(--sev-high)">{bookError}</div>
  }

  const pageLabel =
    prefs.mode === "book"
      ? totalChapters > 0
        ? `Ch ${chapterIndex + 1}/${totalChapters} · ${spreadIndex + 1}/${totalSpreads}`
        : ""
      : totalChapters > 0
        ? `Ch ${chapterIndex + 1}/${totalChapters}`
        : ""

  const controls = (
    <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
      <div className="flex min-w-0 items-center gap-1.5">
        <BuiButton
          variant="quiet"
          size="xs"
          iconOnly
          leadingIcon={ListIcon}
          onClick={() => setTocOpen((v) => !v)}
          aria-pressed={tocOpen}
          title={tocOpen ? "Hide table of contents" : "Table of contents"}
          aria-label={tocOpen ? "Hide table of contents" : "Show table of contents"}
          className={tocOpen ? "size-7 bg-(--bg-raised) text-(--cream)" : "size-7"}
        />

        <SegmentedControl
          aria-label="EPUB reading mode"
          variant="solid"
          selectedKeys={new Set([prefs.mode])}
          onSelectionChange={(keys) => {
            const next = [...keys][0] as ReadingMode | undefined
            if (next === "book" || next === "viewer") updatePrefs({ mode: next })
          }}
          className="h-7 p-0.5"
        >
          <SegmentedControlItem id="book" className="h-6 gap-1 px-2 text-[11.5px]">
            <AppIcon icon={BookOpenIcon} className="size-3.5" />
            Book
          </SegmentedControlItem>
          <SegmentedControlItem id="viewer" className="h-6 gap-1 px-2 text-[11.5px]">
            <AppIcon icon={ArticleIcon} className="size-3.5" />
            Viewer
          </SegmentedControlItem>
        </SegmentedControl>

        {totalChapters > 0 && (
          <div className="flex items-center gap-0.5">
            <BuiButton
              variant="quiet"
              size="xs"
              iconOnly
              leadingIcon={ChevronLeftIcon}
              disabled={!canGoPrev}
              onClick={goPrev}
              title={prefs.mode === "book" ? "Previous page (←)" : "Previous chapter"}
              aria-label={prefs.mode === "book" ? "Previous page" : "Previous chapter"}
              className="size-6.5"
            />
            <span className="shrink-0 px-1 text-[11px] tabular-nums text-(--muted)">
              {pageLabel}
            </span>
            <BuiButton
              variant="quiet"
              size="xs"
              iconOnly
              leadingIcon={ChevronRightIcon}
              disabled={!canGoNext}
              onClick={goNext}
              title={prefs.mode === "book" ? "Next page (→)" : "Next chapter"}
              aria-label={prefs.mode === "book" ? "Next page" : "Next chapter"}
              className="size-6.5"
            />
          </div>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1">
        <div className="flex items-center rounded-lg border border-(--border-pixel) bg-(--bg-card)/40 p-0.5">
          <BuiButton
            variant="quiet"
            size="xs"
            iconOnly
            leadingIcon={MinusIcon}
            disabled={prefs.fontSize <= 13}
            onClick={() => updatePrefs({ fontSize: Math.max(13, prefs.fontSize - 1) })}
            title="Decrease font size"
            aria-label="Decrease font size"
            className="size-5.5"
          />
          <span className="px-1 text-[10.5px] tabular-nums text-(--muted)">{prefs.fontSize}</span>
          <BuiButton
            variant="quiet"
            size="xs"
            iconOnly
            leadingIcon={PlusIcon}
            disabled={prefs.fontSize >= 24}
            onClick={() => updatePrefs({ fontSize: Math.min(24, prefs.fontSize + 1) })}
            title="Increase font size"
            aria-label="Increase font size"
            className="size-5.5"
          />
        </div>

        <BuiButton
          variant="secondary"
          size="xs"
          onClick={() => updatePrefs({ fontFamily: prefs.fontFamily === "serif" ? "sans" : "serif" })}
          title={`Switch to ${prefs.fontFamily === "serif" ? "sans-serif" : "serif"} typeface`}
          className="h-6.5 px-2 text-[11.5px]"
        >
          {prefs.fontFamily === "serif" ? "Serif" : "Sans"}
        </BuiButton>

        {chapter && chapter.plainText.trim().length > 0 && (
          <>
            <SpeakButton text={chapter.plainText} fileKey={`${bookKey}#${chapterIndex}`} />
            <BuiButton
              variant="secondary"
              size="xs"
              iconOnly
              leadingIcon={copiedText ? CheckIcon : CopyIcon}
              onClick={() => {
                void navigator.clipboard.writeText(chapter.plainText).then(() => {
                  setCopiedText(true)
                  window.setTimeout(() => setCopiedText(false), 1500)
                })
              }}
              title="Copy chapter text"
              aria-label="Copy chapter text"
              className={copiedText ? "size-6.5 text-(--sev-ok)" : "size-6.5"}
            />
          </>
        )}

        <BuiButton
          variant="secondary"
          size="xs"
          iconOnly
          leadingIcon={FileZipIcon}
          onClick={() => setInspectZip(true)}
          title="Inspect EPUB archive contents"
          aria-label="Inspect EPUB archive contents"
          className="size-6.5"
        />
      </div>
    </div>
  )

  const chapterProgressPct =
    totalChapters > 0
      ? Math.round(
          ((chapterIndex + (prefs.mode === "book" ? (spreadIndex + 1) / Math.max(1, totalSpreads) : 1)) /
            totalChapters) *
            100
        )
      : 0

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--bg) text-(--cream)">
      <ViewerBarSlot
        fallback={
          <div className="flex h-9.5 shrink-0 items-center justify-between gap-2 border-b border-(--border-pixel) bg-(--bg-deep)/40 px-3">
            <AppIcon icon={BookOpenIcon} className="size-4 shrink-0 text-primary" />
            {controls}
          </div>
        }
      >
        {controls}
      </ViewerBarSlot>

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Table of Contents Sidebar */}
        {tocOpen && book && (
          <aside className="flex w-[248px] shrink-0 flex-col border-r border-(--border-pixel) bg-(--bg-deep)/40">
            <div className="flex gap-3 border-b border-(--border-pixel) p-3.5">
              {book.coverDataUrl ? (
                <img
                  src={book.coverDataUrl}
                  alt={book.title}
                  className="h-20 w-14 shrink-0 rounded-md border border-(--border-pixel) object-cover shadow-sm"
                />
              ) : (
                <div className="flex h-20 w-14 shrink-0 items-center justify-center rounded-md border border-(--border-pixel) bg-(--bg-card)">
                  <AppIcon icon={BookOpenIcon} className="size-5 text-(--muted)" />
                </div>
              )}
              <div className="min-w-0 flex-1">
                <p className="line-clamp-2 text-[12.5px] font-semibold leading-snug text-(--cream)" title={book.title}>
                  {book.title}
                </p>
                {book.author && (
                  <p className="mt-0.5 truncate text-[11.5px] text-(--muted)" title={book.author}>
                    {book.author}
                  </p>
                )}
                <p className="mt-1.5 text-[10.5px] tabular-nums text-(--dim)">
                  {book.chapters.length} {book.chapters.length === 1 ? "chapter" : "chapters"} · {formatBytes(book.fileSize)}
                </p>
              </div>
            </div>

            <div className="no-scrollbar min-h-0 flex-1 overflow-y-auto p-1.5">
              <p className="px-2 py-1 text-[10.5px] font-medium uppercase tracking-wider text-(--muted)">
                Contents
              </p>
              <div className="space-y-0.5">
                {book.toc.map((item, idx) => {
                  const isActive = item.chapterIndex === chapterIndex
                  return (
                    <button
                      key={`${item.href}-${idx}`}
                      type="button"
                      onClick={() => {
                        if (item.chapterIndex === null) return
                        pendingFragmentRef.current = item.fragment
                        jumpToLastPageRef.current = false
                        if (item.chapterIndex === chapterIndex) {
                          if (prefs.mode === "book") recalcSpreads()
                        } else {
                          setChapterIndex(item.chapterIndex)
                        }
                      }}
                      style={{ paddingLeft: 10 + Math.min(item.depth, 3) * 12 }}
                      title={item.label}
                      className={`flex w-full cursor-pointer items-center rounded-md py-1.5 pr-2 text-left text-[12px] transition-colors ${
                        isActive
                          ? "bg-(--bg-raised) font-medium text-(--cream)"
                          : "text-(--cream-dark) hover:bg-(--bg-card) hover:text-(--cream)"
                      }`}
                    >
                      <span className="truncate">{item.label}</span>
                    </button>
                  )
                })}
              </div>
            </div>
          </aside>
        )}

        {/* Main reading stage */}
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {loadingBook ? (
            <div className="flex flex-1 items-center justify-center text-[13px] text-(--muted)">
              Opening book…
            </div>
          ) : !book || book.chapters.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center text-[13px] text-(--muted)">
              <AppIcon icon={BookOpenIcon} className="size-7 text-(--dim)" />
              <p>No readable chapters found in this EPUB.</p>
              <BuiButton variant="secondary" size="xs" onClick={() => setInspectZip(true)}>
                Inspect archive files
              </BuiButton>
            </div>
          ) : prefs.mode === "book" ? (
            /* ── BOOK MODE: Paginated open-book spread ── */
            <div className="flex min-h-0 flex-1 flex-col bg-(--bg-deep)/50 px-5 pb-4 pt-4">
              <div className="epub-book-sheet relative mx-auto flex min-h-0 w-full max-w-[1140px] flex-1 flex-col overflow-hidden rounded-[18px] border border-(--border-pixel) bg-(--bg) shadow-[0_12px_36px_-18px_rgba(0,0,0,0.45)]">
                {/* Running book header */}
                <div className="flex h-9 shrink-0 items-center justify-between gap-4 border-b border-(--border-pixel)/60 px-7 text-[11px] text-(--muted)">
                  <span className="min-w-0 truncate">{book.title}</span>
                  <span className="min-w-0 truncate text-right">
                    {activeChapterMeta?.title ?? ""}
                  </span>
                </div>

                {/* Center book spine hairline in 2-page spread */}
                {twoPageSpread && (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-9 left-1/2 z-10 w-px -translate-x-1/2 bg-gradient-to-b from-transparent via-(--border-pixel) to-transparent"
                  />
                )}

                {/* Paginated multi-column viewport */}
                <div className="relative flex min-h-0 flex-1 items-center justify-center px-10 py-6">
                  {/* Subtle prev/next page edge click paddles */}
                  <button
                    type="button"
                    disabled={!canGoPrev}
                    onClick={goPrev}
                    aria-label="Previous page"
                    className="group absolute inset-y-0 left-0 z-20 flex w-10 cursor-pointer items-center justify-center text-(--muted) opacity-0 transition-opacity hover:opacity-100 disabled:pointer-events-none"
                  >
                    <span className="flex size-7 items-center justify-center rounded-full border border-(--border-pixel) bg-(--bg-card)/90 shadow-sm">
                      <AppIcon icon={ChevronLeftIcon} className="size-3.5" />
                    </span>
                  </button>

                  <div ref={bookStageRef} className="flex h-full min-h-0 w-full items-center justify-center">
                    <div
                      ref={bookViewportRef}
                      className="h-full overflow-hidden"
                      style={{
                        width: exactViewportWidth > 0 ? exactViewportWidth : "100%",
                      }}
                    >
                      {loadingChapter ? (
                        <div className="flex h-full items-center justify-center text-[13px] text-(--muted)">
                          Loading chapter…
                        </div>
                      ) : chapterError ? (
                        <div className="p-4 text-[13px] text-(--sev-high)">{chapterError}</div>
                      ) : chapter ? (
                        <div
                          ref={bookColumnsRef}
                          onClick={handleContentClick}
                          className="epub-prose h-full"
                          style={
                            {
                              height: stageSize.height > 0 ? stageSize.height : "100%",
                              columnWidth: `${columnWidth}px`,
                              columnGap: `${spreadGap}px`,
                              columnFill: "auto",
                              fontSize: `${prefs.fontSize}px`,
                              fontFamily: fontStack,
                              "--epub-page-h": `${Math.max(180, stageSize.height - 24)}px`,
                            } as React.CSSProperties
                          }
                          dangerouslySetInnerHTML={{ __html: chapter.html }}
                        />
                      ) : null}
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={!canGoNext}
                    onClick={goNext}
                    aria-label="Next page"
                    className="group absolute inset-y-0 right-0 z-20 flex w-10 cursor-pointer items-center justify-center text-(--muted) opacity-0 transition-opacity hover:opacity-100 disabled:pointer-events-none"
                  >
                    <span className="flex size-7 items-center justify-center rounded-full border border-(--border-pixel) bg-(--bg-card)/90 shadow-sm">
                      <AppIcon icon={ChevronRightIcon} className="size-3.5" />
                    </span>
                  </button>
                </div>

                {/* Running book footer + page stepper + progress bar */}
                <div className="flex h-9 shrink-0 items-center justify-between gap-4 border-t border-(--border-pixel)/60 px-6 text-[11.5px] tabular-nums text-(--muted)">
                  <div className="flex items-center gap-1">
                    <BuiButton
                      variant="quiet"
                      size="xs"
                      iconOnly
                      leadingIcon={ChevronLeftIcon}
                      disabled={!canGoPrev}
                      onClick={goPrev}
                      title="Previous page (←)"
                      aria-label="Previous page"
                      className="size-6"
                    />
                    <span className="px-1">
                      Page {spreadIndex + 1} of {totalSpreads}
                    </span>
                    <BuiButton
                      variant="quiet"
                      size="xs"
                      iconOnly
                      leadingIcon={ChevronRightIcon}
                      disabled={!canGoNext}
                      onClick={goNext}
                      title="Next page (→)"
                      aria-label="Next page"
                      className="size-6"
                    />
                  </div>
                  <div className="flex items-center gap-2.5">
                    <div className="h-1 w-24 overflow-hidden rounded-full bg-(--bg-raised)">
                      <div
                        className="h-full rounded-full bg-primary transition-[width] duration-200"
                        style={{ width: `${Math.min(100, Math.max(2, chapterProgressPct))}%` }}
                      />
                    </div>
                    <span className="text-[10.5px]">{chapterProgressPct}%</span>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            /* ── VIEWER MODE: Continuous vertical reader ── */
            <div ref={scrollAreaRef} className="min-h-0 flex-1 overflow-y-auto scroll-thin">
              <div className="mx-auto max-w-[740px] px-8 py-8">
                {/* Book cover & metadata card on chapter 0 */}
                {chapterIndex === 0 && (
                  <div className="mb-8 flex items-start gap-5 border-b border-(--border-pixel) pb-7">
                    {book.coverDataUrl && (
                      <img
                        src={book.coverDataUrl}
                        alt={book.title}
                        className="h-32 w-22 shrink-0 rounded-lg border border-(--border-pixel) object-cover shadow-sm"
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <h1 className="text-[22px] font-semibold leading-tight tracking-tight text-(--cream)">
                        {book.title}
                      </h1>
                      {book.author && (
                        <p className="mt-1 text-[13.5px] text-(--cream-dark)">{book.author}</p>
                      )}
                      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-(--muted)">
                        <span>{book.chapters.length} chapters</span>
                        <span>·</span>
                        <span>{formatBytes(book.fileSize)}</span>
                        {book.publisher && (
                          <>
                            <span>·</span>
                            <span>{book.publisher}</span>
                          </>
                        )}
                        {book.language && (
                          <>
                            <span>·</span>
                            <span className="uppercase">{book.language}</span>
                          </>
                        )}
                      </div>
                      {book.description && (
                        <p className="mt-3 line-clamp-3 text-[12.5px] leading-relaxed text-(--muted)">
                          {book.description}
                        </p>
                      )}
                    </div>
                  </div>
                )}

                {loadingChapter ? (
                  <p className="py-12 text-center text-[13px] text-(--muted)">Loading chapter…</p>
                ) : chapterError ? (
                  <p className="py-6 text-[13px] text-(--sev-high)">{chapterError}</p>
                ) : chapter ? (
                  <article
                    onClick={handleContentClick}
                    className="epub-prose"
                    style={{ fontSize: `${prefs.fontSize}px`, fontFamily: fontStack }}
                    dangerouslySetInnerHTML={{ __html: chapter.html }}
                  />
                ) : null}

                {/* Chapter footer nav */}
                {!loadingChapter && totalChapters > 1 && (
                  <div className="mt-12 flex items-center justify-between gap-4 border-t border-(--border-pixel) pt-5">
                    <BuiButton
                      variant="secondary"
                      size="small"
                      disabled={chapterIndex === 0}
                      leadingIcon={ChevronLeftIcon}
                      onClick={() => setChapterIndex((c) => Math.max(0, c - 1))}
                    >
                      {chapterIndex > 0 ? book.chapters[chapterIndex - 1]?.title.slice(0, 32) : "Previous"}
                    </BuiButton>
                    <span className="text-[11px] tabular-nums text-(--muted)">
                      {chapterIndex + 1} / {totalChapters}
                    </span>
                    <BuiButton
                      variant="secondary"
                      size="small"
                      disabled={chapterIndex + 1 >= totalChapters}
                      trailingIcon={ChevronRightIcon}
                      onClick={() => setChapterIndex((c) => Math.min(totalChapters - 1, c + 1))}
                    >
                      {chapterIndex + 1 < totalChapters
                        ? book.chapters[chapterIndex + 1]?.title.slice(0, 32)
                        : "Next"}
                    </BuiButton>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
