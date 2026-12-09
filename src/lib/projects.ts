import { getProjects } from "@/lib/tauri"

/** A project as the dashboard and sidebar use it (backend may send snake_case or camelCase). */
export interface Project {
  id: string
  name: string
  repoUrl: string
  status: string
  fileCount?: number
  lineCount?: number
  progress?: number
  progressStage?: string
  progressMessage?: string
  filesDiscovered?: number
  filesParsed?: number
  error?: string | null
  createdAt: string
  updatedAt?: string
}

function parseIso(raw: unknown): string {
  if (typeof raw === "string" && raw.trim()) return raw
  if (typeof raw === "number" && Number.isFinite(raw)) return new Date(raw).toISOString()
  return new Date().toISOString()
}

export function normalizeProjectRecord(record: Record<string, unknown>): Project {
  const createdAt = parseIso(record.created_at ?? record.createdAt)
  const updatedRaw = record.updated_at ?? record.updatedAt
  return {
    id: String(record.id ?? ""),
    name: String(record.name ?? "Untitled"),
    repoUrl: String(record.repo_url ?? record.repoUrl ?? ""),
    status: String(record.status ?? "FAILED"),
    fileCount: Number(record.file_count ?? record.fileCount ?? 0),
    lineCount: Number(record.line_count ?? record.lineCount ?? 0),
    progress: Number(record.progress ?? 0),
    progressStage: String(record.progress_stage ?? record.progressStage ?? "queued"),
    progressMessage: String(record.progress_message ?? record.progressMessage ?? "Queued"),
    filesDiscovered: Number(record.files_discovered ?? record.filesDiscovered ?? 0),
    filesParsed: Number(record.files_parsed ?? record.filesParsed ?? 0),
    error: typeof record.error === "string" ? record.error : null,
    createdAt,
    updatedAt: updatedRaw ? parseIso(updatedRaw) : createdAt,
  }
}

/**
 * Canonical deduplication key for a project's repo URL or local folder path so
 * variants like `https://github.com/Org/Repo.git`, `org/repo`, `/Users/me/foo/`,
 * and `~/foo` collapse to one entry on the dashboard and project switcher.
 */
export function canonicalProjectKey(project: Pick<Project, "repoUrl" | "name" | "id">): string {
  const raw = (project.repoUrl || "").trim()
  if (!raw) return `id:${project.id}`

  // GitHub HTTPS / SSH URLs
  const ghUrl = raw.match(/^(?:https?:\/\/(?:www\.)?github\.com\/|git@github\.com:)([^/\s]+)\/([^/\s#?]+)/i)
  if (ghUrl) {
    const owner = ghUrl[1].toLowerCase()
    const repo = ghUrl[2].replace(/\.git$/i, "").replace(/\/+$/, "").toLowerCase()
    return `github:${owner}/${repo}`
  }

  // Bare `owner/repo` GitHub shorthand (not a local absolute/home/relative path)
  if (!raw.startsWith("/") && !raw.startsWith("~") && !raw.startsWith(".") && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\.git)?\/?$/.test(raw)) {
    const [owner, repo] = raw.replace(/\/+$/, "").split("/")
    return `github:${owner.toLowerCase()}/${repo.replace(/\.git$/i, "").toLowerCase()}`
  }

  // Local folder path: normalize slashes, home prefix, trailing slash, and case
  const normalized = raw
    .replace(/\\/g, "/")
    .replace(/\/+/g, "/")
    .replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, "~")
    .replace(/\/+$/, "")
    .toLowerCase()
  return `local:${normalized || "/"}`
}

function statusRank(status: string): number {
  switch (status) {
    case "PROCESSING":
      return 4
    case "PENDING":
      return 3
    case "COMPLETED":
      return 2
    default:
      return 1
  }
}

function timestampOf(p: Project): number {
  const t = Date.parse(p.updatedAt || p.createdAt)
  return Number.isFinite(t) ? t : 0
}

/** Deduplicate projects by canonical path / GitHub repo, keeping the freshest best-status entry. */
export function dedupeProjects(projects: Project[]): Project[] {
  const byKey = new Map<string, Project>()
  for (const p of projects) {
    const key = canonicalProjectKey(p)
    const existing = byKey.get(key)
    if (!existing) {
      byKey.set(key, p)
      continue
    }
    const pRank = statusRank(p.status)
    const eRank = statusRank(existing.status)
    const replace =
      pRank > eRank || (pRank === eRank && timestampOf(p) > timestampOf(existing))
    if (replace) byKey.set(key, p)
  }
  return Array.from(byKey.values())
}

/** Single fetcher for the shared ["projects"] query, so every consumer caches the same shape. */
export async function fetchProjects(): Promise<Project[]> {
  const records = await getProjects()
  const normalized = records.map((record) =>
    normalizeProjectRecord(record as unknown as Record<string, unknown>),
  )
  return dedupeProjects(normalized)
}
