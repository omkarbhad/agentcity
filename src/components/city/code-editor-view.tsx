"use client"

import { useEffect, useMemo, useState } from "react"
import CodeMirror, { EditorView, type Extension } from "@uiw/react-codemirror"
import { languages } from "@codemirror/language-data"
import { LanguageDescription } from "@codemirror/language"
import { editorSyntax } from "./editor-syntax"
import { getCodeEditorPerfMode, languageFilenameFor } from "./editor-utils"

const editorTheme = EditorView.theme({
  "&": { height: "100%", backgroundColor: "var(--bg)", color: "var(--cream)", fontSize: "13px" },
  ".cm-scroller": { fontFamily: "var(--font-mono-stack)", lineHeight: "1.65" },
  ".cm-content": { caretColor: "var(--lime)", padding: "10px 0" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--lime)", borderLeftWidth: "2px" },
  ".cm-gutters": { backgroundColor: "var(--bg)", color: "var(--dim)", border: "none", paddingLeft: "6px" },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--cream-dark)" },
  ".cm-activeLine": { backgroundColor: "color-mix(in srgb, var(--cream) 4%, transparent)" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": {
    backgroundColor: "color-mix(in srgb, var(--lime) 24%, transparent) !important",
  },
  ".cm-searchMatch": { backgroundColor: "color-mix(in srgb, var(--sev-med) 30%, transparent)" },
  ".cm-foldPlaceholder": { backgroundColor: "var(--bg-raised)", border: "none", color: "var(--muted)" },
  ".cm-panels": { backgroundColor: "var(--bg-card)", color: "var(--cream)", borderColor: "var(--border-pixel)" },
  ".cm-panels input, .cm-panels button": { fontFamily: "var(--font-display)" },
  ".cm-tooltip": { backgroundColor: "var(--bg-card)", border: "1px solid var(--border-pixel)", borderRadius: "10px" },
})

function useLanguage(path: string, enabled: boolean): Extension[] {
  const [ext, setExt] = useState<Extension[]>([])
  useEffect(() => {
    if (!enabled) {
      setExt([])
      return
    }
    let live = true
    setExt([])
    const desc = LanguageDescription.matchFilename(languages, languageFilenameFor(path))
    desc?.load().then((support) => live && setExt([support]))
    return () => {
      live = false
    }
  }, [path, enabled])
  return ext
}

export function CodeEditorView({
  path,
  value,
  editable,
  revealLine,
  onRevealHandled,
  onChange,
}: {
  path: string
  value: string
  editable: boolean
  revealLine: number | null
  onRevealHandled: () => void
  onChange: (value: string) => void
}) {
  const perfMode = useMemo(() => getCodeEditorPerfMode(value), [value])
  const language = useLanguage(path, !perfMode.lightweight)
  const [view, setView] = useState<EditorView | null>(null)
  const extensions = useMemo(
    () =>
      perfMode.lightweight
        ? [editorTheme, editorSyntax]
        : [editorTheme, editorSyntax, EditorView.lineWrapping, ...language],
    [perfMode.lightweight, language]
  )

  useEffect(() => {
    if (!view || revealLine === null) return
    if (revealLine < view.state.doc.lines) {
      const pos = view.state.doc.line(revealLine + 1).from
      view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: "center" }) })
    }
    onRevealHandled()
  }, [view, revealLine, onRevealHandled])

  return (
    <div className="flex h-full flex-col">
      {perfMode.lightweight && (
        <div className="flex h-7 shrink-0 items-center justify-between gap-2 border-b border-(--border-pixel) bg-(--bg-card) px-3 text-[11.5px] text-(--cream-dark)">
          <span className="tabular-nums">
            Lightweight mode · {Math.round(perfMode.byteLength / 1024)} KB
            {perfMode.reason === "long-line"
              ? " (long line detected — wrap & syntax paused for speed)"
              : " (wrap & syntax paused for speed)"}
          </span>
        </div>
      )}
      <div className="min-h-0 flex-1">
        <CodeMirror
          onCreateEditor={setView}
          value={value}
          height="100%"
          className="h-full"
          theme="none"
          editable={editable}
          readOnly={!editable}
          extensions={extensions}
          basicSetup={
            perfMode.lightweight
              ? { foldGutter: false, highlightActiveLine: false, autocompletion: false }
              : { foldGutter: true, highlightActiveLine: true, autocompletion: false }
          }
          onChange={onChange}
        />
      </div>
    </div>
  )
}
