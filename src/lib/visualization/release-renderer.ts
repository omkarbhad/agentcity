import type { Texture, WebGLRenderer, Object3D, Mesh, Material } from "three"

/**
 * three.js keeps one lighting lookup texture for the whole app, and every renderer listens for its
 * `dispose` event without ever letting go. That keeps each closed renderer, and its canvas, in memory.
 */
export function findSharedLookupTexture(gl: Pick<WebGLRenderer, "properties">, scene: Object3D): Texture | null {
  let found: Texture | null = null
  scene.traverse((object) => {
    if (found) return
    const material = (object as Mesh).material as Material | Material[] | undefined
    for (const one of Array.isArray(material) ? material : material ? [material] : []) {
      const uniforms = (gl.properties.get(one) as { uniforms?: Record<string, { value: unknown }> }).uniforms
      found ??= (uniforms?.dfgLUT?.value as Texture | undefined) ?? null
    }
  })
  return found
}

/**
 * Give a closed view's memory back. WebKit holds a canvas's drawing surface (over 100 MB on a Retina
 * screen) until the element is collected, so shrink it first. Disposing the shared texture drops its
 * listeners; a renderer that is still open uploads it again on its next frame.
 */
export function releaseRenderer(canvas: Pick<HTMLCanvasElement, "width" | "height">, sharedTexture: Texture | null) {
  sharedTexture?.dispose()
  canvas.width = 1
  canvas.height = 1
}
