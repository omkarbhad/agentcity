import { describe, expect, it } from "vitest"
import type { AgentEventKind, AgentSession } from "@/lib/tauri"
import {
  AgentWalker,
  agentRoutes,
  crewAction,
  flightLift,
  nameRise,
  sidestep,
  updateCrew,
  type AgentStop,
} from "./agent-motion"

const stop = (seq: number, path: string, kind: AgentEventKind = "read"): AgentStop => ({ seq, path, kind })

const session = (id: string, files: [number, string, AgentEventKind?][], over: Partial<AgentSession> = {}): AgentSession => ({
  agent: "claude",
  id,
  active: true,
  idleSeconds: 0,
  currentFile: files.at(-1)?.[1] ?? null,
  files: [],
  events: files.map(([tsMs, filePath, kind = "read"], i) => ({
    seq: i + 1,
    tsMs,
    at: "",
    kind,
    filePath,
    toolName: "",
  })),
  ...over,
})

const LEG = 1
/** Runs a walker for `seconds` at 60 frames a second and lists the buildings it stood on. */
function run(walker: AgentWalker, seconds: number) {
  const visited: string[] = []
  for (let t = 0; t < seconds; t += 1 / 60) {
    if (walker.phase === "work" && visited.at(-1) !== walker.stop.path) visited.push(walker.stop.path)
    walker.step(1 / 60, () => LEG)
  }
  return visited
}

describe("AgentWalker", () => {
  it("arrives at the file the agent is on now, not at the start of its history", () => {
    const walker = new AgentWalker([stop(1, "a"), stop(2, "b")])
    expect(walker.phase).toBe("arrive")
    expect(run(walker, 2)).toEqual(["b"])
  })

  it("visits every file it is sent to, in order", () => {
    const walker = new AgentWalker([stop(1, "a")])
    run(walker, 2)
    walker.follow([stop(1, "a"), stop(2, "b"), stop(3, "c"), stop(4, "a")])
    expect(run(walker, 10)).toEqual(["a", "b", "c", "a"])
  })

  it("eases each flight: slow at both ends, fast in the middle", () => {
    const walker = new AgentWalker([stop(1, "a")])
    run(walker, 2)
    walker.follow([stop(2, "b")])
    const seen: number[] = []
    while (walker.stop.path !== "b" || walker.phase !== "work") {
      walker.step(1 / 60, () => LEG)
      if (walker.phase === "travel") seen.push(walker.progress)
    }
    const speed = seen.slice(1).map((p, i) => p - seen[i])
    const middle = speed[Math.floor(speed.length / 2)]
    expect(Math.min(...speed)).toBeGreaterThanOrEqual(0)
    expect(middle).toBeGreaterThan(speed[0] * 3)
    expect(middle).toBeGreaterThan(speed.at(-1)! * 3)
  })

  it("stays put, with the new action, when the next step is on the same file", () => {
    const walker = new AgentWalker([stop(1, "a")])
    run(walker, 2)
    walker.follow([stop(1, "a"), stop(2, "a", "edit")])
    walker.step(1 / 60, () => LEG)
    expect([walker.phase, walker.stop.kind]).toEqual(["work", "edit"])
  })

  it("catches up after a burst by skipping the oldest files and flying faster", () => {
    const walker = new AgentWalker([stop(1, "f1")])
    run(walker, 2)
    walker.follow(Array.from({ length: 40 }, (_, i) => stop(i + 1, `f${i + 1}`)))
    const visited = run(walker, 5)
    expect(visited.at(-1)).toBe("f40")
    expect(visited.length).toBeGreaterThan(3)
  })

  it("goes straight to the chosen step when a replay moves back", () => {
    const walker = new AgentWalker([stop(1, "a"), stop(2, "b"), stop(3, "c")])
    run(walker, 2)
    walker.follow([stop(1, "a")])
    expect(run(walker, 3)).toEqual(["c", "a"])
  })

  it("finishes the flight it is on before it follows a new one", () => {
    const walker = new AgentWalker([stop(1, "a")])
    run(walker, 2)
    walker.follow([stop(2, "b")])
    while (walker.phase !== "travel" || walker.progress < 0.3) walker.step(1 / 60, () => LEG)
    walker.follow([stop(2, "b"), stop(3, "c")])
    expect([walker.from, walker.stop.path]).toEqual(["a", "b"])
    expect(run(walker, 5)).toEqual(["b", "c"])
  })

  it("finishes its work, celebrates and leaves", () => {
    const walker = new AgentWalker([stop(1, "a")])
    run(walker, 2)
    walker.follow([stop(2, "b")])
    walker.leave()
    expect(run(walker, 3)).toContain("b")
    run(walker, 5)
    expect(walker.phase).toBe("gone")
  })

  it("comes back when its session wakes up while it is leaving", () => {
    const walker = new AgentWalker([stop(1, "a")])
    run(walker, 2)
    walker.leave()
    walker.step(0.2, () => LEG)
    expect(walker.phase).toBe("leave")
    walker.follow([stop(1, "a")])
    run(walker, 2)
    expect(walker.phase).toBe("work")
  })

  it("moves without animation when motion is reduced", () => {
    const walker = new AgentWalker([stop(1, "a")], true)
    walker.step(1 / 60, () => LEG)
    walker.follow([stop(2, "b")])
    walker.step(1 / 60, () => LEG)
    expect([walker.phase, walker.stop.path]).toEqual(["work", "b"])
    walker.leave()
    walker.step(1 / 60, () => LEG)
    expect(walker.phase).toBe("gone")
  })

  it("says whether it needs a new picture", () => {
    const walker = new AgentWalker([stop(1, "a")])
    expect(walker.moving).toBe(true)
    run(walker, 3)
    expect(walker.moving).toBe(false)
  })
})

