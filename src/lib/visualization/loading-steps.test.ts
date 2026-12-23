import { describe, expect, it } from "vitest"
import { loadingSteps } from "./loading-steps"

const project = (folders: number, each: number) =>
  Array.from({ length: folders * each }, (_, i) => ({ path: `pkg${i % folders}/f${i}.ts` }))

describe("loadingSteps", () => {
  it("takes few steps, also through many small folders", () => {
    expect(loadingSteps(project(60, 200))).toHaveLength(15)
    expect(loadingSteps(project(3000, 20)).length).toBeLessThanOrEqual(30)
  })

  it("holds every file once, the files at the top first and each folder together", () => {
    const files = [...project(5, 300), { path: "README.md" }]
    const order = loadingSteps(files).flat()
    expect(new Set(order).size).toBe(files.length)
    expect(files[order[0]].path).toBe("README.md")
    const folders = order.map((i) => files[i].path.split("/")[0])
    expect(folders.filter((folder, i) => folder !== folders[i - 1])).toHaveLength(6)
  })
})
