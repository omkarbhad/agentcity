import { describe, expect, it } from "vitest"
import type { CitySnapshot, FileData } from "@/lib/types/city"
import {
  getFolderGroupKey,
  regroupSnapshotByFolderDepth,
} from "./island-folder-depth"
import { MAX_ISLANDS } from "./island-geometry"

function makeFile(path: string, district: string): FileData {
  return {
    path,
    district,
    lines: 40,
    language: "typescript",
    functions: [],
    types: [],
    imports: [],
    inDegree: 0,
    outDegree: 0,
    position: { x: 0, y: 0, z: 0 },
    dimensions: { width: 1, height: 1, depth: 1 },
  } as unknown as FileData
}

function makeSnapshot(): CitySnapshot {
  return {
    files: [
      makeFile("src/components/city/scene.tsx", "src"),
      makeFile("src/components/dashboard/home.tsx", "src"),
      makeFile("src/lib/settings.ts", "src"),
      makeFile("src/index.ts", "src"),
      makeFile("README.md", "(root)"),
    ],
    districts: [
      {
        name: "src",
        color: "#3b82f6",
        bounds: { x: 0, z: 0, width: 10, depth: 10 },
      },
      {
        name: "(root)",
        color: "#6b7280",
        bounds: { x: 12, z: 0, width: 4, depth: 4 },
      },
    ],
    metrics: {
      totalFiles: 5,
      totalLines: 200,
      totalFunctions: 0,
      totalTypes: 0,
    },
  } as unknown as CitySnapshot
}

describe("getFolderGroupKey", () => {
  it("groups by exact folder prefix up to depth", () => {
    expect(getFolderGroupKey("src/components/city/scene.tsx", 1)).toBe("src")
    expect(getFolderGroupKey("src/components/city/scene.tsx", 2)).toBe("src/components")
    expect(getFolderGroupKey("src/components/city/scene.tsx", 3)).toBe("src/components/city")
  })

  it("clamps shallow paths without including filename", () => {
    expect(getFolderGroupKey("src/index.ts", 3)).toBe("src")
  })

  it("groups root-level files under (root)", () => {
    expect(getFolderGroupKey("README.md", 1)).toBe("(root)")
    expect(getFolderGroupKey("README.md", 3)).toBe("(root)")
  })

  it("normalizes backslashes and leading ./", () => {
    expect(getFolderGroupKey("./src\\lib\\settings.ts", 2)).toBe("src/lib")
  })

  it("clamps invalid runtime depth values safely to depth 1", () => {
    expect(getFolderGroupKey("src/components/city/scene.tsx", undefined as unknown as 1)).toBe("src")
    expect(getFolderGroupKey("src/components/city/scene.tsx", 0 as unknown as 1)).toBe("src")
  })
})

describe("regroupSnapshotByFolderDepth", () => {
  it("returns exact original reference at depth 1", () => {
    const snap = makeSnapshot()
    expect(regroupSnapshotByFolderDepth(snap, 1)).toBe(snap)
  })

  it("splits districts at depth 2 and preserves file count and parent colors", () => {
    const snap = makeSnapshot()
    const next = regroupSnapshotByFolderDepth(snap, 2)
    expect(next).not.toBe(snap)
    expect(next.files.length).toBe(snap.files.length)
    expect(next.districts.map((d) => d.name).sort()).toEqual([
      "(root)",
      "src",
      "src/components",
      "src/lib",
    ])
    expect(next.files.find((f) => f.path === "src/components/city/scene.tsx")?.district).toBe(
      "src/components"
    )
    expect(next.files.find((f) => f.path === "src/lib/settings.ts")?.district).toBe("src/lib")
    expect(next.files.find((f) => f.path === "src/index.ts")?.district).toBe("src")
    // Exact original districts keep their color; split child islands get valid hex colors.
    expect(next.districts.find((d) => d.name === "src")?.color).toBe("#3b82f6")
    expect(next.districts.find((d) => d.name === "src/components")?.color).toMatch(/^#[0-9a-f]{6}$/i)
    expect(next.districts.find((d) => d.name === "src/lib")?.color).toMatch(/^#[0-9a-f]{6}$/i)
  })

  it("gives only the largest folders an island when there are too many", () => {
    const files = Array.from({ length: 90 }, (_, i) => `drivers/d${i}`).flatMap((folder, i) =>
      Array.from({ length: i + 1 }, (_, k) => makeFile(`${folder}/f${k}.c`, "drivers"))
    )
    const snapshot = { ...makeSnapshot(), files: [...makeSnapshot().files, ...files] }
    const { districts, files: grouped } = regroupSnapshotByFolderDepth(snapshot, 2)
    const names = districts.map((d) => d.name)
    expect(names.length).toBeLessThanOrEqual(MAX_ISLANDS)
    expect(names).toContain("drivers/d89")
    expect(names).not.toContain("drivers/d0")
    expect(grouped.find((f) => f.path === "drivers/d0/f0.c")?.district).toBe("drivers")
    expect(grouped).toHaveLength(snapshot.files.length)
  })

  it("counts the depth from the folder that a city is of", () => {
    const files = ["src/ui/a/x.ts", "src/ui/b/y.ts", "src/lib/z.ts"].map((path) => makeFile(path, path.split("/").slice(0, 2).join("/")))
    const { districts } = regroupSnapshotByFolderDepth({ ...makeSnapshot(), folder: "src", files, districts: [] }, 2)
    expect(districts.map((d) => d.name)).toEqual(["src/lib", "src/ui/a", "src/ui/b"])
  })

  it("splits deeper at depth 3 and caches repeated calls via WeakMap", () => {
    const snap = makeSnapshot()
    const a = regroupSnapshotByFolderDepth(snap, 3)
    const b = regroupSnapshotByFolderDepth(snap, 3)
    expect(a).toBe(b)
    expect(a.districts.map((d) => d.name).sort()).toEqual([
      "(root)",
      "src",
      "src/components/city",
      "src/components/dashboard",
      "src/lib",
    ])
  })
})

describe("a city that is not grouped by folder", () => {
  it("keeps its groups at every depth", () => {
    const city = { ...makeSnapshot(), groupedBy: "extension" as const }
    expect(regroupSnapshotByFolderDepth(city, 3)).toBe(city)
  })
})
