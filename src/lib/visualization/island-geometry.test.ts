import { describe, expect, it } from "vitest"
import { getMaxIslandsForDistrictNames } from "./island-geometry"

describe("getMaxIslandsForDistrictNames", () => {
  it("returns 12 for empty, undefined, or top-level folder names", () => {
    expect(getMaxIslandsForDistrictNames([])).toBe(12)
    expect(getMaxIslandsForDistrictNames([undefined, ""])).toBe(12)
    expect(getMaxIslandsForDistrictNames(["src"])).toBe(12)
  })

  it("returns 16 when deepest district name has 1 slash (including trailing slash)", () => {
    expect(getMaxIslandsForDistrictNames(["src/app"])).toBe(16)
    expect(getMaxIslandsForDistrictNames(["src/"])).toBe(16)
  })

  it("returns 20 when deepest district name has 2+ slashes", () => {
    expect(getMaxIslandsForDistrictNames(["src/components/city"])).toBe(20)
    expect(getMaxIslandsForDistrictNames(["a/b/c/d"])).toBe(20)
  })

  it("uses the deepest slash depth when depths are mixed", () => {
    expect(getMaxIslandsForDistrictNames(["src", "a/b/c"])).toBe(20)
  })

  it("keeps caps strictly monotonic across depths (0 < 1 < 2+)", () => {
    const cap0 = getMaxIslandsForDistrictNames(["src"])
    const cap1 = getMaxIslandsForDistrictNames(["src/app"])
    const cap2 = getMaxIslandsForDistrictNames(["src/components/city"])
    expect(cap0).toBeLessThan(cap1)
    expect(cap1).toBeLessThan(cap2)
  })
})
