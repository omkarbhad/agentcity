import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import { ChatList, CodyStart } from "./assistant-panel"

const chats = [
  { id: "a", title: "How does the parser work?", updatedAt: Date.now() - 3 * 3_600_000 },
  { id: "b", title: "Largest files", updatedAt: Date.now() - 2 * 86_400_000 },
]
const list = { chats, activeId: "b", onOpen: vi.fn(), onDelete: vi.fn() }

describe("ChatList", () => {
  it("lists the chats with their age and marks the open one", () => {
    const html = renderToStaticMarkup(<ChatList {...list} />)
    expect(html).toContain("3h ago")
    expect(html).toContain("2d ago")
    expect(html.match(/aria-current="true"/g)).toHaveLength(1)
    expect(html).toContain('aria-label="Delete Largest files"')
  })

  it("says so when there are none", () => {
    expect(renderToStaticMarkup(<ChatList {...list} chats={[]} />)).toContain("No chats yet")
  })
})

describe("CodyStart", () => {
  it("offers questions to start with and the command for each", () => {
    const html = renderToStaticMarkup(<CodyStart projectName="excalidraw" onAsk={vi.fn()} />)
    expect(html).toContain("excalidraw")
    expect(html).toContain("/overview")
    expect(html).not.toContain("/explain") // needs a file to be attached first
  })
})
