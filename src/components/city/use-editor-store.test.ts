import { beforeEach, describe, expect, it, vi } from "vitest"

const tauriMocks = vi.hoisted(() => ({
  createFile: vi.fn(async () => {}),
  createDir: vi.fn(async () => {}),
  deleteFile: vi.fn(async () => {}),
  duplicatePath: vi.fn(async (_repo: string, p: string) => `${p}-copy`),
  copyPaths: vi.fn(async () => []),
  getSourceFile: vi.fn(async (_repo: string, _p: string) => ""),
  renameFile: vi.fn(async () => {}),
  writeFile: vi.fn(async () => {}),
}))

vi.mock("@/lib/tauri", () => tauriMocks)
vi.mock("@/lib/opened-files", () => ({
  statProjectFile: vi.fn(async () => null),
}))

import { CITY_TAB, DIFF_TAB, useEditorStore } from "./use-editor-store"

describe("useEditorStore file manager actions", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useEditorStore.setState({
      repoUrl: "/repo/demo",
      filesChanged: vi.fn(),
      dialog: null,
      tabs: [],
      active: null,
    })
  })

  it("calls createDir RPC and triggers filesChanged", async () => {
    const store = useEditorStore.getState() as unknown as Record<string, unknown>
    expect(store.createDir).toBeDefined()
    await (store.createDir as (path: string) => Promise<void>)("src/new-folder")
    expect(tauriMocks.createDir).toHaveBeenCalledWith("/repo/demo", "src/new-folder")
    expect(useEditorStore.getState().filesChanged).toHaveBeenCalledTimes(1)
  })

  it("calls duplicatePath RPC and triggers filesChanged", async () => {
    const store = useEditorStore.getState() as unknown as Record<string, unknown>
    expect(store.duplicate).toBeDefined()
    await (store.duplicate as (path: string) => Promise<void>)("src/a.ts")
    expect(tauriMocks.duplicatePath).toHaveBeenCalledWith("/repo/demo", "src/a.ts")
    expect(useEditorStore.getState().filesChanged).toHaveBeenCalledTimes(1)
  })

  it("pastes copied paths via copyPaths and keeps clipboard", async () => {
    const store = useEditorStore.getState() as unknown as Record<string, unknown>
    expect(store.setClipboard).toBeDefined()
    expect(store.pasteInto).toBeDefined()
    ;(store.setClipboard as (c: { mode: "cut" | "copy"; paths: string[] } | null) => void)({
      mode: "copy",
      paths: ["src/a.ts"],
    })
    await (store.pasteInto as (destDir: string) => Promise<void>)("src/sub")
    expect(tauriMocks.copyPaths).toHaveBeenCalledWith("/repo/demo", ["src/a.ts"], "src/sub")
    expect((useEditorStore.getState() as unknown as Record<string, unknown>).clipboard).toEqual({
      mode: "copy",
      paths: ["src/a.ts"],
    })
    expect(useEditorStore.getState().filesChanged).toHaveBeenCalledTimes(1)
  })

  it("pastes cut paths via rename and clears clipboard", async () => {
    const store = useEditorStore.getState() as unknown as Record<string, unknown>
    ;(store.setClipboard as (c: { mode: "cut" | "copy"; paths: string[] } | null) => void)({
      mode: "cut",
      paths: ["src/a.ts"],
    })
    await (store.pasteInto as (destDir: string) => Promise<void>)("src/sub")
    expect(tauriMocks.renameFile).toHaveBeenCalledWith("/repo/demo", "src/a.ts", "src/sub/a.ts")
    expect((useEditorStore.getState() as unknown as Record<string, unknown>).clipboard).toBeNull()
    expect(useEditorStore.getState().filesChanged).toHaveBeenCalledTimes(1)
  })

  it("reloadCleanOpenTabs reloads clean tabs, skips dirty tabs, and swallows read errors", async () => {
    useEditorStore.setState({
      repoUrl: "/repo/demo",
      tabs: [
        { path: "src/clean.ts", content: "old", saved: "old", loading: false, error: null, revealFunction: null },
        { path: "src/dirty.ts", content: "edited", saved: "orig", loading: false, error: null, revealFunction: null },
        { path: "src/gone.ts", content: "keep", saved: "keep", loading: false, error: null, revealFunction: null },
      ],
    })
    tauriMocks.getSourceFile.mockImplementation(async (_repo: string, p: string) => {
      if (p === "src/clean.ts") return "fresh"
      if (p === "src/gone.ts") throw new Error("not found")
      return "should-not-read"
    })
    await useEditorStore.getState().reloadCleanOpenTabs()
    const tabs = useEditorStore.getState().tabs
    expect(tabs.find((t) => t.path === "src/clean.ts")?.content).toBe("fresh")
    expect(tabs.find((t) => t.path === "src/clean.ts")?.saved).toBe("fresh")
    expect(tabs.find((t) => t.path === "src/dirty.ts")?.content).toBe("edited")
    expect(tabs.find((t) => t.path === "src/gone.ts")?.content).toBe("keep")
    expect(tauriMocks.getSourceFile).not.toHaveBeenCalledWith("/repo/demo", "src/dirty.ts")
  })

  it("clears clipboard on setRepoUrl switch and reset()", () => {
    useEditorStore.getState().setClipboard({ mode: "cut", paths: ["src/a.ts"] })
    useEditorStore.getState().setRepoUrl("/repo/other")
    expect(useEditorStore.getState().clipboard).toBeNull()

    useEditorStore.getState().setClipboard({ mode: "copy", paths: ["src/b.ts"] })
    useEditorStore.getState().reset()
    expect(useEditorStore.getState().clipboard).toBeNull()
  })

  it("pasteInto skips self/descendant cut paste and keeps remaining paths on partial failure", async () => {
    useEditorStore.setState({
      repoUrl: "/repo/demo",
      clipboard: { mode: "cut", paths: ["src", "src/ok.ts", "src/fail.ts"] },
    })
    tauriMocks.renameFile.mockImplementationOnce(async () => {})
    tauriMocks.renameFile.mockImplementationOnce(async () => {
      throw new Error("disk error")
    })

    await expect(useEditorStore.getState().pasteInto("src/nested")).rejects.toThrow("disk error")
    // "src" was skipped because "src/nested" is inside "src"
    expect(tauriMocks.renameFile).toHaveBeenCalledWith("/repo/demo", "src/ok.ts", "src/nested/ok.ts")
    expect(useEditorStore.getState().clipboard).toEqual({
      mode: "cut",
      paths: ["src/fail.ts"],
    })
    expect(useEditorStore.getState().filesChanged).toHaveBeenCalledTimes(1)
  })
})

