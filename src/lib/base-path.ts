/** Where the app's own files live: the root in the desktop app, /demo on the website (see scripts/build-demo.mjs). */
export const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH ?? ""

/** The homepage shows the demo's city turning by itself, without the rest of the app. */
export const IS_PREVIEW = BASE_PATH !== "" && typeof window !== "undefined" && new URLSearchParams(window.location.search).has("preview")
