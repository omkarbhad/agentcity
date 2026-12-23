/** Up to this many buildings are drawn as one group. Larger cities are cut into neighbourhoods this size. */
export const MAX_TILE_FILES = 3000

/**
 * Cuts the city into compact neighbourhoods of equal size, so the ones out of
 * view can be skipped and the far ones drawn with simple shapes. Returns the
 * neighbourhood of every file, and how many there are.
 */
export function tileFiles(files: readonly { position: { x: number; z: number } }[]): { tileOf: Uint16Array; tiles: number } {
  const tileOf = new Uint16Array(files.length)
  let tiles = 0
  const cut = (indices: number[]) => {
    if (indices.length <= MAX_TILE_FILES) {
      for (const i of indices) tileOf[i] = tiles
      tiles++
      return
    }
    let [x0, x1, z0, z1] = [Infinity, -Infinity, Infinity, -Infinity]
    for (const i of indices) {
      const { x, z } = files[i].position
      x0 = Math.min(x0, x)
      x1 = Math.max(x1, x)
      z0 = Math.min(z0, z)
      z1 = Math.max(z1, z)
    }
    const axis = x1 - x0 > z1 - z0 ? "x" : "z"
    indices.sort((a, b) => files[a].position[axis] - files[b].position[axis])
    const half = indices.length >> 1
    cut(indices.slice(0, half))
    cut(indices.slice(half))
  }
  cut(files.map((_, i) => i))
  return { tileOf, tiles }
}
