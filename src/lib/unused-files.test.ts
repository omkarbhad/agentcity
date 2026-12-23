import { describe, expect, it } from "vitest"
import { isUnused } from "./unused-files"

const unused = (path: string, importedBy: string[] = []) => isUnused({ path, importedBy })

describe("isUnused", () => {
  it("finds code that no other file imports", () => {
    expect(unused("src/components/old-dialog.tsx")).toBe(true)
    expect(unused("lib/helpers.py")).toBe(true)
    expect(unused("src/components/old-dialog.tsx", ["src/app.tsx"])).toBe(false)
  })

  it("leaves out files that something other than an import starts", () => {
    for (const path of [
      "src/index.ts",
      "src/main.tsx",
      "app/project/page.tsx",
      "src/pages/about.tsx",
      "vite.config.ts",
      ".eslintrc.js",
      "scripts/release.mjs",
      "src/math.test.ts",
      "src/__tests__/math.ts",
      "tests/helpers.py",
      "test_math.py",
      "src/button.stories.tsx",
      "src/env.d.ts",
      "pkg/__init__.py",
      "public/service-worker.js",
    ])
      expect([path, unused(path)]).toEqual([path, false])
  })

  it("says nothing about files whose imports are not followed", () => {
    for (const path of ["README.md", "src/lib.rs", "cmd/server.go", "style.css", "package.json"]) expect([path, unused(path)]).toEqual([path, false])
  })
})
