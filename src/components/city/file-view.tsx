"use client"

import { useEffect, useState, type ReactNode } from "react"
import dynamic from "next/dynamic"
import { Loader } from "@/components/ui/loader"
import type { FileStat } from "@/lib/opened-files"
import { readDocument, type FileTarget } from "@/lib/tauri"
import { getFileKind, type FileKind } from "./editor-utils"

const Loading = () => (
  <div className="flex h-full items-center justify-center bg-(--bg)">
    <Loader size="sm" text="Opening file…" />
  </div>
)

const ArchiveViewer = dynamic(() => import("./archive-viewer").then((m) => m.ArchiveViewer), { ssr: false, loading: Loading })
const DiffViewer = dynamic(() => import("./diff-viewer").then((m) => m.DiffViewer), { ssr: false, loading: Loading })
const DocViewer = dynamic(() => import("./doc-viewer").then((m) => m.DocViewer), { ssr: false, loading: Loading })
const EpubViewer = dynamic(() => import("./epub-viewer").then((m) => m.EpubViewer), { ssr: false, loading: Loading })
const FontViewer = dynamic(() => import("./font-viewer").then((m) => m.FontViewer), { ssr: false, loading: Loading })
const HarViewer = dynamic(() => import("./har-viewer").then((m) => m.HarViewer), { ssr: false, loading: Loading })
const HexViewer = dynamic(() => import("./hex-viewer").then((m) => m.HexViewer), { ssr: false, loading: Loading })
const JsonViewer = dynamic(() => import("./json-viewer").then((m) => m.JsonViewer), { ssr: false, loading: Loading })
const JsonlViewer = dynamic(() => import("./jsonl-viewer").then((m) => m.JsonlViewer), { ssr: false, loading: Loading })
const LogViewer = dynamic(() => import("./log-viewer").then((m) => m.LogViewer), { ssr: false, loading: Loading })
const MarkdownPreview = dynamic(() => import("./markdown-preview").then((m) => m.MarkdownPreview), { ssr: false, loading: Loading })
const MediaViewer = dynamic(() => import("./media-viewer").then((m) => m.MediaViewer), { ssr: false, loading: Loading })
const MermaidDiagram = dynamic(() => import("./mermaid-diagram").then((m) => m.MermaidDiagram), { ssr: false, loading: Loading })
const Model3DViewer = dynamic(() => import("./model-3d-viewer").then((m) => m.Model3DViewer), { ssr: false, loading: Loading })
const NotebookViewer = dynamic(() => import("./notebook-viewer").then((m) => m.NotebookViewer), { ssr: false, loading: Loading })
const PdfViewer = dynamic(() => import("./pdf-viewer").then((m) => m.PdfViewer), { ssr: false, loading: Loading })
const SqliteViewer = dynamic(() => import("./sqlite-viewer").then((m) => m.SqliteViewer), { ssr: false, loading: Loading })
const TableViewer = dynamic(() => import("./table-viewer").then((m) => m.TableViewer), { ssr: false, loading: Loading })
const TensorViewer = dynamic(() => import("./tensor-viewer").then((m) => m.TensorViewer), { ssr: false, loading: Loading })
const TranslatableMarkdown = dynamic(() => import("./translatable-markdown").then((m) => m.TranslatableMarkdown), { ssr: false, loading: Loading })
const WebpageViewer = dynamic(() => import("./webpage-viewer").then((m) => m.WebpageViewer), { ssr: false, loading: Loading })

export interface FileViewProps {
  name: string
  /** Where viewers that read the file themselves find it. */
  file: FileTarget
  displayPath: string
  /** Details from `loadFile`; null until they are known. */
  stat: FileStat | null | undefined
  /** Text from `loadFile`; null until it is read. */
  text: string | null
  /** Shows the viewer for this kind of file rather than its text. */
  preview: boolean
  /** Lets a viewer change the text. */
  onChange?: (text: string) => void
  onOpenRelativeFile?: (path: string) => void
  /** The text editor, for code and for the source of everything else. */
  children: ReactNode
}

