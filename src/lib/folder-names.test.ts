import { describe, expect, it } from "vitest"
import { shortFolderNames } from "./folder-names"

describe("shortFolderNames", () => {
  it("uses the last part of the path, with its parent where folders share a name", () => {
    const names = shortFolderNames(["packages/core/src", "packages/ui/src", "packages/core/actions", "docs", "(root)"])
    expect([...names.values()]).toEqual(["core/src", "ui/src", "actions", "docs", "(root)"])
  })
})
