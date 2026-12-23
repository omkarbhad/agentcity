function isField(el: Element | null): boolean {
  if (!el) return false
  return ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName) || (el as HTMLElement).isContentEditable
}

/**
 * True when a key event should not trigger a single-key app shortcut: the user is typing in a field or
 * holding a modifier. The focused element counts as well as the target, because the search window sends
 * each key again from its highlighted row.
 */
export function isTypingTarget(e: KeyboardEvent): boolean {
  if (e.metaKey || e.ctrlKey || e.altKey) return true
  return isField(e.target as Element | null) || isField(document.activeElement)
}

const MOVES_FOCUS = /^(Tab|Home|End|Arrow(Up|Down|Left|Right))$/

/**
 * Marks the page while keys move the focus, for the focus style in globals.css. `:focus-visible` alone
 * also lights up the button that was clicked last as soon as any shortcut is pressed.
 */
export function watchFocusKeys(page: EventTarget = document, root: { dataset: DOMStringMap } = document.documentElement) {
  let moving = false
  page.addEventListener("keydown", (e) => { moving = MOVES_FOCUS.test((e as KeyboardEvent).key) }, true)
  page.addEventListener("focusin", () => { if (moving) root.dataset.focusKeys = "" })
  page.addEventListener("pointerdown", () => {
    moving = false
    delete root.dataset.focusKeys
  }, true)
}
