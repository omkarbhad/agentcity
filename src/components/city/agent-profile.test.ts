import { describe, expect, it } from "vitest"
import { DEFAULT_FIELDS, fieldsOf, missingField, newProfileId, profileConfig, sessionsText } from "./agent-profile"

describe("newProfileId", () => {
  it("makes an id out of the name", () => {
    expect(newProfileId(" Internal Bot #2 ")).toBe("custom-internal-bot-2")
    expect(newProfileId("***")).toBe("custom-agent")
  })
})

describe("profileConfig", () => {
  it("keeps what the kind of source reads and drops empty pointers", () => {
    const fields = { ...DEFAULT_FIELDS, path: " ~/bot/*.jsonl ", cwdPath: " " }
    expect(profileConfig("jsonl", fields)).toEqual({
      path: "~/bot/*.jsonl",
      tsPath: "/timestamp",
      sessionIdPath: "/session_id",
      toolNamePath: "/tool",
      filePathPtr: "/path",
    })
    expect(Object.keys(profileConfig("regex", fields))).toEqual(["path", "pattern"])
    expect(Object.keys(profileConfig("sqlite", fields))).toEqual(["path", "query"])
    expect(profileConfig("hook", fields)).toEqual({})
  })

  it("comes back as it was saved", () => {
    const fields = { ...DEFAULT_FIELDS, path: "~/bot.db", query: "SELECT 1" }
    expect(fieldsOf(profileConfig("sqlite", fields))).toEqual(fields)
  })
})

describe("missingField", () => {
  it("names the first thing that is still empty", () => {
    const filled = { ...DEFAULT_FIELDS, path: "~/bot.jsonl" }
    expect(missingField("jsonl", "", filled)).toMatch(/name/i)
    expect(missingField("jsonl", "Bot", DEFAULT_FIELDS)).toMatch(/file/i)
    expect(missingField("regex", "Bot", { ...filled, pattern: "" })).toMatch(/pattern/i)
    expect(missingField("sqlite", "Bot", { ...filled, query: " " })).toMatch(/query/i)
    expect(missingField("jsonl", "Bot", filled)).toBeNull()
    expect(missingField("hook", "Bot", DEFAULT_FIELDS)).toBeNull()
  })
})

describe("sessionsText", () => {
  it("counts the open project first", () => {
    expect(sessionsText({ projectSessions: 1, totalSessions: 40 }, true)).toBe("1 session in this project")
    expect(sessionsText({ projectSessions: 0, totalSessions: 1240 }, true)).toBe("1,240 sessions, none in this project")
    expect(sessionsText({ projectSessions: 0, totalSessions: 1240 }, false)).toBe("1,240 sessions")
    expect(sessionsText({ projectSessions: 0, totalSessions: 0 }, true)).toBe("No sessions yet")
  })
})