/** The right viewer for a file. Key it by path: viewers keep their search, sort and scroll while open. */
export function FileView(props: FileViewProps) {
  const { name, file, displayPath, stat, text } = props
  const kind = getFileKind(name)

  switch (kind) {
    case "sqlite":
      return <SqliteViewer {...file} />
    case "archive":
      return <ArchiveViewer {...file} />
    case "document":
      return <DocViewer {...file} displayPath={displayPath} />
    case "epub":
      return <EpubViewer {...file} displayPath={displayPath} />
    case "tensor":
      return <TensorViewer {...file} />
    case "model3d":
      return <Model3DViewer {...file} fileName={name} size={stat?.size} />
    case "font":
      return <FontViewer {...file} fileName={name} size={stat?.size} />
    case "hex":
      return <HexViewer {...file} fileName={name} />
  }

  if (stat && kind === "pdf") {
    return <PdfViewer name={name} absolutePath={stat.absolutePath} displayPath={displayPath} size={stat.size} />
  }
  if (stat && (kind === "image" || kind === "audio" || kind === "video" || stat.isBinary)) {
    const shown = kind === "image" || kind === "audio" || kind === "video" ? kind : "binary"
    return <MediaViewer kind={shown} name={name} absolutePath={stat.absolutePath} size={stat.size} mime={stat.mime} />
  }
  if (stat?.tooLarge) return <LargeFile kind={kind} {...props} />
  if (text === null) return <Loading />
  return <TextFile kind={kind} {...props} text={text} />
}

function TextFile({
  kind,
  name,
  file,
  displayPath,
  stat,
  text,
  preview,
  onChange,
  onOpenRelativeFile,
  children,
}: FileViewProps & { kind: FileKind; text: string }) {
  if (!preview) return children
  switch (kind) {
    case "notebook":
      return (
        <NotebookViewer
          source={text}
          fileName={name}
          displayPath={displayPath}
          filePath={file.filePath}
          absolutePath={stat?.absolutePath ?? file.path}
          repoUrl={file.repoUrl}
          onOpenRelativeFile={onOpenRelativeFile}
        />
      )
    case "markdown":
    case "mdx": {
      // A translation is saved beside the original, which is only offered outside projects.
      const Markdown = file.repoUrl ? MarkdownPreview : TranslatableMarkdown
      return (
        <div className="h-full overflow-auto scroll-thin">
          <Markdown
            source={text}
            mdx={kind === "mdx"}
            filePath={file.filePath}
            absolutePath={stat?.absolutePath ?? file.path}
            repoUrl={file.repoUrl}
            onOpenRelativeFile={onOpenRelativeFile}
          />
        </div>
      )
    }
    case "table":
      return <TableViewer source={{ text }} fileName={name} />
    case "jsonl":
      return <JsonlViewer source={{ text }} fileName={name} />
    case "log":
      return <LogViewer source={{ text }} fileName={name} />
    case "json":
      return <JsonViewer source={text} onChange={onChange} />
    case "diff":
      return <DiffViewer source={text} fileName={name} />
    case "har":
      return <HarViewer source={text} fileName={name} />
    case "mermaid":
      return <MermaidDiagram code={text} variant="standalone" />
    case "webpage":
    case "svg":
      return <WebpageViewer source={text} isSvg={kind === "svg"} />
    default:
      return children
  }
}

/** Kinds whose viewer needs the whole document; the others read rows from disk as they scroll. */
const WHOLE_DOCUMENT: ReadonlySet<FileKind> = new Set(["json", "har", "notebook", "diff"])

/** A file too big to edit. */
function LargeFile({ kind, ...props }: FileViewProps & { kind: FileKind }) {
  const { name, file } = props
  const whole = WHOLE_DOCUMENT.has(kind)
  const [document, setDocument] = useState<string | null>(null)
  const [tooLarge, setTooLarge] = useState(false)

  useEffect(() => {
    if (!whole) return
    let live = true
    readDocument(file).then(
      (text) => live && setDocument(text),
      () => live && setTooLarge(true),
    )
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a different file mounts a new view
  }, [whole])

  if (kind === "table") return <TableViewer source={{ file }} fileName={name} />
  if (kind === "jsonl") return <JsonlViewer source={{ file }} fileName={name} />
  if (document !== null) return <TextFile kind={kind} {...props} text={document} preview onChange={undefined} />
  if (whole && !tooLarge) return <Loading />
  return <LogViewer source={{ file }} fileName={name} levels={kind === "log"} />
}
