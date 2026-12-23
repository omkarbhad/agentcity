import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import { ChatInput } from "./chat-input"

const props = {
  value: "",
  onChange: vi.fn(),
  onSend: vi.fn(),
  busy: false,
  onStop: vi.fn(),
  placeholder: "Ask Cody",
  files: ["src/app.tsx"],
  commands: [],
  attached: [],
  onAttachedChange: vi.fn(),
}

describe("ChatInput", () => {
  it("waits with its light out and nothing to send", () => {
    const html = renderToStaticMarkup(<ChatInput {...props} />)
    expect(html).toContain('data-off=""')
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*aria-label="Send"|<button[^>]*aria-label="Send"[^>]*disabled=""/)
    expect(html).toContain('aria-label="Attach a file"')
  })

  it("lights up and offers Stop while an answer is on its way", () => {
    const html = renderToStaticMarkup(<ChatInput {...props} busy />)
    expect(html).not.toContain("data-off")
    expect(html).toContain('aria-label="Stop"')
    expect(html).not.toContain('aria-label="Send"')
  })

  it("lists what is attached, each with a way to take it off", () => {
    const html = renderToStaticMarkup(<ChatInput {...props} attached={["src/app.tsx"]} />)
    expect(html).toContain('aria-label="Remove app.tsx"')
  })
})
