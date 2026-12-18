"use client"

import { useEffect, useState, type ComponentProps } from "react"
import { DropdownMenu } from "radix-ui"
import { Button } from "@/components/base/buttons/button"
import { SpinnerGlyph } from "@/components/base/spinner/spinner"
import { AppIcon } from "@/components/ui/app-icon"
import { CheckIcon, ChevronDownIcon, CopyIcon, DownloadIcon, TranslateIcon } from "@/components/ui/icons"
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
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <Button
          variant="quiet"
          size="xs"
          leadingIcon={busy ? undefined : TranslateIcon}
          disabled={busy}
          aria-busy={busy}
          className="h-7 shrink-0 gap-1 px-2 text-[12px] font-normal data-[state=open]:bg-background-primary-hover"
        >
          {busy ? <SpinnerGlyph size="xs" /> : null}
          {busy ? `Translating to ${language?.name}…` : language && translation ? language.name : "Translate"}
          <AppIcon icon={ChevronDownIcon} className="size-3 text-text-tertiary" />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={6}
          className="z-50 max-h-[360px] min-w-[200px] overflow-y-auto rounded-[12px] border border-(--border-pixel) bg-(--bg) p-1 shadow-(--shadow-lg) outline-none"
        >
          <DropdownMenu.Label className="px-2 pb-1 pt-1.5 text-[11px] font-medium text-(--muted)">Translate into</DropdownMenu.Label>
          {translation && (
            <>
              <DropdownMenu.Item
                onSelect={showOriginal}
                className="flex h-8 cursor-pointer items-center gap-2 rounded-[8px] px-2 text-[12.5px] text-(--cream-dark) outline-none data-[highlighted]:bg-(--bg-raised) data-[highlighted]:text-(--cream)"
              >
                <span className="size-3.5" />
                Original
              </DropdownMenu.Item>
              <DropdownMenu.Separator className="my-1 h-px bg-(--border-pixel)" />
            </>
          )}
          {LANGUAGES.map((lang) => (
            <DropdownMenu.Item
              key={lang.code}
              onSelect={() => void translate(lang)}
              className="flex h-8 cursor-pointer items-center gap-2 rounded-[8px] px-2 text-[12.5px] text-(--cream-dark) outline-none data-[highlighted]:bg-(--bg-raised) data-[highlighted]:text-(--cream)"
            >
              <span className="flex size-3.5 items-center justify-center">
                {language?.code === lang.code && translation ? <AppIcon icon={CheckIcon} className="size-3.5 text-primary" /> : null}
              </span>
              {lang.name}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  ) : null

  return (
    <>
      {menu && (
        <ViewerBarSlot fallback={<div className="flex justify-end px-4 pt-3">{menu}</div>}>
          <div className="ml-auto">{menu}</div>
        </ViewerBarSlot>
      )}

      {(translation || error) && (
        <div className="mx-auto flex max-w-[780px] flex-wrap items-center gap-2 px-7 pt-4 text-[12px]">
          {error ? (
            <p role="alert" className="text-(--sev-high)">{error}</p>
          ) : (
            <>
              <span className="text-text-secondary">
                Machine translation into {language?.name}. The file itself is unchanged.
              </span>
              <span className="flex-1" />
              <Button variant="quiet" size="xs" onClick={showOriginal} className="h-6 px-1.5 text-[12px] font-normal">
                Show original
              </Button>
              <Button variant="quiet" size="xs" leadingIcon={CopyIcon} onClick={copyTranslation} className="h-6 px-1.5 text-[12px] font-normal">
                Copy
              </Button>
              {absolutePath && language && (
                <Button
                  variant="secondary"
                  size="xs"
                  leadingIcon={DownloadIcon}
                  onClick={() => void saveCopy()}
                  className="h-6 px-1.5 text-[12px] font-normal"
                >
                  Save as {translatedPath(absolutePath, language.code).split("/").pop()}
                </Button>
              )}
            </>
          )}
          {notice && <span className="w-full text-text-tertiary">{notice}</span>}
        </div>
      )}

      <MarkdownPreview {...props} source={translation ?? source} />
    </>
  )
}
