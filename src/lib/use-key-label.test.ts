import { describe, expect, it } from "vitest"
import { keyLabel } from "./use-key-label"

describe("keyLabel", () => {
  it("names the keys that Windows and Linux keyboards have", () => {
    expect(keyLabel("Search files and code (⌘K)", false)).toBe("Search files and code (Ctrl+K)")
    expect(keyLabel("⌘,", false)).toBe("Ctrl+,")
    expect(keyLabel("⌘Enter", false)).toBe("Ctrl+Enter")
    expect(keyLabel("⌘B or L", false)).toBe("Ctrl+B or L")
    expect(keyLabel("⌘/Shift-click", false)).toBe("Ctrl/Shift-click")
    expect(keyLabel("pinch or ⌘ and scroll", false)).toBe("pinch or Ctrl and scroll")
  })

  it("leaves them alone on a Mac", () => {
    expect(keyLabel("⌘K or /", true)).toBe("⌘K or /")
  })
})
