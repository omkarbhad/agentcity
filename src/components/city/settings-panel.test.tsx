import type { ComponentProps } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

vi.mock("radix-ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("radix-ui")>()
  const Pass = ({ children, ...props }: ComponentProps<"div">) => <div {...props}>{children}</div>
  return {
    ...actual,
    Dialog: {
      Root: Pass,
      Trigger: Pass,
      Portal: Pass,
      Close: Pass,
      Overlay: Pass,
      Content: Pass,
      Title: Pass,
      Description: Pass,
    },
  }
})

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: undefined, isLoading: false }),
  useMutation: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}))

vi.mock("@/lib/settings", () => ({
  APPEARANCES: [{ key: "system", label: "System" }],
  TERRAIN_STYLES: [{ key: "seawall", label: "Seawall", hint: "Harbor wall" }],
  ISLAND_LAYOUTS: [{ key: "archipelago", label: "Archipelago" }],
  UI_FONTS: [{ key: "sans", label: "Sans", family: "sans-serif" }],
  MONO_FONTS: [{ key: "mono", label: "Mono", family: "monospace" }],
  FILE_ICON_THEMES: [{ key: "material", label: "Material", description: "Default icons" }],
  useSettings: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      appearance: "system",
      setAppearance: vi.fn(),
      terrainStyle: "seawall",
      setTerrainStyle: vi.fn(),
      islandLayout: "archipelago",
      setIslandLayout: vi.fn(),
      islandFolderDepth: 1,
      setIslandFolderDepth: vi.fn(),
      showTrees: true,
      setShowTrees: vi.fn(),
      uiFont: "sans",
      setUiFont: vi.fn(),
      monoFont: "mono",
      setMonoFont: vi.fn(),
      fileIconTheme: "material",
      setFileIconTheme: vi.fn(),
      indentGuides: true,
      setIndentGuides: vi.fn(),
      textHighlight: true,
      setTextHighlight: vi.fn(),
      autoOpenPreview: true,
      setAutoOpenPreview: vi.fn(),
      defaultReadVoice: "",
      setDefaultReadVoice: vi.fn(),
    }),
}))

vi.mock("@/lib/tauri", () => ({
  getAgentProfiles: vi.fn(async () => []),
  upsertAgentProfile: vi.fn(),
  deleteAgentProfile: vi.fn(),
  getIngestConfig: vi.fn(async () => null),
  setIngestEnabled: vi.fn(),
  regenerateIngestToken: vi.fn(),
  getGithubTokenStatus: vi.fn(async () => ({ configured: false })),
  setGithubToken: vi.fn(),
  clearGithubToken: vi.fn(),
  getOpenUiConfig: vi.fn(async () => null),
  saveOpenUiConfig: vi.fn(),
  testOpenUiConnection: vi.fn(),
  listOpenUiModels: vi.fn(),
  listOpenUiSkills: vi.fn(),
  isTauri: () => false,
}))

vi.mock("@/components/logo", () => ({
  AssistantMascot: () => <span data-mascot />,
  LogoMark: () => <span data-logo />,
}))

import { DialogContent } from "@codecity/ui/components/dialog"
import { SETTINGS_DIALOG_MAX_WIDTH, SettingsPanel } from "./settings-panel"

describe("SettingsPanel layout", () => {
  it("renders wider w-[208px] rail, h-[min(72vh,560px)] landscape height, --border-pixel divider, and px-7 py-5 padding", () => {
    const html = renderToStaticMarkup(<SettingsPanel initialTab="appearance" />)
    expect(html).toContain("w-[208px]")
    expect(html).toContain("h-[min(72vh,560px)]")
    expect(html).toContain("min-h-0 overflow-hidden")
    expect(html).toContain("border-(--border-pixel)")
    expect(html).toContain("px-7 py-5")
    expect(html).not.toContain("h-[min(76vh,680px)]")
    expect(html).not.toContain("w-[168px]")
    expect(html).not.toContain("h-[520px]")
  })

  it("renders Theme as a compact side-by-side row with justify-between", () => {
    const html = renderToStaticMarkup(<SettingsPanel initialTab="appearance" />)
    const themeIdx = html.indexOf(">Theme</h3>")
    expect(themeIdx).toBeGreaterThan(-1)
    const sectionStart = html.lastIndexOf("<section", themeIdx)
    const sectionEnd = html.indexOf("</section>", themeIdx)
    const themeSection = html.slice(sectionStart, sectionEnd)
    expect(themeSection).toContain("justify-between")
    expect(themeSection).not.toContain('class="w-full"')
  })

  it("caps Explorer tab content width at max-w-[640px]", () => {
    const html = renderToStaticMarkup(<SettingsPanel initialTab="explorer" />)
    expect(html).toContain("max-w-[640px]")
  })

  it("strips sm:max-w-lg from DialogContent when given SETTINGS_DIALOG_MAX_WIDTH", () => {
    const html = renderToStaticMarkup(
      <DialogContent className={SETTINGS_DIALOG_MAX_WIDTH}>
        <span>content</span>
      </DialogContent>,
    )
    expect(html).toContain("sm:max-w-[920px]")
    expect(html).not.toContain("sm:max-w-lg")
  })

  it("retains sm:max-w-lg when given unprefixed max-w-[920px] (negative regression control)", () => {
    const html = renderToStaticMarkup(
      <DialogContent className="max-w-[920px]">
        <span>content</span>
      </DialogContent>,
    )
    expect(html).toContain("sm:max-w-lg")
    expect(html).toContain("max-w-[920px]")
  })
})
