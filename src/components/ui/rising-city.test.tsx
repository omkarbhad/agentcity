import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { RisingCity } from "./rising-city"

const standing = (html: string) => html.match(/data-up/g)?.length ?? 0

describe("RisingCity", () => {
  it("has as many blocks standing as the work is far, and builds on the next one", () => {
    const start = renderToStaticMarkup(<RisingCity progress={0} />)
    const half = renderToStaticMarkup(<RisingCity progress={50} />)
    const end = renderToStaticMarkup(<RisingCity progress={100} />)
    expect(standing(start)).toBe(0)
    expect(standing(half)).toBeGreaterThan(8)
    expect(standing(end)).toBe(25)
    expect(start).not.toContain("data-next")
    expect(half).toContain("data-next")
    expect(end).not.toContain("data-next")
  })

  it("rises in a wave while nobody knows how far the work is", () => {
    const html = renderToStaticMarkup(<RisingCity />)
    expect(html).toContain("data-wave")
    expect(standing(html)).toBe(0)
    expect(html).toContain('aria-hidden="true"')
  })
})
