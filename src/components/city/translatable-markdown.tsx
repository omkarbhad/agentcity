"use client"

import { useEffect, useRef, useState, type ComponentProps } from "react"
import { Button } from "@/components/base/buttons/button"
import { SpinnerGlyph } from "@/components/base/spinner/spinner"
import { AppIcon } from "@/components/ui/app-icon"
import { ChoiceMenu } from "@/components/ui/choice-menu"
import { ChevronDownIcon, CopyIcon, DownloadIcon, RefreshCwIcon, TranslateIcon, XIcon } from "@/components/ui/icons"
import { findLanguage, LANGUAGES, type Language } from "@/lib/languages"
import { openSettings } from "@/lib/open-settings"
import { useSettings } from "@/lib/settings"
import { createLocalFile, isTauri, translateMarkdown } from "@/lib/tauri"
import { MarkdownPreview } from "./markdown-preview"
import { ViewerBarSlot } from "./viewer-bar"

const ORIGINAL = "original"

/** `/a/README.md` + `es` → `/a/README.es.md` */
function translatedPath(path: string, code: string): string {
  const slash = path.lastIndexOf("/")
  const dot = path.lastIndexOf(".")
  return dot > slash ? `${path.slice(0, dot)}.${code}${path.slice(dot)}` : `${path}.${code}.md`
}

/**
 * Markdown preview with a Translate menu in the viewer's top bar. The translation
 * runs on the model chosen in Settings; the file on disk is unchanged unless the
 * user saves a copy.
 */
export function TranslatableMarkdown(props: ComponentProps<typeof MarkdownPreview>) {
  const { source, absolutePath } = props
  const [language, setLanguage] = useState<Language | null>(null)
  const [translation, setTranslation] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const favourite = findLanguage(useSettings((s) => s.translateTo))
  const model = useSettings((s) => s.translateModel)
  // An answer that arrives after another request, or for another file, is dropped
  const requestRef = useRef(0)

  function showOriginal() {
    requestRef.current++
    setBusy(false)
    setLanguage(null)
    setTranslation(null)
    setError(null)
    setNotice(null)
  }

  // A different file (or edited text) invalidates the translation.
  useEffect(showOriginal, [source, absolutePath])

  async function translate(next: Language) {
    const request = ++requestRef.current
    setLanguage(next)
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const text = await translateMarkdown(source, next.name, model || undefined)
      if (request === requestRef.current) setTranslation(text)
    } catch (err) {
      if (request !== requestRef.current) return
      setTranslation(null)
      setError(err instanceof Error ? err.message.replace(/ \(-?\d+\)$/, "") : String(err))
    } finally {
      if (request === requestRef.current) setBusy(false)
    }
  }

  async function saveCopy() {
    if (!translation || !language || !absolutePath) return
    const target = translatedPath(absolutePath, language.code)
    try {
      await createLocalFile(target, translation)
      setNotice(`Saved ${target.slice(target.lastIndexOf("/") + 1)}`)
    } catch (err) {
      setNotice(err instanceof Error ? err.message.replace(/ \(-?\d+\)$/, "") : "Could not save the copy")
    }
  }

  function copyTranslation() {
    if (!translation) return
    void navigator.clipboard.writeText(translation).then(() => setNotice("Copied to clipboard"))
  }

  // With a language chosen in the settings one click translates, and the arrow offers the others
  const direct = favourite && !busy && !translation ? favourite : null
  const menu = isTauri() ? (
    <div className="flex items-center">
      {direct && (
        <Button variant="quiet" size="xs" leadingIcon={TranslateIcon} onClick={() => void translate(direct)} className="shrink-0">
          Translate into {direct.name}
        </Button>
      )}
      <ChoiceMenu
        label="Language"
        align="end"
        value={language && translation ? language.code : ORIGINAL}
        onChange={(code) => {
          const next = LANGUAGES.find((lang) => lang.code === code)
          if (next) void translate(next)
          else showOriginal()
        }}
        groups={[
          { items: [{ key: ORIGINAL, label: "Original" }] },
          { label: "Translate into", items: LANGUAGES.map(({ code, name }) => ({ key: code, label: name })) },
        ]}
      >
        <Button variant="quiet" size="xs" disabled={busy} aria-busy={busy} className="shrink-0 data-[state=open]:bg-(--selected)">
          {busy ? <SpinnerGlyph size="xs" /> : <AppIcon icon={direct ? ChevronDownIcon : TranslateIcon} className="size-3.5" />}
          {direct ? <span className="sr-only">Other languages</span> : busy ? `Translating into ${language?.name}…` : language && translation ? language.name : "Translate"}
        </Button>
      </ChoiceMenu>
    </div>
  ) : null

  return (
    <>
      {menu && (
        <ViewerBarSlot fallback={<div className="flex justify-end px-4 pt-3">{menu}</div>}>
          <div className="ml-auto">{menu}</div>
        </ViewerBarSlot>
      )}

      {error && language && (
        <div className="mx-auto max-w-[780px] px-7 pt-5">
          <div role="alert" className="glass-well relative rounded-[14px] py-3 pr-11 pl-4 text-[13px] leading-relaxed">
            <p className="font-medium text-(--cream)">Not translated into {language.name}</p>
            <p className="mt-0.5 break-words text-(--muted)">{error}</p>
            <div className="mt-2.5 flex items-center gap-1.5">
              <Button variant="secondary" size="xs" leadingIcon={RefreshCwIcon} onClick={() => void translate(language)}>
                Try again
              </Button>
              <Button variant="quiet" size="xs" onClick={() => openSettings("ai")}>
                Choose another model
              </Button>
            </div>
            <Button variant="quiet" size="xs" iconOnly leadingIcon={XIcon} aria-label="Dismiss" title="Dismiss" onClick={showOriginal} className="absolute top-2 right-2" />
          </div>
        </div>
      )}

      {translation && language && (
        <div className="mx-auto max-w-[780px] px-7 pt-5">
          <div className="glass-well flex flex-wrap items-center gap-1.5 rounded-[14px] py-2 pr-2 pl-4 text-[13px] text-(--muted)">
            <span className="min-w-0 flex-1" aria-live="polite">{notice ?? `Translated into ${language.name}. The file itself is unchanged.`}</span>
            <Button variant="quiet" size="xs" onClick={showOriginal}>
              Show original
            </Button>
            <Button variant="quiet" size="xs" leadingIcon={CopyIcon} onClick={copyTranslation}>
              Copy
            </Button>
            {absolutePath && (
              <Button variant="secondary" size="xs" leadingIcon={DownloadIcon} onClick={() => void saveCopy()}>
                Save as {translatedPath(absolutePath, language.code).split("/").pop()}
              </Button>
            )}
          </div>
        </div>
      )}

      <MarkdownPreview {...props} source={translation ?? source} />
    </>
  )
}
