import { describe, expect, it } from "vitest"
import { MarkerType } from "@xyflow/react"
import type { AgentEvent, AgentEventKind, AgentSession } from "@/lib/tauri"
import {
  buildAgentHops,
  buildAgentTrailKey,
  DEFAULT_MAX_AGENT_HOPS,
  type AgentTrailHop,
} from "@/lib/visualization/agent-hops"
import {
  build2DTrailEdges,
  buildActiveAgentNodes,
  buildNodeAgentBadges,
  buildNodeBadgesKey,
  groupTrailHops,
} from "@/lib/visualization/agent-2d-trails"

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

function makeHop(overrides: Partial<AgentTrailHop> = {}): AgentTrailHop {
  return {
    fromPath: "src/a.ts",
    toPath: "src/b.ts",
    stepIndex: 1,
    agentId: "claude",
    sessionId: "s1",
    kind: "read",
    isEdit: false,
    isSubagentSpawn: false,
    alpha: 1,
    seq: 1,
    tsMs: 1000,
    ...overrides,
  }
}

const AGENT_COLORS: Record<string, string> = {
  claude: "#e0875f",
  codex: "#4fc3a1",
  opencode: "#6ea8fe",
}

const colorForAgent = (agentId: string) => AGENT_COLORS[agentId] ?? "#a78bfa"

