import { describe, expect, it } from "vitest"
import type { AgentEvent, AgentEventKind, AgentSession } from "@/lib/tauri"
import {
  buildAgentHops,
  buildAgentTrailKey,
  DEFAULT_MAX_AGENT_HOPS,
  filesInWork,
} from "@/lib/visualization/agent-hops"

function makeEvent(
  seq: number,
  filePath: string | null,
  kind: AgentEventKind = "read",
  tsMs = seq * 1000,
): AgentEvent {
  return {
    seq,
    tsMs,
    at: new Date(tsMs).toISOString(),
    kind,
    filePath,
    toolName: kind === "edit" ? "Edit" : kind === "create" ? "Write" : "Read",
  }
}

function makeSession(
  id: string,
  events: AgentEvent[],
  overrides: Partial<AgentSession> = {},
): AgentSession {
  return {
    agent: "claude",
    id,
    parentSessionId: null,
    active: true,
    idleSeconds: 5,
    currentFile: events.at(-1)?.filePath ?? null,
    files: [],
    events,
    ...overrides,
  }
}

describe("buildAgentHops", () => {
  it("collapses consecutive self-loops on the same file without emitting zero-length arcs", () => {
    const session = makeSession("s1", [
      makeEvent(1, "src/a.ts", "read", 1000),
      makeEvent(2, "src/a.ts", "edit", 2000),
      makeEvent(3, "src/a.ts", "edit", 3000),
      makeEvent(4, "src/b.ts", "read", 4000),
      makeEvent(5, "src/b.ts", "edit", 5000),
      makeEvent(6, "src/a.ts", "edit", 6000),
    ])

    const result = buildAgentHops([session], { selectedSessionId: "s1" })

    expect(result.hops).toHaveLength(2)
    expect(result.hops[0]).toMatchObject({
      fromPath: "src/a.ts",
      toPath: "src/b.ts",
      kind: "read",
      isEdit: false,
      isSubagentSpawn: false,
      sessionId: "s1",
      agentId: "claude",
    })
    expect(result.hops[1]).toMatchObject({
      fromPath: "src/b.ts",
      toPath: "src/a.ts",
      kind: "edit",
      isEdit: true,
      isSubagentSpawn: false,
    })
    // No zero-length hops
    for (const hop of result.hops) {
      expect(hop.fromPath).not.toBe(hop.toPath)
    }

    // Deduplicated waypoints track touch counts including self-loops
    const wpA = result.waypoints.find((w) => w.path === "src/a.ts")
    const wpB = result.waypoints.find((w) => w.path === "src/b.ts")
    expect(wpA).toBeDefined()
    expect(wpA?.touchCount).toBe(4)
    expect(wpA?.stepIndex).toBe(6)
    expect(wpB?.touchCount).toBe(2)
    expect(wpB?.stepIndex).toBe(5)
  })

  it("caps output at maxHops (default 150) retaining the most recent hops with alpha decay", () => {
    const events: AgentEvent[] = []
    for (let i = 1; i <= 200; i++) {
      // Alternate across distinct files so every step produces a hop (199 hops total)
      events.push(makeEvent(i, `src/file-${i}.ts`, i % 2 === 0 ? "edit" : "read", i * 1000))
    }
    const session = makeSession("s-long", events)

    expect(DEFAULT_MAX_AGENT_HOPS).toBe(150)
    const result = buildAgentHops([session], { selectedSessionId: "s-long" })

    expect(result.hops).toHaveLength(150)
    expect(result.hops[0].fromPath).toBe("src/file-50.ts")
    expect(result.hops[0].toPath).toBe("src/file-51.ts")
    expect(result.hops.at(-1)?.fromPath).toBe("src/file-199.ts")
    expect(result.hops.at(-1)?.toPath).toBe("src/file-200.ts")

    // Age decay: oldest retained hop at 0.25, newest at 1.0, monotonically increasing
    expect(result.hops[0].alpha).toBeCloseTo(0.25, 5)
    expect(result.hops.at(-1)?.alpha).toBeCloseTo(1.0, 5)
    for (let i = 1; i < result.hops.length; i++) {
      expect(result.hops[i].alpha).toBeGreaterThanOrEqual(result.hops[i - 1].alpha)
    }
  })

  it("slices steps cleanly when a replay cursor is set", () => {
    const session = makeSession("s1", [
      makeEvent(1, "src/a.ts", "read", 1000),
      makeEvent(2, "src/b.ts", "edit", 2000),
      makeEvent(3, "src/c.ts", "create", 3000),
      makeEvent(4, "src/d.ts", "delete", 4000),
    ])

    const atZero = buildAgentHops([session], { cursor: 0 })
    expect(atZero.hops).toHaveLength(0)
    expect(atZero.waypoints).toHaveLength(0)
    expect(atZero.totalSteps).toBe(4)

    const atOne = buildAgentHops([session], { cursor: 1 })
    expect(atOne.hops).toHaveLength(0)
    expect(atOne.waypoints.map((w) => w.path)).toEqual(["src/a.ts"])
    expect(atOne.totalSteps).toBe(4)

    const atTwo = buildAgentHops([session], { cursor: 2 })
    expect(atTwo.hops).toHaveLength(1)
    expect(atTwo.hops[0]).toMatchObject({ fromPath: "src/a.ts", toPath: "src/b.ts", stepIndex: 2 })
    expect(atTwo.waypoints.map((w) => w.path)).toEqual(["src/a.ts", "src/b.ts"])

    const atThree = buildAgentHops([session], { cursor: 3 })
    expect(atThree.hops).toHaveLength(2)
    expect(atThree.hops[1]).toMatchObject({ fromPath: "src/b.ts", toPath: "src/c.ts", stepIndex: 3 })
  })

  it("distinguishes read vs edit styling and respects includeReads=false", () => {
    const session = makeSession("s1", [
      makeEvent(1, "src/a.ts", "read", 1000),
      makeEvent(2, "src/b.ts", "edit", 2000),
      makeEvent(3, "src/c.ts", "search", 3000),
      makeEvent(4, "src/d.ts", "create", 4000),
      makeEvent(5, "src/e.ts", "delete", 5000),
    ])

    const withReads = buildAgentHops([session], { includeReads: true, selectedSessionId: "s1" })
    expect(withReads.hops.map((h) => h.isEdit)).toEqual([true, false, true, true])
    expect(withReads.hops.map((h) => h.kind)).toEqual(["edit", "search", "create", "delete"])

    const editsOnly = buildAgentHops([session], { includeReads: false, selectedSessionId: "s1" })
    expect(editsOnly.hops).toHaveLength(2)
    expect(editsOnly.hops[0]).toMatchObject({ fromPath: "src/b.ts", toPath: "src/d.ts", isEdit: true, kind: "create" })
    expect(editsOnly.hops[1]).toMatchObject({ fromPath: "src/d.ts", toPath: "src/e.ts", isEdit: true, kind: "delete" })
  })

  it("emits a subagent spawn origin arc from parent session's file at spawn time", () => {
    const parent = makeSession("proj:claude:parent", [
      makeEvent(1, "src/index.ts", "read", 1000),
      makeEvent(2, "src/router.ts", "edit", 2000),
      makeEvent(3, "src/after.ts", "edit", 5000),
    ])
    const child = makeSession(
      "proj:claude:child",
      [
        makeEvent(1, "src/worker.ts", "read", 3000),
        makeEvent(2, "src/helper.ts", "edit", 4000),
      ],
      { parentSessionId: "proj:claude:parent" },
    )

    const result = buildAgentHops([parent, child], { selectedSessionId: "proj:claude:parent" })

    const spawnHop = result.hops.find((h) => h.isSubagentSpawn)
    expect(spawnHop).toBeDefined()
    expect(spawnHop).toMatchObject({
      fromPath: "src/router.ts",
      toPath: "src/worker.ts",
      sessionId: "proj:claude:child",
      isSubagentSpawn: true,
    })

    // Child's subsequent intra-session hop also exists
    const childHop = result.hops.find(
      (h) => h.sessionId === "proj:claude:child" && !h.isSubagentSpawn,
    )
    expect(childHop).toMatchObject({
      fromPath: "src/worker.ts",
      toPath: "src/helper.ts",
      isEdit: true,
    })
  })

  it("filters by hiddenAgentIds and selectedSessionId", () => {
    const claude = makeSession("s-claude", [
      makeEvent(1, "src/a.ts", "read", 1000),
      makeEvent(2, "src/b.ts", "edit", 2000),
    ], { agent: "claude" })
    const codex = makeSession("s-codex", [
      makeEvent(1, "src/x.ts", "read", 1500),
      makeEvent(2, "src/y.ts", "edit", 2500),
    ], { agent: "codex" })

    const hiddenCodex = buildAgentHops([claude, codex], {
      hiddenAgentIds: new Set(["codex"]),
    })
    expect(hiddenCodex.hops).toHaveLength(1)
    expect(hiddenCodex.hops[0].agentId).toBe("claude")

    const onlyCodex = buildAgentHops([claude, codex], {
      selectedSessionId: "s-codex",
    })
    expect(onlyCodex.hops).toHaveLength(1)
    expect(onlyCodex.hops[0].sessionId).toBe("s-codex")
  })

  it("includes direct child subagent sessions when focusing a parent session", () => {
    const parent = makeSession("s-parent", [
      makeEvent(1, "src/a.ts", "read", 1000),
      makeEvent(2, "src/b.ts", "edit", 2000),
    ])
    const child = makeSession(
      "s-child",
      [makeEvent(1, "src/c.ts", "edit", 2500)],
      { parentSessionId: "s-parent" },
    )
    const other = makeSession("s-other", [
      makeEvent(1, "src/z.ts", "read", 1200),
      makeEvent(2, "src/y.ts", "edit", 2200),
    ])

    const focused = buildAgentHops([parent, child, other], {
      selectedSessionId: "s-parent",
    })
    expect(focused.hops.some((h) => h.sessionId === "s-parent")).toBe(true)
    expect(focused.hops.some((h) => h.sessionId === "s-child" && h.isSubagentSpawn)).toBe(true)
    expect(focused.hops.some((h) => h.sessionId === "s-other")).toBe(false)
  })

  it("ignores non-file events (filePath === null) when linking hops", () => {
    const session = makeSession("s1", [
      makeEvent(1, "src/a.ts", "read", 1000),
      makeEvent(2, null, "command", 2000),
      makeEvent(3, "src/b.ts", "edit", 3000),
    ])

    const result = buildAgentHops([session])
    expect(result.hops).toHaveLength(1)
    expect(result.hops[0]).toMatchObject({ fromPath: "src/a.ts", toPath: "src/b.ts" })
  })
})