describe("agentRoutes", () => {
  const known = () => true

  it("follows live sessions through their files and leaves out finished ones", () => {
    const routes = agentRoutes(
      [session("s1", [[10, "a"], [20, "b", "edit"]]), session("s2", [[5, "c"]], { active: false })],
      { isKnown: known },
    )
    expect(routes.map((r) => r.key)).toEqual(["claude:s1"])
    expect(routes[0].stops).toEqual([stop(1, "a"), stop(2, "b", "edit")])
  })

  it("replays finished sessions too, up to the chosen step across all of them", () => {
    const sessions = [
      session("s1", [[10, "a"], [30, "b"]], { active: false }),
      session("s2", [[20, "c"], [40, "d"]], { active: false }),
    ]
    const at = (cursor: number) => agentRoutes(sessions, { cursor, isKnown: known }).map((r) => r.stops.map((s) => s.path))
    expect(at(1)).toEqual([["a"]])
    expect(at(3)).toEqual([["a", "b"], ["c"]])
  })

  it("skips files that are not in the city and agents that are hidden", () => {
    const sessions = [session("s1", [[1, "a"], [2, "gone"]]), session("s2", [[1, "b"]], { agent: "codex" })]
    const routes = agentRoutes(sessions, { hiddenAgentIds: new Set(["codex"]), isKnown: (p) => p !== "gone" })
    expect(routes.map((r) => r.stops.map((s) => s.path))).toEqual([["a"]])
  })

  it("puts a working agent that has opened no file of the city at home", () => {
    const sessions = [session("s1", []), session("s2", [[1, "gone"]]), session("s3", [], { active: false })]
    const options = { isKnown: (p: string) => p !== "gone", home: "README.md" }
    expect(agentRoutes(sessions, options).map((r) => [r.session.id, r.stops[0].path])).toEqual([["s1", "README.md"], ["s2", "README.md"]])
    expect(agentRoutes(sessions, { ...options, cursor: 0 })).toEqual([])
  })
})

describe("updateCrew", () => {
  const route = (key: string, ...stops: AgentStop[]) => ({ key, session: session(key, []), stops })

  it("keeps a walker for as long as its session lasts, then lets it leave", () => {
    const first = updateCrew([], [route("s1", stop(1, "a")), route("s2", stop(1, "b"))])
    expect(first.map((m) => m.slot)).toEqual([0, 1])
    const second = updateCrew(first, [route("s2", stop(1, "b"))])
    expect(second.map((m) => m.key)).toEqual(["s1", "s2"])
    expect(second[1].walker).toBe(first[1].walker)
    run(second[0].walker, 6)
    expect(second[0].walker.phase).toBe("gone")
    const third = updateCrew(second, [route("s2", stop(1, "b")), route("s3", stop(1, "c"))])
    expect(third.map((m) => [m.key, m.slot])).toEqual([["s2", 1], ["s3", 0]])
  })
})

