import { expect, it, vi } from "vitest"

vi.mock("./agent-markers", () => ({ AgentMarkers: () => null }))

import { claimSpace } from "./city-network-canvas"

it("gives a name its place only where no other name is", () => {
  const taken: Parameters<typeof claimSpace>[1] = []
  expect(claimSpace({ x0: 0, x1: 10, y0: 0, y1: 5 }, taken)).toBe(true)
  expect(claimSpace({ x0: 9, x1: 20, y0: 4, y1: 9 }, taken)).toBe(false)
  expect(claimSpace({ x0: 10, x1: 20, y0: 0, y1: 5 }, taken)).toBe(true)
  expect(taken).toHaveLength(2)
})
