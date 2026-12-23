import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { mascotFor } from "@/lib/visualization/mascots"
import { MascotSprite, MovingMascot } from "./mascot-sprite"

describe("MascotSprite", () => {
  it("draws every face in the same box, hidden from screen readers", () => {
    for (const agentId of ["claude", "roo-code"]) {
      const html = renderToStaticMarkup(<MascotSprite agentId={agentId} color="#da7758" size={14} />)
      expect(html).toContain('width="16" height="14"')
      expect(html).toContain('aria-hidden="true"')
    }
  })

  it("gives two icons on one page colours of their own", () => {
    const html = renderToStaticMarkup(
      <>
        <MascotSprite agentId="claude" color="#da7758" size={14} />
        <MascotSprite agentId="codex" color="#5b7cfa" size={14} />
      </>,
    )
    const ids = [...html.matchAll(/ id="([^"]+)"/g)].map(([, id]) => id)
    expect(ids.length).toBeGreaterThan(1)
    expect(new Set(ids).size).toBe(ids.length)
  })
})

describe("MovingMascot", () => {
  it("has a handle for everything that moves", () => {
    const html = renderToStaticMarkup(<MovingMascot ref={null} mascot={mascotFor("claude", { color: "#da7758" })} />)
    for (const part of ["figure", "front", "eyes", "open", "happy", "smile", "sparks"]) expect(html).toContain(`data-move="${part}"`)
  })

  it("has a line around it only on the map, where it must stand out from the buildings", () => {
    const draw = (onMap: boolean) =>
      renderToStaticMarkup(<MovingMascot ref={null} onMap={onMap} mascot={mascotFor("claude", { color: "#da7758" })} />)
    expect(draw(true)).toContain("cc-mascot-edge")
    expect(draw(false)).not.toContain("cc-mascot-edge")
  })
})
