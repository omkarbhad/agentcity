import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { ComponentProps, ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("radix-ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("radix-ui")>()
  const Pass = ({ children, asChild: _, ...props }: ComponentProps<"div"> & { asChild?: boolean }) => <div {...props}>{children}</div>
  return {
    ...actual,
    Dialog: { Root: Pass, Trigger: Pass, Portal: Pass, Close: Pass, Overlay: Pass, Content: Pass, Title: Pass, Description: Pass },
  }
})
vi.mock("@/components/logo", () => ({ AssistantMascot: () => <span data-mascot /> }))

import { useSettings } from "@/lib/settings"
import { SettingsDialog, SettingsPanel } from "./settings-panel"

const render = (node: ReactNode) =>
  renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>)
// Static markup is rendered from the store's initial state
const initial = useSettings.getInitialState()
const defaults = { ...initial }

describe("SettingsPanel", () => {
  afterEach(() => void Object.assign(initial, defaults))

  it("offers islands and their depth only while the city has islands", () => {
    const rows = () => [...render(<SettingsPanel tab="appearance" />).matchAll(/block text-\[13px\][^>]*>([^<]+)</g)].map((m) => m[1])
    expect(rows()).toEqual(expect.arrayContaining(["Ground", "Islands", "Folder depth"]))

    Object.assign(initial, { islandLayout: "single" })
    expect(rows()).toContain("Islands")
    expect(rows()).not.toContain("Folder depth")

    Object.assign(initial, { terrainStyle: "plain" })
    expect(rows()).not.toContain("Islands")
  })

  it("opens on the tab it was asked for", () => {
    const current = (html: string) => html.match(/aria-current="page"[^>]*>.*?<\/button>/)?.[0]
    expect(current(render(<SettingsDialog initialTab="ai" />))).toContain("Cody")
    expect(current(render(<SettingsDialog />))).toContain("Appearance")
  })

  it("calls the assistant what the user calls it", () => {
    Object.assign(initial, { cody: { ...initial.cody, name: "Ada" } })
    expect(render(<SettingsDialog />)).toContain("Ada")
  })
})
