export interface MstEdge {
  /** Index of the endpoint already in the tree. */
  a: number
  /** Index of the endpoint the edge adds to the tree. */
  b: number
  length: number
}

/**
 * Minimum spanning tree over 2D points (Prim, O(V^2)), grown from point 0.
 * Edges come back in the order they join the tree.
 */
export function buildCentroidMst(points: readonly { x: number; z: number }[]): MstEdge[] {
  const n = points.length
  const edges: MstEdge[] = []
  if (n < 2) return edges

  const inTree = new Uint8Array(n)
  const best = new Float64Array(n).fill(Infinity)
  const parent = new Int32Array(n).fill(-1)
  let last = 0
  inTree[0] = 1

  for (let added = 1; added < n; added++) {
    const from = points[last]
    let next = -1
    let nextDist = Infinity
    for (let i = 0; i < n; i++) {
      if (inTree[i]) continue
      const d = Math.hypot(points[i].x - from.x, points[i].z - from.z)
      if (d < best[i]) {
        best[i] = d
        parent[i] = last
      }
      if (best[i] < nextDist) {
        nextDist = best[i]
        next = i
      }
    }
    if (next === -1) break
    inTree[next] = 1
    edges.push({ a: parent[next], b: next, length: nextDist })
    last = next
  }
  return edges
}
