/**
 * Build a `codecity-media://` URL for streaming local videos, audio, and images
 * from Rust with HTTP Range (`206 Partial Content`) support.
 */
export function mediaFileUrl(absolutePath: string): string {
  const normalized = absolutePath.replace(/\\/g, "/")
  const withLeadingSlash = normalized.startsWith("/") ? normalized : `/${normalized}`
  const encoded = withLeadingSlash
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/")

  const isWindows =
    typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent)

  return isWindows
    ? `http://codecity-media.localhost${encoded}`
    : `codecity-media://localhost${encoded}`
}
