import { describe, expect, it } from "vitest"
import { PROVIDERS, providerInUse } from "./ai-providers"

describe("providerInUse", () => {
  it("recognises each provider by what it saved", () => {
    for (const p of PROVIDERS) {
      expect(providerInUse({ provider: p.provider, baseUrl: p.baseUrl ?? "" }).id).toBe(p.id)
    }
  })

  it("treats an address it does not know as a server of your own", () => {
    expect(providerInUse({ provider: "direct", baseUrl: "https://models.example.com/v1" }).id).toBe("server")
  })
})
