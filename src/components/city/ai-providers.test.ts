import { describe, expect, it } from "vitest"
import { PROVIDERS, providerInUse } from "./ai-providers"

describe("providerInUse", () => {
  it("recognises each choice by what it saved", () => {
    for (const p of PROVIDERS) expect(providerInUse(p).id).toBe(p.id)
  })

  it("still has a choice to show for a setup that is no longer offered", () => {
    expect(providerInUse({ provider: "gateway" }).id).toBe("server")
  })
})
