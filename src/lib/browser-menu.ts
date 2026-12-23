import { isTauri } from "@/lib/tauri"

/** Whether the system's own menu, with Copy, Paste and Look Up, is of use here. */
function isAboutText(target: EventTarget | null): boolean {
  if (target instanceof Element && target.closest("input, textarea, [contenteditable='true']")) return true
  const selection = window.getSelection()
  return Boolean(selection && !selection.isCollapsed && target instanceof Node && selection.containsNode(target, true))
}

/**
 * Keeps the web view's menu (Reload, Back, Forward) out of the app: right-clicking opens the app's
 * own menus, and the system's one only on text. While developing, it stays for Inspect Element.
 */
export function hideBrowserMenu(): void {
  if (!isTauri() || process.env.NODE_ENV === "development") return
  window.addEventListener("contextmenu", (event) => {
    if (!isAboutText(event.target)) event.preventDefault()
  })
}
