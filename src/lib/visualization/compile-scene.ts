import type * as THREE from "three"

type Compiled = { currentProgram?: { isReady(): boolean } }

/**
 * Lets the graphics driver prepare every material in the scene, and calls `done` when it has.
 * three's own `compileAsync` stops with an error, and never answers, when a material is replaced
 * meanwhile, as happens when the city opens in the light theme.
 */
export function compileScene(gl: THREE.WebGLRenderer, scene: THREE.Object3D, camera: THREE.Camera, done: () => void): () => void {
  const waiting = gl.compile(scene, camera)
  let timer = setTimeout(function check() {
    for (const material of waiting) {
      const { currentProgram } = gl.properties.get(material) as Compiled
      if (!currentProgram || currentProgram.isReady()) waiting.delete(material)
    }
    if (waiting.size === 0) done()
    else timer = setTimeout(check, 10)
  }, 10)
  return () => clearTimeout(timer)
}