describe("build2DTrailEdges", () => {
  it("emits trail edges independently of file selection (even when no file is selected)", () => {
    const session = makeSession("proj:claude:s1", [
      makeEvent(1, "src/a.ts", "read", 1000),
      makeEvent(2, "src/b.ts", "edit", 2000),
      makeEvent(3, "src/c.ts", "read", 3000),
    ])
    const visible = new Set(["src/a.ts", "src/b.ts", "src/c.ts"])

    const { hops } = buildAgentHops([session])
    const edges = build2DTrailEdges(hops, visible, colorForAgent)

    expect(edges).toHaveLength(2)
    expect(edges[0]).toMatchObject({
      id: "agent:proj:claude:s1:2",
      source: "src/a.ts",
      target: "src/b.ts",
      label: "#2",
      markerEnd: { type: MarkerType.ArrowClosed, color: "#e0875f" },
    })
    expect(edges[1]).toMatchObject({
      id: "agent:proj:claude:s1:3",
      source: "src/b.ts",
      target: "src/c.ts",
      label: "#3",
      markerEnd: { type: MarkerType.ArrowClosed, color: "#e0875f" },
    })
  })

  it("preserves revisits A -> B -> A -> B by merging same-direction hops (#1, #3) while keeping reverse hop (#2) distinct", () => {
    const hops: AgentTrailHop[] = [
      makeHop({ fromPath: "src/a.ts", toPath: "src/b.ts", stepIndex: 1, kind: "read", isEdit: false, alpha: 0.4 }),
      makeHop({ fromPath: "src/b.ts", toPath: "src/a.ts", stepIndex: 2, kind: "read", isEdit: false, alpha: 0.7 }),
      makeHop({ fromPath: "src/a.ts", toPath: "src/b.ts", stepIndex: 3, kind: "edit", isEdit: true, alpha: 1.0 }),
    ]
    const visible = new Set(["src/a.ts", "src/b.ts"])

    const edges = build2DTrailEdges(hops, visible, colorForAgent)

    expect(edges).toHaveLength(2)

    const forward = edges.find((e) => e.source === "src/a.ts" && e.target === "src/b.ts")
    const reverse = edges.find((e) => e.source === "src/b.ts" && e.target === "src/a.ts")

    expect(forward).toBeDefined()
    expect(forward?.id).toBe("agent:s1:src/a.ts->src/b.ts:1,3")
    expect(forward?.label).toBe("#1, #3")
    // Upgraded to edit styling because step #3 is an edit
    expect(forward?.style?.strokeWidth).toBe(2.6)
    expect(forward?.style?.strokeDasharray).toBeUndefined()

    expect(reverse).toBeDefined()
    expect(reverse?.id).toBe("agent:s1:2")
    expect(reverse?.label).toBe("#2")
    expect(reverse?.style?.strokeWidth).toBe(1.8)
    expect(reverse?.style?.strokeDasharray).toBeTruthy()
  })

  it("keeps revisits across different sessions as separate edges", () => {
    const hops: AgentTrailHop[] = [
      makeHop({ sessionId: "s-claude", agentId: "claude", fromPath: "src/a.ts", toPath: "src/b.ts", stepIndex: 1, isEdit: true }),
      makeHop({ sessionId: "s-codex", agentId: "codex", fromPath: "src/a.ts", toPath: "src/b.ts", stepIndex: 2, isEdit: false }),
    ]
    const visible = new Set(["src/a.ts", "src/b.ts"])

    const edges = build2DTrailEdges(hops, visible, colorForAgent)

    expect(edges).toHaveLength(2)
    expect(edges.map((e) => e.id)).toEqual(["agent:s-claude:1", "agent:s-codex:2"])
    expect(edges[0].style?.stroke).toBe("#e0875f")
    expect(edges[1].style?.stroke).toBe("#4fc3a1")
  })

  it("drops hops whose source or target is not in visiblePathSet and drops self-loops", () => {
    const hops: AgentTrailHop[] = [
      makeHop({ fromPath: "src/a.ts", toPath: "src/b.ts", stepIndex: 1 }),
      makeHop({ fromPath: "src/b.ts", toPath: "src/hidden.ts", stepIndex: 2 }),
      makeHop({ fromPath: "src/hidden.ts", toPath: "src/a.ts", stepIndex: 3 }),
      makeHop({ fromPath: "src/a.ts", toPath: "src/a.ts", stepIndex: 4 }),
    ]
    const visible = new Set(["src/a.ts", "src/b.ts"])

    const edges = build2DTrailEdges(hops, visible, colorForAgent)

    expect(edges).toHaveLength(1)
    expect(edges[0].id).toBe("agent:s1:1")
    expect(edges[0].source).toBe("src/a.ts")
    expect(edges[0].target).toBe("src/b.ts")
  })

  it("differentiates edit edges (solid, strokeWidth 2.6, brighter) from read-only edges (dashed, strokeWidth 1.8, lower opacity)", () => {
    const hops: AgentTrailHop[] = [
      makeHop({ fromPath: "src/a.ts", toPath: "src/b.ts", stepIndex: 1, kind: "read", isEdit: false, alpha: 0.8 }),
      makeHop({ fromPath: "src/b.ts", toPath: "src/c.ts", stepIndex: 2, kind: "edit", isEdit: true, alpha: 0.8 }),
    ]
    const visible = new Set(["src/a.ts", "src/b.ts", "src/c.ts"])

    const edges = build2DTrailEdges(hops, visible, colorForAgent)
    const readEdge = edges[0]
    const editEdge = edges[1]

    expect(readEdge.style?.strokeWidth).toBe(1.8)
    expect(readEdge.style?.strokeDasharray).toBeTruthy()
    expect(readEdge.animated).toBe(true)
    expect(readEdge.className).toContain("city2d-edge")

    expect(editEdge.style?.strokeWidth).toBe(2.6)
    expect(editEdge.style?.strokeDasharray).toBeUndefined()
    expect(Number(editEdge.style?.opacity)).toBeGreaterThan(Number(readEdge.style?.opacity))

    expect(editEdge.labelStyle).toBeDefined()
    expect(editEdge.labelBgStyle).toBeDefined()
  })

  it("respects shared buildAgentHops filters (cursor, includeReads, hiddenAgentIds, selectedSessionId, 150-hop cap)", () => {
    const claude = makeSession(
      "s1",
      [
        makeEvent(1, "src/a.ts", "read", 1000),
        makeEvent(2, "src/b.ts", "edit", 2000),
        makeEvent(3, "src/c.ts", "read", 3000),
        makeEvent(4, "src/d.ts", "edit", 4000),
      ],
      { agent: "claude" },
    )
    const codex = makeSession(
      "s2",
      [
        makeEvent(1, "src/a.ts", "read", 1500),
        makeEvent(2, "src/d.ts", "edit", 2500),
      ],
      { agent: "codex" },
    )
    const visible = new Set(["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts"])

    // Trail key matches buildAgentTrailKey contract
    const key1 = buildAgentTrailKey([claude, codex], { includeReads: false })
    const key2 = buildAgentTrailKey(
      [{ ...claude, idleSeconds: 99 }, { ...codex, idleSeconds: 88 }],
      { includeReads: false },
    )
    expect(key1).toBe(key2)

    // Filter to edits only & hide codex
    const filtered = buildAgentHops([claude, codex], {
      includeReads: false,
      hiddenAgentIds: new Set(["codex"]),
      maxHops: DEFAULT_MAX_AGENT_HOPS,
    })
    const edges = build2DTrailEdges(filtered.hops, visible, colorForAgent)
    expect(edges).toHaveLength(1)
    expect(edges[0].source).toBe("src/b.ts")
    expect(edges[0].target).toBe("src/d.ts")
    expect(edges[0].style?.stroke).toBe("#e0875f")

    // Replay cursor stops before later hops
    const scrubbed = buildAgentHops([claude], { cursor: 2 })
    const scrubbedEdges = build2DTrailEdges(scrubbed.hops, visible, colorForAgent)
    expect(scrubbedEdges).toHaveLength(1)
    expect(scrubbedEdges[0].target).toBe("src/b.ts")
  })
})