describe("useEditorStore Git diff tab", () => {
  const diff = (sha: string) => ({ dir: "", source: { kind: "commit" as const, sha }, file: null, subject: sha })
  const tabPaths = () => useEditorStore.getState().tabs.map((tab) => tab.path)

  beforeEach(() => {
    vi.clearAllMocks()
    useEditorStore.setState({ repoUrl: "/repo/demo", tabs: [], active: null })
  })

  it("shows every diff in one tab, so clicking through commits does not pile up tabs", () => {
    const { open, openDiff } = useEditorStore.getState()
    openDiff(diff("a"))
    open("src/a.ts")
    openDiff(diff("b"))
    expect(tabPaths()).toEqual([DIFF_TAB, "src/a.ts"])
    expect(useEditorStore.getState().active).toBe(DIFF_TAB)
    expect(useEditorStore.getState().tabs[0].diff?.subject).toBe("b")
  })

  it("is never read from disk as a file", async () => {
    useEditorStore.getState().openDiff(diff("a"))
    await useEditorStore.getState().reloadCleanOpenTabs()
    expect(tauriMocks.getSourceFile).not.toHaveBeenCalled()
  })
})

describe("tabs with the city of one folder", () => {
  const store = () => useEditorStore.getState()
  beforeEach(() => {
    useEditorStore.setState({ repoUrl: "/repo/demo", tabs: [], active: null, cityFolders: [], cityFolder: null, pinnedByRepo: {} })
  })

  it("opens one tab per folder and goes back to the whole project", () => {
    store().openCity("src/ui")
    store().openCity("src/lib")
    store().openCity("src/ui")
    expect(store()).toMatchObject({ cityFolders: ["src/ui", "src/lib"], cityFolder: "src/ui", active: null })
    store().activate(`${CITY_TAB}src/lib`)
    expect(store().cityFolder).toBe("src/lib")
    store().activate(null)
    expect(store()).toMatchObject({ cityFolders: ["src/ui", "src/lib"], cityFolder: null })
  })

  it("keeps the folder behind a file that is opened, and shows the project when its tab closes", () => {
    store().openCity("src/ui")
    store().open("src/ui/a.ts")
    expect(store()).toMatchObject({ cityFolder: "src/ui", active: "src/ui/a.ts" })
    store().requestClose("src/ui/a.ts")
    expect(store()).toMatchObject({ cityFolder: "src/ui", active: null })
    store().requestClose(`${CITY_TAB}src/ui`)
    expect(store()).toMatchObject({ cityFolders: [], cityFolder: null })
  })

  it("follows a folder that is renamed and closes one that is deleted or belongs to another project", async () => {
    store().openCity("src/ui")
    await store().rename("src", "app")
    expect(store()).toMatchObject({ cityFolders: ["app/ui"], cityFolder: "app/ui" })
    await store().remove(["app"])
    expect(store()).toMatchObject({ cityFolders: [], cityFolder: null })
    store().openCity("src/ui")
    store().setRepoUrl("/repo/other")
    expect(store()).toMatchObject({ cityFolders: [], cityFolder: null })
  })

  it("closes with the other tabs", () => {
    store().openCity("src/ui")
    store().openCity("src/lib")
    store().closeOthers(`${CITY_TAB}src/ui`)
    expect(store()).toMatchObject({ cityFolders: ["src/ui"], cityFolder: "src/ui", active: null })
    store().closeAll()
    expect(store()).toMatchObject({ cityFolders: [], cityFolder: null })
  })
})
