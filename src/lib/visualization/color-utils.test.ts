import { describe, expect, it } from "vitest"
import * as THREE from "three"
import type { FileData } from "@/lib/types/city"
import type { VisualizationMode } from "@/components/city/use-city-store"
import { DIMMED, getBuildingColor } from "./color-utils"

const file = (over: Partial<FileData> = {}) =>
  ({ path: "a.ts", lines: 10, complexity: 1, imports: [], importedBy: [], functions: [], types: [], ...over }) as unknown as FileData

const shade = (mode: VisualizationMode, over: Partial<FileData>, dimTo?: string) => {
  const color = getBuildingColor(file(over), mode, "#5b8def", dimTo)
  return color.getHSL({ h: 0, s: 0, l: 0 }, THREE.SRGBColorSpace)
}

const many = (count: number) => Array.from({ length: count }, (_, i) => `f${i}.ts`)

describe("getBuildingColor", () => {
  it("runs from green to red as files get more complex", () => {
    const [simple, medium, complex] = [1, 20, 60].map((complexity) => shade("complexity", { complexity }))
    expect(simple.h).toBeGreaterThan(0.3)
    expect(simple.h).toBeLessThan(0.5)
    expect(medium.h).toBeLessThan(0.17)
    expect(medium.h).toBeGreaterThan(0.04)
    expect(Math.min(complex.h, 1 - complex.h)).toBeLessThan(0.04)
  })

  it("runs from blue to red as files get longer", () => {
    const [small, , large] = [5, 250, 2500].map((lines) => shade("filesize", { lines }))
    expect(small.h).toBeGreaterThan(0.55)
    expect(Math.min(large.h, 1 - large.h)).toBeLessThan(0.04)
  })

  it("lets the files that need a look stand out from the rest", () => {
    // Quiet colours for what is fine, so a city of simple files does not shout
    expect(shade("complexity", { complexity: 60 }).s).toBeGreaterThan(shade("complexity", { complexity: 1 }).s)
    expect(shade("unused", {}).s).toBeGreaterThan(shade("unused", { importedBy: ["b.ts"] }).s + 0.2)
    expect(shade("types", { types: many(9) as never }).s).toBeGreaterThan(shade("types", {}).s + 0.2)
  })

  it("changes without jumps along a scale", () => {
    for (const [mode, key, end] of [["complexity", "complexity", 45], ["filesize", "lines", 2000]] as const) {
      let previous: THREE.Color | null = null
      for (let i = 0; i <= 100; i++) {
        const color = getBuildingColor(file({ [key]: (end * i) / 100 }), mode, "#5b8def").clone()
        if (previous) expect(Math.hypot(color.r - previous.r, color.g - previous.g, color.b - previous.b)).toBeLessThan(0.1)
        previous = color
      }
    }
  })

  it("fades unrelated files towards the ground, dark by night and pale by day", () => {
    expect(shade("dependencies", {}, DIMMED.dark).l).toBeLessThan(0.3)
    expect(shade("dependencies", {}, DIMMED.light).l).toBeGreaterThan(0.65)
    expect(shade("dependencies", {}, DIMMED.dark).s).toBeLessThan(shade("dependencies", {}).s / 2)
  })
})
