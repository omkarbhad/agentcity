import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), back: vi.fn() }),
}))

import { LoadStrip } from "./load-strip"
import { CityLoadingSkeleton, Loader } from "@/components/ui/loader"

describe("LoadStrip", () => {
  it("announces itself, shows how far it is, and moves only what the GPU can move", () => {
    const html = renderToStaticMarkup(
      <LoadStrip label="Loading buildings" percent={42} detail="420 / 1,000" />,
    )

    expect(html).toContain('role="status"')
    expect(html).toContain('aria-live="polite"')
    expect(html).toContain("transition-[transform,opacity]")
    expect(html).not.toContain("transition-all")
    expect(html).toContain("42%")
    expect(html).toContain("420 / 1,000")
  })

  it("moves without a number until there is one, and stops at 100%", () => {
    const lowHtml = renderToStaticMarkup(
      <LoadStrip label="Starting" percent={-15} />,
    )
    expect(lowHtml).toContain("bui-progress-sweep")
    expect(lowHtml).not.toMatch(/\d%</)

    const highHtml = renderToStaticMarkup(
      <LoadStrip label="Finishing" percent={180} />,
    )
    expect(highHtml).toContain("100%")
    expect(highHtml).not.toContain("180%")
  })

  it("fades down when leaving", () => {
    const html = renderToStaticMarkup(
      <LoadStrip label="Stabilizing network" percent={100} leaving />,
    )

    expect(html).toContain("translate-y-2")
    expect(html).toContain("opacity-0")
    expect(html).not.toContain("transition-all")
  })
})

describe("Loader", () => {
  it("floats on a pane by default", () => {
    const html = renderToStaticMarkup(<Loader size="md" text="Constructing city..." />)

    expect(html).toContain('role="status"')
    expect(html).toContain('aria-live="polite"')
    expect(html).toContain("glass-float")
    expect(html).toContain("Constructing city...")
  })

  it("has no pane of its own inline", () => {
    const html = renderToStaticMarkup(
      <Loader size="sm" variant="inline" text="Syncing..." />,
    )

    expect(html).not.toContain("glass-float")
    expect(html).toContain("Syncing...")
  })
})

describe("CityLoadingSkeleton", () => {
  it("keeps role='status', omits data-tauri-drag-region on outer header, and puts it on an empty trailing spacer div", () => {
    const html = renderToStaticMarkup(
      <CityLoadingSkeleton projectName="agentcity" />,
    )

    expect(html).toContain('role="status"')
    expect(html).toContain('aria-live="polite"')

    const headerTag = html.match(/<header[^>]*>/)?.[0] ?? ""
    expect(headerTag).not.toBe("")
    expect(headerTag).not.toContain("data-tauri-drag-region")

    const headerInner = html.match(/<header[^>]*>([\s\S]*?)<\/header>/)?.[1] ?? ""
    const spacerTag =
      headerInner.match(/<div[^>]*data-tauri-drag-region(?:="true"|="")?[^>]*><\/div>/)?.[0] ?? ""
    expect(spacerTag).not.toBe("")
    expect(spacerTag).toContain("flex-1")
    expect(spacerTag).toContain("self-stretch")
  })
})
