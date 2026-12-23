import { describe, expect, it } from "vitest"
import { layoutGraph } from "./git-graph"

/** "child: parent parent" per line, newest first. */
const history = (text: string) =>
  text
    .trim()
    .split("\n")
    .map((line) => {
      const [sha, parents] = line.trim().split(":")
      return { sha, parents: parents.trim() ? parents.trim().split(" ") : [] }
    })

const lanes = (text: string) => layoutGraph(history(text)).map((row) => row.lane)

describe("layoutGraph", () => {
  it("keeps a straight history in one lane that starts and ends at a dot", () => {
    const rows = layoutGraph(history("c: b\nb: a\na:"))
    expect(rows.map((row) => row.lane)).toEqual([0, 0, 0])
    expect(rows[0].lines).toEqual([{ from: null, to: 0, color: 0 }])
    expect(rows[1].lines).toEqual([
      { from: 0, to: null, color: 0 },
      { from: null, to: 0, color: 0 },
    ])
    expect(rows[2].lines).toEqual([{ from: 0, to: null, color: 0 }])
  })

  it("opens a second lane for a merged branch and closes it where the branch began", () => {
    const rows = layoutGraph(history("merge: main side\nside: base\nmain: base\nbase:"))
    expect(rows.map((row) => row.lane)).toEqual([0, 1, 0, 0])
    // The merge sends one line down each lane.
    expect(rows[0].lines.map((line) => line.to)).toEqual([0, 1])
    // While the side commit is drawn, the main lane passes by.
    expect(rows[1].lines).toContainEqual({ from: 0, to: 0, color: 0 })
    // Both lanes end at the commit they share.
    expect(rows[3].lines.map((line) => [line.from, line.to])).toEqual([[0, null], [1, null]])
  })

  it("gives each branch its own colour and reuses a lane once it is free", () => {
    const rows = layoutGraph(history("m2: m1 b2\nb2: m1\nm1: a b1\nb1: a\na:"))
    expect(rows.map((row) => row.lane)).toEqual([0, 1, 0, 1, 0])
    expect(rows[1].color).not.toBe(rows[3].color)
  })

  it("starts a new lane for a branch tip that is not merged", () => {
    expect(lanes("tip: base\nmain: base\nbase:")).toEqual([0, 1, 0])
  })

  it("lets a line run off the bottom when its parent is not loaded yet", () => {
    const rows = layoutGraph(history("b: a"))
    expect(rows[0].lines).toEqual([{ from: null, to: 0, color: 0 }])
  })

  it("draws the same rows again when more commits are added below", () => {
    const text = "m: a b\nb: c\na: c\nc: d\nd:"
    const all = layoutGraph(history(text))
    expect(layoutGraph(history(text).slice(0, 3))).toEqual(all.slice(0, 3))
  })
})
