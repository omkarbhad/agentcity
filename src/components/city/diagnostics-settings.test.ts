import { describe, expect, it } from "vitest"
import { reportText } from "./diagnostics-settings"

describe("reportText", () => {
  it("lists every error with where and how often it happened", () => {
    const at = Date.UTC(2026, 0, 2, 3, 4, 5)
    const entry = { source: "request" as const, message: "No such table", detail: "files.sqlitePage", firstMs: at, lastMs: at }
    const text = reportText({
      entries: [
        { ...entry, count: 1 },
        { ...entry, source: "crash", message: "The window stopped", detail: "", count: 3 },
      ],
      path: "~/errors.jsonl",
      logPath: "~/agentcity.log",
      version: "1.0.0",
      platform: "macos aarch64",
    })
    expect(text).toBe(
      [
        "Agentcity 1.0.0 on macos aarch64",
        "[request] No such table\n(2026-01-02T03:04:05.000Z)\nfiles.sqlitePage",
        "[crash] The window stopped\n(3 times, last 2026-01-02T03:04:05.000Z)",
      ].join("\n\n"),
    )
  })
})
