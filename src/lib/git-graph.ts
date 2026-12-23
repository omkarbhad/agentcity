/**
 * Places commits in side-by-side lanes, newest first. A lane stays where it is
 * while its branch runs, so each row can be drawn on its own.
 */
export interface GraphLine {
  /** Lane at the top of the row; null when the line starts at the row's dot. */
  from: number | null
  /** Lane at the bottom of the row; null when the line ends at the row's dot. */
  to: number | null
  color: number
}

export interface GraphRow {
  lane: number
  color: number
  lines: GraphLine[]
}

export function layoutGraph(commits: readonly { sha: string; parents: readonly string[] }[]): GraphRow[] {
  /** The commit each lane is waiting for, and the lane's colour. */
  const lanes: ({ sha: string; color: number } | null)[] = []
  let nextColor = 0
  const freeLane = () => {
    const free = lanes.indexOf(null)
    return free === -1 ? lanes.length : free
  }

  return commits.map(({ sha, parents }) => {
    const lines: GraphLine[] = []
    lanes.forEach((waiting, i) => {
      if (waiting) lines.push({ from: i, to: waiting.sha === sha ? null : i, color: waiting.color })
    })

    const known = lanes.findIndex((waiting) => waiting?.sha === sha)
    const lane = known === -1 ? freeLane() : known
    const color = lanes[lane]?.color ?? nextColor++
    lanes.forEach((waiting, i) => {
      if (waiting?.sha === sha) lanes[i] = null
    })

    parents.forEach((parent, i) => {
      // The first parent carries on down this lane; a merged branch joins the
      // lane already waiting for it, or opens one.
      let to = i === 0 ? lane : lanes.findIndex((waiting) => waiting?.sha === parent)
      if (to === -1) to = freeLane()
      lanes[to] ??= { sha: parent, color: i === 0 ? color : nextColor++ }
      lines.push({ from: null, to, color: lanes[to]!.color })
    })
    return { lane, color, lines }
  })
}
