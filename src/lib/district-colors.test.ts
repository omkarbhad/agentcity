import { describe, expect, it } from "vitest"
import { DISTRICT_COLORS, buildFolderColorMap, getFileColor, getInternalFolderKey, recolorSnapshot } from "./district-colors"

const files = (folder: string, count: number) =>
  Array.from({ length: count }, (_, i) => ({ path: folder ? `${folder}/file${i}.ts` : `file${i}.json` }))

/** Hue in degrees, to tell one part of the city from another. */
function hue(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
  const max = Math.max(r, g, b)
  const d = max - Math.min(r, g, b)
  const turn = max === r ? (g - b) / d : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return (turn * 60 + 360) % 360
}
const apart = (a: string, b: string) => {
  const d = Math.abs(hue(a) - hue(b))
  return Math.min(d, 360 - d)
}

const app = {
  files: [
    ...files("", 3),
    ...files("src", 2),
    ...files("src/components", 40),
    ...files("src/components/icons", 2),
    ...files("src/components/menu", 2),
    ...files("src/lib", 30),
    ...files("server", 20),
    ...files("server/routes/v1", 2),
    ...files("docs", 1),
  ],
}

describe("buildFolderColorMap", () => {
  const colors = buildFolderColorMap(app)
  const of = (folder: string) => colors.get(folder)!

  it("gives every folder with files a colour", () => {
    expect([...colors.keys()].sort()).toEqual([...new Set(app.files.map(getInternalFolderKey))].sort())
    for (const color of colors.values()) expect(color).toMatch(/^#[0-9a-f]{6}$/)
  })

  it("paints the small folders of a part in shades of its colour", () => {
    expect(apart(of("src/components/icons"), of("src/components"))).toBeLessThan(4)
    expect(apart(of("server/routes/v1"), of("server"))).toBeLessThan(4)
    expect(new Set([of("src/components"), of("src/components/icons"), of("src/components/menu")]).size).toBe(3)
  })

  it("gives large parts of the project hues of their own", () => {
    const parts = ["src/components", "src/lib", "server"].map(of)
    for (const a of parts) for (const b of parts) if (a !== b) expect(apart(a, b)).toBeGreaterThan(20)
  })

  it("keeps up to twelve parts apart, and still colours the ones after that", () => {
    const many = buildFolderColorMap({ files: Array.from({ length: 30 }, (_, i) => files(`pkg${i}`, 40 - i)).flat() })
    const list = [...many.values()]
    expect(new Set(list).size).toBe(30)
    const first = list.slice(0, 12)
    const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
    const distance = (a: string, b: string) => Math.hypot(...channels(a).map((c, i) => c - channels(b)[i]))
    first.forEach((a, i) => first.slice(i + 1).forEach((b) => expect(distance(a, b)).toBeGreaterThan(35)))
  })

  it("depends on the paths alone, so a folder looks the same in every layout", () => {
    const regrouped = { files: app.files.map((f) => ({ ...f, district: "ts", position: { x: 1, z: 2 } })).reverse() }
    expect(new Map([...buildFolderColorMap(regrouped)].sort())).toEqual(new Map([...colors].sort()))
  })

  it("is computed once per snapshot", () => {
    expect(buildFolderColorMap(app)).toBe(colors)
  })

  it("handles a repository with tens of thousands of folders", () => {
    const big = { files: Array.from({ length: 60_000 }, (_, i) => ({ path: `core/pkg${i % 200}/mod${i % 30_000}/f${i}.ts` })) }
    expect(buildFolderColorMap(big).size).toBe(30_000)
  })
})

describe("recolorSnapshot", () => {
  it("moves districts saved with an older palette to the current one", () => {
    const snapshot = { districts: [{ name: "core", color: "#00e5ff" }, { name: "ui", color: "#00e676" }] }
    recolorSnapshot(snapshot)
    expect(snapshot.districts.map((d) => d.color)).toEqual(DISTRICT_COLORS.slice(0, 2))
  })
})

describe("getFileColor", () => {
  const place = (path: string, district: string) => ({ path, district })
  const placed = [
    ...Array.from({ length: 6 }, (_, i) => place(`src/a${i}.ts`, ".ts")),
    place("lib/b.ts", ".ts"),
    place("src/one.css", ".css"),
    place("lib/two.css", ".css"),
  ]

  it("follows the folder in a city of folders", () => {
    const city = { files: placed }
    expect(getFileColor(city, placed[0])).toBe(getFileColor(city, placed[7]))
  })

  it("follows the group in a city grouped another way, with folders as shades", () => {
    const city = { files: placed, groupedBy: "extension" }
    expect(apart(getFileColor(city, placed[0]), getFileColor(city, placed[6]))).toBeLessThan(4)
    expect(getFileColor(city, placed[0])).not.toBe(getFileColor(city, placed[6]))
    expect(apart(getFileColor(city, placed[0]), getFileColor(city, placed[7]))).toBeGreaterThan(20)
  })
})
