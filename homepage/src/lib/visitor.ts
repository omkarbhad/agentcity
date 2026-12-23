/** The system this visitor could install the app on. Phones and tablets have none. */
export function visitorSystem(): "macos" | "windows" | "linux" | null {
  const ua = navigator.userAgent
  if (/Android|iPhone|iPad/i.test(ua) || (/Mac/i.test(ua) && navigator.maxTouchPoints > 1)) return null
  return /Mac/i.test(ua) ? "macos" : /Windows/i.test(ua) ? "windows" : /Linux/i.test(ua) ? "linux" : null
}
