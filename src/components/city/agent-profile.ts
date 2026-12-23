import type { AgentProfile, DiscoveredAgent } from "@/lib/tauri"

/** Where an agent added by hand leaves its trail. */
export type SourceKind = Exclude<AgentProfile["sourceKind"], "builtin">

export const SOURCES: readonly { key: SourceKind; label: string; hint: string }[] = [
  { key: "jsonl", label: "JSON lines", hint: "A file with one JSON object per line, or a pattern that matches several." },
  { key: "regex", label: "Text log", hint: "A log file, read line by line with a pattern." },
  { key: "sqlite", label: "SQLite", hint: "A database, opened read-only. A query may take 2 seconds and return 1,000 rows." },
  { key: "hook", label: "Hook", hint: "The agent runs this command after each tool it uses." },
  { key: "otlp", label: "OTLP", hint: "The agent sends OpenTelemetry traces. Set these variables where it runs." },
  { key: "dropfolder", label: "Folder", hint: "The agent writes one file per session here." },
]

/** Reads files on this computer, as opposed to waiting for events. */
export const readsFiles = (kind: SourceKind) => kind === "jsonl" || kind === "regex" || kind === "sqlite"

/** Where in each JSON line to look, as RFC 6901 pointers. */
export const POINTERS = [
  { key: "filePathPtr", label: "File" },
  { key: "toolNamePath", label: "Tool" },
  { key: "tsPath", label: "Time" },
  { key: "sessionIdPath", label: "Session" },
  { key: "cwdPath", label: "Working folder" },
] as const

export const DEFAULT_FIELDS = {
  path: "",
  tsPath: "/timestamp",
  sessionIdPath: "/session_id",
  cwdPath: "/cwd",
  toolNamePath: "/tool",
  filePathPtr: "/path",
  pattern: "^(?P<ts>\\S+)\\s+\\[(?P<action>\\w+)\\]\\s+(?P<path>\\S+)",
  query: "SELECT ts_ms, session_id, kind, file_path, tool_name, summary FROM events ORDER BY ts_ms ASC",
}

export type SourceFields = typeof DEFAULT_FIELDS

const FIELDS_READ: Record<SourceKind, readonly (keyof SourceFields)[]> = {
  jsonl: ["path", ...POINTERS.map((p) => p.key)],
  regex: ["path", "pattern"],
  sqlite: ["path", "query"],
  hook: [],
  otlp: [],
  dropfolder: [],
}

/** The part of the form this kind of source reads. An empty pointer is left out. */
export function profileConfig(kind: SourceKind, fields: SourceFields): Record<string, string> {
  return Object.fromEntries(
    FIELDS_READ[kind].map((key) => [key, fields[key].trim()] as const).filter(([key, text]) => text || key === "path"),
  )
}

/** The form for a saved profile. */
export function fieldsOf(config: Record<string, unknown>): SourceFields {
  const saved = Object.entries(config).filter(([key, text]) => key in DEFAULT_FIELDS && typeof text === "string" && text)
  return { ...DEFAULT_FIELDS, ...Object.fromEntries(saved) }
}

export function newProfileId(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
  return `custom-${slug || "agent"}`
}

/** What still has to be filled in before the agent can be added, or null. */
export function missingField(kind: SourceKind, name: string, fields: SourceFields): string | null {
  if (!name.trim()) return "Give the agent a name."
  if (readsFiles(kind) && !fields.path.trim()) return "Choose the file to read."
  if (kind === "regex" && !fields.pattern.trim()) return "Enter a pattern."
  if (kind === "sqlite" && !fields.query.trim()) return "Enter a query."
  return null
}

/** How much an agent has done, the open project first. */
export function sessionsText(
  { projectSessions, totalSessions }: Pick<DiscoveredAgent, "projectSessions" | "totalSessions">,
  projectOpen: boolean,
): string {
  const count = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "session" : "sessions"}`
  if (projectOpen && projectSessions > 0) return `${count(projectSessions)} in this project`
  if (totalSessions === 0) return "No sessions yet"
  return projectOpen ? `${count(totalSessions)}, none in this project` : count(totalSessions)
}
