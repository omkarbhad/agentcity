import { describe, expect, it } from "vitest"
import { activeToken, matchCommands, matchFiles } from "./chat-suggestions"

describe("activeToken", () => {
  it("finds a file being typed at the caret, not one later in the text", () => {
    expect(activeToken("look at @src/ma", 15)).toEqual({ kind: "file", query: "src/ma", start: 8 })
    expect(activeToken("look at @main and this", 13)).toEqual({ kind: "file", query: "main", start: 8 })
    expect(activeToken("look at @main and this", 22)).toBeNull()
  })

  it("ignores an @ inside a word, such as an email address", () => {
    expect(activeToken("ask me@example", 14)).toBeNull()
  })

  it("only treats a slash as a command at the very start", () => {
    expect(activeToken("/hu", 3)).toEqual({ kind: "command", query: "hu", start: 0 })
    expect(activeToken("see /hu", 7)).toBeNull()
  })
})

describe("matchFiles", () => {
  const files = ["src/domain/main.rs", "docs/main-page.md", "main/readme.md", "src/app.tsx"]

  it("puts names that start with the query before paths that contain it", () => {
    expect(matchFiles(files, "MAIN")).toEqual(["src/domain/main.rs", "docs/main-page.md", "main/readme.md"])
  })

  it("leaves out files that are already attached and caps the list", () => {
    expect(matchFiles(files, "main", ["docs/main-page.md"])).toEqual(["src/domain/main.rs", "main/readme.md"])
    expect(matchFiles(Array.from({ length: 50 }, (_, i) => `a/f${i}.ts`), "")).toHaveLength(8)
  })

  it("puts the file that is open first, as long as it fits what is typed", () => {
    expect(matchFiles(files, "", [], "src/app.tsx")).toEqual(["src/app.tsx", ...files.slice(0, 3)])
    expect(matchFiles(files, "main", [], "src/app.tsx")).not.toContain("src/app.tsx")
    expect(matchFiles(files, "", ["src/app.tsx"], "src/app.tsx")).not.toContain("src/app.tsx")
  })
})

it("matches commands by the start of their name", () => {
  const commands = ["overview", "hubs"].map((name) => ({ name, hint: "", prompt: "" }))
  expect(matchCommands(commands, "Hu").map((c) => c.name)).toEqual(["hubs"])
})
