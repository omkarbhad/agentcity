import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const getProjectSnapshotMock = vi.fn()
const getProjectThumbnailDataMock = vi.fn()

vi.mock("@/lib/tauri", () => ({
  getProjectSnapshot: (...args: unknown[]) => getProjectSnapshotMock(...args),
  getProjectThumbnailData: (...args: unknown[]) => getProjectThumbnailDataMock(...args),
}))

import { forgetCityPictures, getCityPicture, loadCityThumbnail, saveCityPhoto } from "./city-thumbnail"

describe("loadCityThumbnail", () => {
  beforeEach(() => {
    getProjectSnapshotMock.mockReset()
    getProjectThumbnailDataMock.mockReset()
  })

  it("uses getProjectThumbnailData and never calls getProjectSnapshot", async () => {
    getProjectThumbnailDataMock.mockResolvedValueOnce(null)

    const result = await loadCityThumbnail("proj-1", "v1", "dark")

    expect(result).toBeNull()
    expect(getProjectThumbnailDataMock).toHaveBeenCalledTimes(1)
    expect(getProjectThumbnailDataMock).toHaveBeenCalledWith("proj-1")
    expect(getProjectSnapshotMock).not.toHaveBeenCalled()
  })

  it("returns null without throwing when thumbnail data has empty files", async () => {
    getProjectThumbnailDataMock.mockResolvedValueOnce({
      districts: [],
      files: [],
    })

    const result = await loadCityThumbnail("proj-2", "v1", "light")

    expect(result).toBeNull()
    expect(getProjectThumbnailDataMock).toHaveBeenCalledWith("proj-2")
    expect(getProjectSnapshotMock).not.toHaveBeenCalled()
  })
})

describe("city photos", () => {
  const kept = new Map<string, string>()
  beforeEach(() => {
    kept.clear()
    vi.stubGlobal("window", {
      localStorage: {
        get length() {
          return kept.size
        },
        key: (i: number) => [...kept.keys()][i] ?? null,
        getItem: (key: string) => kept.get(key) ?? null,
        setItem: (key: string, value: string) => void kept.set(key, value),
        removeItem: (key: string) => void kept.delete(key),
      },
    })
  })
  afterEach(() => vi.unstubAllGlobals())
  const photosKept = () => [...kept.keys()].filter((key) => key.startsWith("agentcity:photo:"))

  it("shows the photo by the light of the window, else by the other one", () => {
    expect(getCityPicture("a", "v1", "light")).toBeNull()
    saveCityPhoto("a", "dark", "night")
    expect(getCityPicture("a", "v1", "light")).toEqual({ src: "night", theme: "dark" })
    saveCityPhoto("a", "light", "day")
    expect(getCityPicture("a", "v1", "light")).toEqual({ src: "day", theme: "light" })
  })

  it("keeps the twelve newest and forgets a city that is gone", () => {
    for (let i = 0; i < 14; i++) saveCityPhoto(`c${i}`, "dark", "x")
    saveCityPhoto("c3", "dark", "again")
    expect(photosKept()).toHaveLength(12)
    expect(kept.has("agentcity:photo:c1:dark")).toBe(false)
    expect(kept.get("agentcity:photo:c3:dark")).toBe("again")
    forgetCityPictures("c3")
    expect(photosKept()).toHaveLength(11)
    expect(getCityPicture("c3", "v1", "dark")).toBeNull()
  })

  it("does without storage", () => {
    vi.stubGlobal("window", {
      get localStorage(): Storage {
        throw new Error("closed")
      },
    })
    saveCityPhoto("b", "dark", "night")
    expect(getCityPicture("b", "v1", "dark")?.src).toBe("night")
    expect(() => forgetCityPictures("b")).not.toThrow()
    expect(getCityPicture("b", "v1", "dark")).toBeNull()
  })
})
