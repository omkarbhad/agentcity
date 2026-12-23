import { afterEach, describe, expect, it, vi } from "vitest"
import { isTypingTarget, watchFocusKeys } from "./keyboard"

const element = (tagName: string, isContentEditable = false) => ({ tagName, isContentEditable }) as HTMLElement
const press = (target: HTMLElement, modifiers: Partial<KeyboardEvent> = {}) => ({ target, ...modifiers }) as unknown as KeyboardEvent
const focus = (activeElement: HTMLElement | null) => vi.stubGlobal("document", { activeElement })

afterEach(() => vi.unstubAllGlobals())

describe("isTypingTarget", () => {
  it("is true in a field, in an editor and with a modifier held", () => {
    focus(null)
    expect(isTypingTarget(press(element("INPUT")))).toBe(true)
    expect(isTypingTarget(press(element("DIV", true)))).toBe(true)
    expect(isTypingTarget(press(element("DIV"), { metaKey: true }))).toBe(true)
  })

  // The search window hands each key to its highlighted row, which sends it again from there
  it("is true while a field has the focus, wherever the event comes from", () => {
    focus(element("INPUT"))
    expect(isTypingTarget(press(element("DIV")))).toBe(true)
  })

  it("is false anywhere else", () => {
    focus(element("BODY"))
    expect(isTypingTarget(press(element("DIV")))).toBe(false)
  })
})

describe("watchFocusKeys", () => {
  const page = new EventTarget()
  const root = { dataset: {} as DOMStringMap }
  const key = (name: string) => page.dispatchEvent(Object.assign(new Event("keydown"), { key: name }))
  const send = (type: string) => page.dispatchEvent(new Event(type))
  const shown = () => "focusKeys" in root.dataset
  watchFocusKeys(page, root)

  it("shows the focus once Tab or an arrow has moved it, until the pointer is used", () => {
    send("focusin")
    expect(shown()).toBe(false)
    key("Tab")
    expect(shown()).toBe(false)
    send("focusin")
    expect(shown()).toBe(true)
    send("pointerdown")
    send("focusin")
    expect(shown()).toBe(false)
  })

  it("stays quiet when a shortcut is pressed after a click", () => {
    send("pointerdown")
    send("focusin")
    for (const name of ["w", "Escape", "Meta"]) key(name)
    send("focusin")
    expect(shown()).toBe(false)
  })
})
