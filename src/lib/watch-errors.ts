import { RequestError, sendError } from "@/lib/tauri"

/** Browsers raise this when a resize settles a frame late; nothing is wrong. */
const HARMLESS = /ResizeObserver loop/

/** What to record about something thrown, or null when it is not worth keeping. */
export function describeError(error: unknown): { message: string; detail: string } | null {
  // Failed requests are recorded by the backend.
  if (error instanceof RequestError) return null
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
  if (HARMLESS.test(message)) return null
  return { message, detail: (error instanceof Error && error.stack) || "" }
}

/** Records errors nobody caught, and those handed to `reportError`, in the local error log. */
export function watchErrors() {
  const send = (error: unknown) => {
    const found = describeError(error)
    if (found) sendError(found.message, found.detail).catch(() => {})
  }
  window.addEventListener("error", (event) => send(event.error ?? event.message))
  window.addEventListener("unhandledrejection", (event) => send(event.reason))
}