describe("groupTrailHops", () => {
  it("flags hasReverse when opposite-direction segments exist between two files", () => {
    const hops: AgentTrailHop[] = [
      makeHop({ fromPath: "src/a.ts", toPath: "src/b.ts", stepIndex: 1 }),
      makeHop({ fromPath: "src/b.ts", toPath: "src/a.ts", stepIndex: 2 }),
      makeHop({ fromPath: "src/a.ts", toPath: "src/c.ts", stepIndex: 3 }),
    ]
    const visible = new Set(["src/a.ts", "src/b.ts", "src/c.ts"])

    const segments = groupTrailHops(hops, visible, colorForAgent)

    expect(segments).toHaveLength(3)
    expect(segments.find((s) => s.fromPath === "src/a.ts" && s.toPath === "src/b.ts")?.hasReverse).toBe(true)
    expect(segments.find((s) => s.fromPath === "src/b.ts" && s.toPath === "src/a.ts")?.hasReverse).toBe(true)
    expect(segments.find((s) => s.fromPath === "src/a.ts" && s.toPath === "src/c.ts")?.hasReverse).toBe(false)
  })
})

describe("buildNodeAgentBadges", () => {
  it("tracks active, edited, and uncommitted flags per file and respects hiddenAgentIds", () => {
    const claude = makeSession(
      "s-claude",
      [
        makeEvent(1, "src/a.ts", "read", 1000),
        makeEvent(2, "src/b.ts", "edit", 2000),
      ],
      {
        agent: "claude",
        active: true,
        currentFile: "src/b.ts",
        files: [
          { path: "src/b.ts", edited: true, edits: 1, at: "2026-12-10T10:00:02Z" },
          { path: "src/a.ts", edited: false, edits: 0, at: "2026-12-10T10:00:01Z" },
        ],
      },
    )
    const codex = makeSession(
      "s-codex",
      [makeEvent(1, "src/b.ts", "read", 2500)],
      {
        agent: "codex",
        active: false,
        currentFile: "src/b.ts",
        files: [{ path: "src/b.ts", edited: false, edits: 0, at: "2026-12-10T10:00:03Z" }],
      },
    )

    const badges = buildNodeAgentBadges(
      [claude, codex],
      new Set(["src/b.ts"]),
      new Set<string>(),
      colorForAgent,
      (id) => (id === "claude" ? "Claude" : "Codex"),
    )

    expect(badges.get("src/a.ts")).toEqual([
      {
        color: "#e0875f",
        name: "Claude",
        active: false,
        edited: false,
        uncommitted: false,
      },
    ])

    // Active agent sorted first on src/b.ts
    expect(badges.get("src/b.ts")).toEqual([
      {
        color: "#e0875f",
        name: "Claude",
        active: true,
        edited: true,
        uncommitted: true,
      },
      {
        color: "#4fc3a1",
        name: "Codex",
        active: false,
        edited: false,
        uncommitted: true,
      },
    ])

    // Hiding claude removes it from all file badges
    const hiddenClaude = buildNodeAgentBadges(
      [claude, codex],
      ["src/b.ts"],
      new Set(["claude"]),
      colorForAgent,
    )
    expect(hiddenClaude.has("src/a.ts")).toBe(false)
    expect(hiddenClaude.get("src/b.ts")).toHaveLength(1)
    expect(hiddenClaude.get("src/b.ts")?.[0]).toMatchObject({
      color: "#4fc3a1",
      active: false,
      edited: false,
      uncommitted: true,
    })
  })

  it("merges multiple sessions of the same agent on the same file without duplicating badges", () => {
    const s1 = makeSession("s1", [makeEvent(1, "src/app.ts", "read", 1000)], {
      agent: "claude",
      active: false,
      currentFile: "src/app.ts",
    })
    const s2 = makeSession("s2", [makeEvent(1, "src/app.ts", "edit", 2000)], {
      agent: "claude",
      active: true,
      currentFile: "src/app.ts",
    })

    const badges = buildNodeAgentBadges([s1, s2], new Set(), new Set(), colorForAgent)
    expect(badges.get("src/app.ts")).toEqual([
      {
        color: "#e0875f",
        name: "claude",
        active: true,
        edited: true,
        uncommitted: false,
      },
    ])
  })
})

