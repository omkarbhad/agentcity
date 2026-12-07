"use client"

/**
 * A plain viewer for a single file opened with CodeCity from the OS. No city
 * and no WebGL: opening a README should not spin up the 3D renderer.
 */
import { Suspense, useEffect, useState } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import CodeMirror, { EditorView, type Extension } from "@uiw/react-codemirror"
import { languages } from "@codemirror/language-data"
import { LanguageDescription } from "@codemirror/language"
import { ChevronLeftIcon, FolderOpenIcon, TriangleAlertIcon } from "@/components/ui/icons"
import { AppIcon } from "@/components/ui/app-icon"
import { PageLoader } from "@/components/ui/loader"
import { MarkdownPreview } from "@/components/city/markdown-preview"
import { shellIconButton, useReserveTrafficLights } from "@/components/window-frame"
import { pickFileToOpen, readOpenedFile } from "@/lib/opened-files"
import { cn } from "@codecity/ui/lib/utils"

const viewerTheme = EditorView.theme({
  "&": { height: "100%", backgroundColor: "var(--bg)", color: "var(--cream)", fontSize: "13px" },
  ".cm-scroller": { fontFamily: "var(--font-mono-stack)", lineHeight: "1.65" },
  ".cm-gutters": { backgroundColor: "var(--bg)", color: "var(--dim)", border: "none" },
})

export default function FilePage() {
  return (
    <Suspense fallback={<PageLoader text="Opening file..." />}>
      <FileViewer />
    </Suspense>
  )
}

function FileViewer() {
  const router = useRouter()
  const path = useSearchParams().get("path") ?? ""
  const name = path.split(/[\\/]/).pop() ?? path
  const isMarkdown = /\.(md|markdown|mdx)$/i.test(name)
  const reserveLights = useReserveTrafficLights()

  const [content, setContent] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [preview, setPreview] = useState(true)
  const [language, setLanguage] = useState<Extension[]>([])

  useEffect(() => {
    let live = true
    setContent(null)
    setError(null)
    if (!path) return
    readOpenedFile(path)
      .then((text) => live && setContent(text))
      .catch((e: unknown) => live && setError(e instanceof Error ? e.message : String(e)))
    return () => {
      live = false
    }
  }, [path])

  useEffect(() => {
    let live = true
    setLanguage([])
    LanguageDescription.matchFilename(languages, name)
      ?.load()
      .then((support) => live && setLanguage([support]))
    return () => {
      live = false
    }
  }, [name])

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-background">
      <header
        data-tauri-drag-region
        className={cn("flex h-12 shrink-0 items-center gap-2 border-b border-(--border-pixel) pr-3", reserveLights ? "pl-[92px]" : "pl-3")}
      >
        <button type="button" className={shellIconButton} title="Back" aria-label="Back" onClick={() => router.back()}>
          <AppIcon icon={ChevronLeftIcon} />
        </button>
        <span className="min-w-0 truncate text-[13px] font-medium text-(--cream)" title={path}>
          {name || "No file"}
        </span>
        <span className="min-w-0 flex-1 truncate text-[12px] text-(--muted)">{path}</span>
        {isMarkdown && content !== null && (
          <div className="cc-seg" role="group" aria-label="Markdown view">
            <button type="button" className="cc-seg-btn h-6 px-2.5 text-[12.5px]" aria-pressed={preview} onClick={() => setPreview(true)}>
              Preview
            </button>
            <button type="button" className="cc-seg-btn h-6 px-2.5 text-[12.5px]" aria-pressed={!preview} onClick={() => setPreview(false)}>
              Source
            </button>
          </div>
        )}
        <button
          type="button"
          className={shellIconButton}
          title="Open a file"
          aria-label="Open a file"
          onClick={() => void pickFileToOpen().catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))}
        >
          <AppIcon icon={FolderOpenIcon} />
        </button>
      </header>

      <main className="min-h-0 flex-1 overflow-auto">
        {error ? (
          <div className="flex h-full items-center justify-center gap-2 px-6 text-[13px] text-(--muted)">
            <AppIcon icon={TriangleAlertIcon} className="size-4 shrink-0" />
            {error}
          </div>
        ) : !path ? (
          <div className="flex h-full items-center justify-center text-[13px] text-(--muted)">Open a file to view it here.</div>
        ) : content === null ? (
          <PageLoader text="Opening file..." />
        ) : isMarkdown && preview ? (
          <div className="mx-auto max-w-[860px] px-8 py-6">
            <MarkdownPreview source={content} mdx={/\.mdx$/i.test(name)} />
          </div>
        ) : (
          <CodeMirror
            value={content}
            readOnly
            editable={false}
            theme="none"
            height="100%"
            className="h-full"
            extensions={[viewerTheme, EditorView.lineWrapping, ...language]}
            basicSetup={{ foldGutter: false, highlightActiveLine: false }}
          />
        )}
      </main>
    </div>
  )
}
