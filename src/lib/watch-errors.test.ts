import { describe, expect, it } from "vitest"
import { RequestError } from "./tauri"
import { describeError } from "./watch-errors"

describe("describeError", () => {
  it("keeps the kind, message and stack of an error", () => {
    const error = new TypeError("x is undefined")
    expect(describeError(error)).toEqual({ message: "TypeError: x is undefined", detail: error.stack })
  })

  it("accepts anything that can be thrown", () => {
    expect(describeError("plain text")).toEqual({ message: "plain text", detail: "" })
    expect(describeError(undefined)).toEqual({ message: "undefined", detail: "" })
  })

  it("leaves out failed requests, which the backend records, and harmless notices", () => {
    expect(describeError(new RequestError("No such file (-32602)"))).toBeNull()
    expect(describeError("ResizeObserver loop completed with undelivered notifications.")).toBeNull()
  })
})
