import { describe, expect, it } from "vitest"
import {
  LIGHTHOUSE_BEAM_LENGTH,
  LIGHTHOUSE_BEAM_OFFSET_Z,
  LIGHTHOUSE_BEAM_ROTATION,
  beamEndpointsZ,
} from "./lighthouse-beam"

describe("lighthouse beam geometry", () => {
  it("apex sits at the lantern and the cone flares outward toward the sea", () => {
    const { apexZ, baseZ } = beamEndpointsZ(LIGHTHOUSE_BEAM_ROTATION)
    expect(apexZ).toBeLessThan(baseZ)
    expect(Math.abs(apexZ)).toBeLessThan(0.5)
    // Sanity: the geometry being measured is the shipped one.
    expect(LIGHTHOUSE_BEAM_LENGTH).toBeGreaterThan(0)
    expect(baseZ - apexZ).toBeCloseTo(LIGHTHOUSE_BEAM_LENGTH, 5)
  })

  it("pins the old inverted rotation as the failing case", () => {
    // [Math.PI / 2, 0, 0] — the pre-fix sign — points the apex out to sea.
    const { apexZ, baseZ } = beamEndpointsZ([Math.PI / 2, 0, 0])
    expect(apexZ).toBeGreaterThan(baseZ)
    expect(Math.abs(apexZ - 2 * LIGHTHOUSE_BEAM_OFFSET_Z)).toBeLessThan(0.5)
  })
})
