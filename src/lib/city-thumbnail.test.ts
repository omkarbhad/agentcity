import { beforeEach, describe, expect, it, vi } from "vitest"

const getProjectSnapshotMock = vi.fn()
const getProjectThumbnailDataMock = vi.fn()

vi.mock("@/lib/tauri", () => ({
  getProjectSnapshot: (...args: unknown[]) => getProjectSnapshotMock(...args),
  getProjectThumbnailData: (...args: unknown[]) => getProjectThumbnailDataMock(...args),
}))

import { loadCityThumbnail } from "./city-thumbnail"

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