describe("live agents", () => {
  const steps = [makeEvent(1, "src/a.ts", "edit"), makeEvent(2, "src/b.ts", "edit"), makeEvent(3, "src/c.ts", "read"), makeEvent(4, "src/c.ts", "edit")]
  const working = makeSession("s-working", steps)
  const finished = makeSession("s-finished", [makeEvent(1, "src/x.ts", "edit"), makeEvent(2, "src/y.ts", "edit")], { active: false })

  it("draws only the way to the file each working agent is on", () => {
    const { hops, waypoints } = buildAgentHops([working, finished])
    expect(hops.map((h) => [h.fromPath, h.toPath, h.alpha])).toEqual([["src/b.ts", "src/c.ts", 1]])
    expect(waypoints.map((w) => w.path)).toEqual(["src/c.ts"])
  })

  it("lights only the file each working agent is on", () => {
    expect([...filesInWork([working, finished])]).toEqual(["src/c.ts"])
    expect([...filesInWork([finished])]).toEqual([])
    expect([...filesInWork([working], { hiddenAgentIds: new Set(["claude"]) })]).toEqual([])
    // Its log can name the file before the step is there
    expect([...filesInWork([makeSession("s", steps, { currentFile: "src/d.ts" })])]).toEqual(["src/d.ts"])
  })

  it("lights the file of the step a replay stands on", () => {
    expect([...filesInWork([working], { cursor: 2 })]).toEqual(["src/b.ts"])
    expect([...filesInWork([working], { cursor: 0 })]).toEqual([])
  })

  it("draws again when an agent stops working", () => {
    expect(buildAgentTrailKey([{ ...working, active: false }])).not.toBe(buildAgentTrailKey([working]))
  })
})