describe("crewAction", () => {
  const member = (over: Partial<AgentSession>, ...stops: AgentStop[]) => {
    const [only] = updateCrew([], [{ key: "s1", session: session("s1", [[1, "a", "edit"]], over), stops }])
    run(only.walker, 2)
    return only
  }

  it("shows what the agent is doing now, even when that touches no file", () => {
    const events = session("s1", [[1, "a", "edit"], [2, "a", "command"]]).events
    expect(crewAction(member({ events }, stop(1, "a", "edit")), true)).toBe("command")
  })

  it("shows the step's own action in a replay", () => {
    const events = session("s1", [[1, "a", "edit"], [2, "a", "command"]]).events
    expect(crewAction(member({ events }, stop(1, "a", "edit")), false)).toBe("edit")
  })

  it("follows what the log says about the turn", () => {
    const turn = { state: "thinking", sinceMs: 5, tool: null } as const
    expect(crewAction(member({ turn }, stop(1, "a", "edit")), true)).toBe("think")
    expect(crewAction(member({ turn: { ...turn, state: "asking" } }, stop(1, "a", "edit")), true)).toBe("ask")
  })

  it("moves between files and cheers before it leaves", () => {
    const m = member({}, stop(1, "a"))
    m.walker.follow([stop(2, "b")])
    m.walker.step(1 / 60, () => LEG)
    expect(crewAction(m, true)).toBe("move")
    run(m.walker, 3)
    m.walker.leave()
    m.walker.step(1 / 60, () => LEG)
    expect(crewAction(m, true)).toBe("celebrate")
  })
})

describe("sidestep", () => {
  const gap = { x: 50, y: 40 }

  it("stays when nobody is close", () => {
    expect(sidestep({ x: 0, y: 0 }, [{ x: 60, y: 0 }, { x: 0, y: 45 }], gap)).toBe(0)
  })

  it("steps away from whoever stands there, past the next one too", () => {
    expect(sidestep({ x: 10, y: 0 }, [{ x: 0, y: 0 }], gap)).toBe(40)
    expect(sidestep({ x: -10, y: 0 }, [{ x: 0, y: 0 }], gap)).toBe(-40)
    expect(sidestep({ x: 0, y: 0 }, [{ x: 0, y: 0 }, { x: 60, y: 0 }], gap)).toBe(110)
  })
})

describe("nameRise", () => {
  const name = (x: number, y: number, width = 100) => ({ x, y, width })

  it("stays when the names beside, above and below leave room", () => {
    expect(nameRise(name(0, 0), [name(100, 0), name(0, 20), name(0, -20)], 20)).toBe(0)
  })

  it("rises above the name it would cover, and above the next one too", () => {
    expect(nameRise(name(0, 0), [name(60, 5)], 20)).toBe(25)
    expect(nameRise(name(0, 0), [name(60, 5), name(-40, 30)], 20)).toBe(50)
  })
})

describe("flightLift", () => {
  const at = (x: number, height: number, width = 2) => ({ x, z: 0, width, height })
  const heightAt = (p: number, from: number, to: number, lift: number) =>
    from + (to - from) * p + Math.sin(p * Math.PI) * lift

  it("rises a little over open ground, more for a longer flight", () => {
    const near = flightLift(at(0, 2), at(6, 2), [])
    const far = flightLift(at(0, 2), at(60, 2), [])
    expect(near).toBeGreaterThan(1)
    expect(far).toBeGreaterThan(near)
  })

  it("clears every tower on the way", () => {
    const from = at(0, 2)
    const to = at(40, 4)
    for (const x of [8, 20, 33]) {
      const tower = at(x, 25)
      const lift = flightLift(from, to, [from, to, tower])
      expect(heightAt(x / 40, from.height, to.height, lift)).toBeGreaterThan(tower.height)
    }
  })

  it("ignores towers beside the path", () => {
    const aside = { x: 20, z: 12, width: 2, height: 25 }
    expect(flightLift(at(0, 2), at(40, 2), [aside])).toBe(flightLift(at(0, 2), at(40, 2), []))
  })
})
