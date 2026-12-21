import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), back: vi.fn() }),
}))

vi.mock("@/components/window-frame", () => ({
  FrameNav: () => <div data-testid="frame-nav" />,
  ThemeToggle: () => <button type="button" data-testid="theme-toggle" />,
  useReserveTrafficLights: () => false,
}))

import { LoadStrip } from "./load-strip"
import { CityLoadingSkeleton, Loader } from "@/components/ui/loader"

describe("LoadStrip", () => {
  it("uses rounded-[18px] frosted chrome and GPU-composited transition-[transform,opacity] duration-150 without transition-all", () => {
    const html = renderToStaticMarkup(
      <LoadStrip label="Loading city geometry" percent={42} detail="420 / 1,000" />,
    )

    expect(html).toContain('role="status"')
    expect(html).toContain('aria-live="polite"')
    expect(html).toContain("rounded-[18px]")
    expect(html).toContain("transition-[transform,opacity]")
    expect(html).toContain("duration-150")
    expect(html).not.toContain("transition-all")
    expect(html).toContain("42%")
    expect(html).toContain("420 / 1,000")
  })

  it("clamps out-of-range percent values to 0% and 100%", () => {
    const lowHtml = renderToStaticMarkup(
      <LoadStrip label="Starting" percent={-15} />,
    )
    expect(lowHtml).toContain("0%")
    expect(lowHtml).not.toContain("-15%")

    const highHtml = renderToStaticMarkup(
      <LoadStrip label="Finishing" percent={180} />,
    )
    expect(highHtml).toContain("100%")
    expect(highHtml).not.toContain("180%")
  })

  it("applies translate-y-2 and opacity-0 when leaving is true", () => {
    const html = renderToStaticMarkup(
      <LoadStrip label="Stabilizing network" percent={100} leaving />,
    )

    expect(html).toContain("translate-y-2")
    expect(html).toContain("scale-[0.98]")
    expect(html).toContain("opacity-0")
    expect(html).not.toContain("transition-all")
  })
})

describe("Loader", () => {
  it("renders rounded-[18px] frosted capsule card chrome by default (variant='card')", () => {
    const html = renderToStaticMarkup(<Loader size="md" text="Constructing city..." />)

    expect(html).toContain('role="status"')
    expect(html).toContain('aria-live="polite"')
    expect(html).toContain("rounded-[18px]")
    expect(html).toContain("bg-(--bg)/92")
    expect(html).toContain("backdrop-blur-md")
    expect(html).toContain("Constructing city...")
  })

  it("supports variant='inline' without card chrome", () => {
    const html = renderToStaticMarkup(
      <Loader size="sm" variant="inline" text="Syncing..." />,
    )

    expect(html).not.toContain("rounded-[18px]")
    expect(html).not.toContain("backdrop-blur-md")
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
