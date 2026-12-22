import type { FileStat } from "@/lib/opened-files"
import { cleanErrorMessage, isMediaKind, isStructuredBinaryKind, type FileKind } from "./editor-utils"

/** Whether a file is held as text, rather than read from disk by its viewer. */
export function isEditableText(kind: FileKind, stat: FileStat | null | undefined): boolean {
  return !isMediaKind(kind) && !isStructuredBinaryKind(kind) && !stat?.isBinary && !stat?.tooLarge
}

/** What a viewer needs to start: a file's details, and its text when it is held as text. */
export async function loadFile(
  kind: FileKind,
  stat: () => Promise<FileStat>,
  read: () => Promise<string>,
): Promise<{ stat: FileStat | null; text: string }> {
  try {
    if (!isEditableText(kind, null)) return { stat: await stat(), text: "" }
    const info = await stat().catch(() => null)
    if (!isEditableText(kind, info)) return { stat: info, text: "" }
    try {
      return { stat: info, text: await read() }
    } catch (e) {
      // Some binary files only show themselves when they turn out not to be UTF-8.
      if (info && /utf-?8/i.test(String(e))) return { stat: { ...info, isBinary: true }, text: "" }
      throw e
    }
  } catch (e) {
    throw new Error(cleanErrorMessage(e instanceof Error ? e.message : String(e)))
  }
}
