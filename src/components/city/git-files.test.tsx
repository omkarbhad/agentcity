import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { PlusIcon } from "@/components/ui/icons"
import type { GitChange } from "@/lib/tauri"
import { GitFileRow, GitGroupRow } from "./git-files"

const change = (over: Partial<GitChange> = {}): GitChange => ({
  path: "src/lib/a.ts",
  oldPath: null,
  status: "M",
  staged: false,
  additions: 3,
  deletions: 1,
  ...over,
})

const row = (over?: Partial<GitChange>) =>
  renderToStaticMarkup(
    <GitFileRow change={change(over)} onOpen={() => {}} action={{ icon: PlusIcon, label: "Stage", onClick: () => {} }} />,
  )

describe("GitFileRow", () => {
  it("names the file, its folder, its state and its action", () => {
    const html = row()
    expect(html).toContain(">a.ts<")
    expect(html).toContain(">src/lib<")
    expect(html).toContain('aria-label="Modified"')
    expect(html).toContain('aria-label="Stage a.ts"')
  })

  it("says what a renamed file was called before", () => {
    expect(row({ status: "R", oldPath: "src/old.ts" })).toContain("Renamed: src/old.ts → src/lib/a.ts")
  })

  it("shows an untracked file as new and leaves out counts git does not give", () => {
    const html = row({ status: "?", additions: null, deletions: null })
    expect(html).toContain('aria-label="New"')
    expect(html).not.toContain("+")
  })
})

describe("GitGroupRow", () => {
  it("counts its files", () => {
    expect(renderToStaticMarkup(<GitGroupRow label="Staged" count={1200} />)).toContain((1200).toLocaleString())
  })
})
