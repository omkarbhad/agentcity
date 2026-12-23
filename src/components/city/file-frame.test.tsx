import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

vi.mock("./speak-button", () => ({ SpeakButton: ({ text }: { text: string }) => <button type="button">Read {text}</button> }))

import { FileFrame, viewNames } from "./file-frame"

const frame = (props: Partial<Parameters<typeof FileFrame>[0]>) =>
  renderToStaticMarkup(
    <FileFrame name="a.ts" path="src/a.ts" kind="code" trail={<span>src / a.ts</span>} loading={false} error={null} {...props}>
      <p>body</p>
    </FileFrame>,
  )

describe("viewNames", () => {
  it("names the two ways to show a file after what they show", () => {
    expect(viewNames("notebook")).toEqual(["Notebook", "Source"])
    expect(viewNames("table")).toEqual(["Table", "Text"])
    expect(viewNames("jsonl")).toEqual(["Viewer", "Text"])
    expect(viewNames("markdown")).toEqual(["Preview", "Source"])
  })
})

describe("FileFrame", () => {
  it("offers Save only for unsaved changes in a file that can be written", () => {
    expect(frame({ dirty: true, onSave: async () => {} })).toContain("Save")
    expect(frame({ dirty: false, onSave: async () => {} })).not.toContain("Save")
    expect(frame({ dirty: true })).not.toContain("Save")
  })

  it("switches views only for a file that has two", () => {
    expect(frame({ kind: "markdown", preview: true, onPreviewChange: () => {} })).toMatch(/Preview.*Source/)
    expect(frame({})).not.toContain("File view")
  })

  it("shows what went wrong in place of the file", () => {
    const html = frame({ error: "It is gone", text: "words" })
    expect(html).toContain("It is gone")
    expect(html).not.toContain("body")
    expect(html).not.toContain("Read words")
  })

  it("says why a file cannot be edited", () => {
    expect(frame({ readOnly: "This city comes from GitHub" })).toMatch(/title="This city comes from GitHub"[^>]*>Read-only/)
  })
})