describe("buildAgentTrailKey", () => {
  it("produces the exact same key when only idleSeconds changes across polls", () => {
    const poll1 = [
      makeSession("proj:claude:s1", [makeEvent(1, "src/a.ts", "read"), makeEvent(2, "src/b.ts", "edit")], {
        idleSeconds: 4,
      }),
      makeSession("proj:codex:s2", [makeEvent(1, "src/c.ts", "edit")], {
        agent: "codex",
        idleSeconds: 18,
      }),
    ]
    const poll2 = [
      makeSession("proj:claude:s1", [makeEvent(1, "src/a.ts", "read"), makeEvent(2, "src/b.ts", "edit")], {
        idleSeconds: 7,
      }),
      makeSession("proj:codex:s2", [makeEvent(1, "src/c.ts", "edit")], {
        agent: "codex",
        idleSeconds: 21,
      }),
    ]

    const key1 = buildAgentTrailKey(poll1, { includeReads: true, cursor: null })
    const key2 = buildAgentTrailKey(poll2, { includeReads: true, cursor: null })
    expect(key1).toBe(key2)
  })

  it("changes key when a new event seq arrives or filter options change", () => {
    const base = [makeSession("proj:claude:s1", [makeEvent(1, "src/a.ts", "read"), makeEvent(2, "src/b.ts", "edit")])]
    const updated = [
      makeSession("proj:claude:s1", [
        makeEvent(1, "src/a.ts", "read"),
        makeEvent(2, "src/b.ts", "edit"),
        makeEvent(3, "src/c.ts", "edit"),
      ]),
    ]

    const baseKey = buildAgentTrailKey(base, { includeReads: true, cursor: null })
    expect(buildAgentTrailKey(updated, { includeReads: true, cursor: null })).not.toBe(baseKey)
    expect(buildAgentTrailKey(base, { includeReads: false, cursor: null })).not.toBe(baseKey)
    expect(buildAgentTrailKey(base, { includeReads: true, cursor: 1 })).not.toBe(baseKey)
    expect(buildAgentTrailKey(base, { includeReads: true, selectedSessionId: "proj:claude:s1" })).not.toBe(baseKey)
    expect(
      buildAgentTrailKey(base, { includeReads: true, hiddenAgentIds: new Set(["claude"]) }),
    ).not.toBe(baseKey)
  })
})
