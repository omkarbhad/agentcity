import * as THREE from "three"
import { describe, expect, it, vi } from "vitest"
import { findSharedLookupTexture, releaseRenderer } from "./release-renderer"

describe("releaseRenderer", () => {
  it("finds the shared texture, drops its listeners and shrinks the canvas", () => {
    const lut = new THREE.Texture()
    const onDispose = vi.fn(() => lut.removeEventListener("dispose", onDispose))
    lut.addEventListener("dispose", onDispose)

    const lit = new THREE.MeshStandardMaterial()
    const scene = new THREE.Scene()
    scene.add(new THREE.Mesh(new THREE.BufferGeometry(), [new THREE.MeshBasicMaterial(), lit]))
    const gl = { properties: { get: (m: unknown) => (m === lit ? { uniforms: { dfgLUT: { value: lut } } } : {}) } }

    const found = findSharedLookupTexture(gl as never, scene)
    expect(found).toBe(lut)

    const canvas = { width: 2160, height: 1350 }
    releaseRenderer(canvas, found)
    expect(onDispose).toHaveBeenCalledOnce()
    expect(lut.hasEventListener("dispose", onDispose)).toBe(false)
    expect([canvas.width, canvas.height]).toEqual([1, 1])
  })

  it("copes with a scene that never drew a lit material", () => {
    const gl = { properties: { get: () => ({}) } }
    expect(findSharedLookupTexture(gl as never, new THREE.Scene())).toBeNull()
  })
})
