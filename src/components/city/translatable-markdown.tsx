"use client"

import { useEffect, useState, type ComponentProps } from "react"
import { Button } from "@/components/base/buttons/button"
import { SpinnerGlyph } from "@/components/base/spinner/spinner"
import { AppIcon } from "@/components/ui/app-icon"
import { ChoiceMenu } from "@/components/ui/choice-menu"
import { CopyIcon, DownloadIcon, TranslateIcon } from "@/components/ui/icons"
import { createLocalFile, isTauri, translateMarkdown } from "@/lib/tauri"
import { MarkdownPreview } from "./markdown-preview"
import { ViewerBarSlot } from "./viewer-bar"

/** Languages offered in the menu, with the code used for "Save as README.<code>.md". */
const LANGUAGES = [
  { name: "English", code: "en" },
  { name: "Spanish", code: "es" },
  { name: "French", code: "fr" },
  { name: "German", code: "de" },
  { name: "Portuguese (Brazil)", code: "pt-BR" },
  { name: "Italian", code: "it" },
  { name: "Hindi", code: "hi" },
  { name: "Marathi", code: "mr" },
  { name: "Chinese (Simplified)", code: "zh-CN" },
  { name: "Japanese", code: "ja" },
  { name: "Korean", code: "ko" },
  { name: "Russian", code: "ru" },
  { name: "Arabic", code: "ar" },
  { name: "Turkish", code: "tr" },
  { name: "Indonesian", code: "id" },
  { name: "Vietnamese", code: "vi" },
] as const

type Language = (typeof LANGUAGES)[number]

const ORIGINAL = "original"

/** `/a/README.md` + `es` → `/a/README.es.md` */
function translatedPath(path: string, code: string): string {
  const slash = path.lastIndexOf("/")
  const dot = path.lastIndexOf(".")
  return dot > slash ? `${path.slice(0, dot)}.${code}${path.slice(dot)}` : `${path}.${code}.md`
}

/**
 * Markdown preview with a Translate menu in the viewer's top bar. The translation
 * runs on the AI model set in Assistant settings; the file on disk is unchanged
 * unless the user saves a copy.
 */
export function TranslatableMarkdown(props: ComponentProps<typeof MarkdownPreview>) {
  const { source, absolutePath } = props
  const [language, setLanguage] = useState<Language | null>(null)
  const [translation, setTranslation] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  // A different file (or edited text) invalidates the translation.
  useEffect(() => {
    setLanguage(null)
    setTranslation(null)
    setError(null)
    setNotice(null)
  }, [source, absolutePath])

  async function translate(next: Language) {
    setLanguage(next)
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      setTranslation(await translateMarkdown(source, next.name))
    } catch (err) {
      setTranslation(null)
      setError(err instanceof Error ? err.message.replace(/ \(-?\d+\)$/, "") : "Translation failed")
    } finally {
      setBusy(false)
    }
  }

  function showOriginal() {
    setLanguage(null)
    setTranslation(null)
    setError(null)
    setNotice(null)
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

  const menu = isTauri() ? (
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
        {busy ? <SpinnerGlyph size="xs" /> : <AppIcon icon={TranslateIcon} className="size-3.5" />}
        {busy ? `Translating to ${language?.name}…` : language && translation ? language.name : "Translate"}
      </Button>
    </ChoiceMenu>
  ) : null

  return (
    <>
      {menu && (
        <ViewerBarSlot fallback={<div className="flex justify-end px-4 pt-3">{menu}</div>}>
          <div className="ml-auto">{menu}</div>
        </ViewerBarSlot>
      )}

      {(translation || error) && (
        <div className="mx-auto flex max-w-[780px] flex-wrap items-center gap-2 px-7 pt-4 text-[13px] text-(--muted)">
          {error ? (
            <p role="alert" className="text-(--sev-high)">{error}</p>
          ) : (
            <>
              <span className="flex-1">Machine translation into {language?.name}. The file itself is unchanged.</span>
              <Button variant="quiet" size="xs" leadingIcon={CopyIcon} onClick={copyTranslation}>
                Copy
              </Button>
              {absolutePath && language && (
                <Button
                  variant="secondary"
                  size="xs"
                  leadingIcon={DownloadIcon}
                  onClick={() => void saveCopy()}
                >
                  Save as {translatedPath(absolutePath, language.code).split("/").pop()}
                </Button>
              )}
            </>
          )}
          {notice && <span className="w-full text-(--dim)">{notice}</span>}
        </div>
      )}

      <MarkdownPreview {...props} source={translation ?? source} />
    </>
  )
}