describe("buildActiveAgentNodes", () => {
  it("returns only active visible currentFile targets respecting filters", () => {
    const activeClaude = makeSession("s1", [makeEvent(1, "src/a.ts", "edit", 1000)], {
      agent: "claude",
      active: true,
      currentFile: "src/a.ts",
    })
    const idleCodex = makeSession("s2", [makeEvent(1, "src/b.ts", "edit", 1000)], {
      agent: "codex",
      active: false,
      currentFile: "src/b.ts",
    })
    const hiddenFile = makeSession("s3", [makeEvent(1, "src/hidden.ts", "edit", 1000)], {
      agent: "opencode",
      active: true,
      currentFile: "src/hidden.ts",
    })
    const visible = new Set(["src/a.ts", "src/b.ts"])

    const active = buildActiveAgentNodes(
      [activeClaude, idleCodex, hiddenFile],
      visible,
      new Set(),
      colorForAgent,
      (id) => id.toUpperCase(),
    )

    expect(active).toEqual([
      {
        path: "src/a.ts",
        agentId: "claude",
        name: "CLAUDE",
        color: "#e0875f",
      },
    ])
  })

  it("includes direct child subagents when selectedSessionId focuses their parent and deduplicates per (path, agentId)", () => {
    const parent = makeSession("s-parent", [makeEvent(1, "src/a.ts", "edit", 1000)], {
      agent: "claude",
      active: true,
      currentFile: "src/a.ts",
    })
    const child = makeSession("s-child", [makeEvent(1, "src/b.ts", "read", 2000)], {
      agent: "claude",
      parentSessionId: "s-parent",
      active: true,
      currentFile: "src/b.ts",
    })
    const duplicate = makeSession("s-parent-2", [makeEvent(1, "src/a.ts", "read", 1500)], {
      agent: "claude",
      parentSessionId: "s-parent",
      active: true,
      currentFile: "src/a.ts",
    })
    const unrelated = makeSession("s-other", [makeEvent(1, "src/c.ts", "edit", 1800)], {
      agent: "codex",
      active: true,
      currentFile: "src/c.ts",
    })
    const visible = new Set(["src/a.ts", "src/b.ts", "src/c.ts"])

    const active = buildActiveAgentNodes(
      [parent, child, duplicate, unrelated],
      visible,
      new Set(),
      colorForAgent,
      undefined,
      "s-parent",
    )

    expect(active.map((a) => `${a.agentId}@${a.path}`)).toEqual([
      "claude@src/a.ts",
      "claude@src/b.ts",
    ])
  })
})

describe("buildNodeBadgesKey", () => {
  it("stays identical when only idleSeconds changes and changes on status, file, or uncommitted updates", () => {
    const poll1 = [
      makeSession("s1", [makeEvent(1, "src/a.ts", "read", 1000)], {
        idleSeconds: 5,
        active: true,
        currentFile: "src/a.ts",
      }),
    ]
    const poll2 = [
      makeSession("s1", [makeEvent(1, "src/a.ts", "read", 1000)], {
        idleSeconds: 17,
        active: true,
        currentFile: "src/a.ts",
      }),
    ]
    const turnedIdle = [
      makeSession("s1", [makeEvent(1, "src/a.ts", "read", 1000)], {
        idleSeconds: 130,
        active: false,
        currentFile: "src/a.ts",
      }),
    ]

    const key1 = buildNodeBadgesKey(poll1, new Set(["src/a.ts"]), new Set())
    const key2 = buildNodeBadgesKey(poll2, new Set(["src/a.ts"]), new Set())
    const keyIdle = buildNodeBadgesKey(turnedIdle, new Set(["src/a.ts"]), new Set())
    const keyUncommitted = buildNodeBadgesKey(poll1, new Set(), new Set())

    expect(key1).toBe(key2)
    expect(keyIdle).not.toBe(key1)
    expect(keyUncommitted).not.toBe(key1)
  })
})
