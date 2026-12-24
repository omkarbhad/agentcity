/**
 * Desktop backend client.
 *
 * The frontend speaks JSON-RPC 2.0 to Rust through a single Tauri bridge
 * command (`rpc`). Tauri only transports the request; Rust owns the method
 * router and analysis contract.
 */
import { recolorSnapshot } from "@/lib/district-colors"
import { invoke } from "@tauri-apps/api/core"
import type { CitySnapshot, FileData, LayoutMode } from "@/lib/types/city"

export function isTauri(): boolean {
  if (typeof window === "undefined") return false
  return "__TAURI_INTERNALS__" in window
}

type JsonRpcId = number

interface JsonRpcResponse<T> {
  jsonrpc: "2.0"
  result?: T
  error?: {
    code: number
    message: string
  }
  id: JsonRpcId
}

let rpcId = 0

class DesktopBackendUnavailableError extends Error {
  constructor() {
    super("Desktop backend unavailable. Open this screen in the Tauri app to use local analysis.")
    this.name = "DesktopBackendUnavailableError"
  }
}

/** The backend answered a request with an error. */
export class RequestError extends Error {}

function emptyWhenBackendUnavailable<T>(fallback: T) {
  return (error: unknown) => {
    if (error instanceof DesktopBackendUnavailableError) return fallback
    throw error
  }
}

async function rpc<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  if (!isTauri()) {
    throw new DesktopBackendUnavailableError()
  }

  const id = ++rpcId
  const response = await invoke<JsonRpcResponse<T>>("rpc", {
    request: {
      jsonrpc: "2.0",
      method,
      params,
      id,
    },
  })

  if (response.error) {
    throw new RequestError(`${response.error.message} (${response.error.code})`)
  }

  return response.result as T
}

// ── Diagnostics ──

/** One thing that went wrong, however often it happened. */
export interface RecordedError {
  source: "crash" | "interface" | "request" | "backend"
  message: string
  /** Where it happened: a request, a source line or a stack. */
  detail: string
  count: number
  firstMs: number
  lastMs: number
}

export interface ErrorReport {
  /** Newest first. */
  entries: RecordedError[]
  /** The file they are kept in. */
  path: string
  /** What the app did, line by line. Empty if it could not be opened. */
  logPath: string
  version: string
  platform: string
}

export async function listErrors(): Promise<ErrorReport> {
  return rpc<ErrorReport>("errors.list")
}

/** Records an error of the interface. */
export async function sendError(message: string, detail: string): Promise<void> {
  await rpc<null>("errors.report", { message, detail })
}

export async function clearErrors(): Promise<void> {
  await rpc<null>("errors.clear")
}

// ── Types ──

export interface AnalyzeResult {
  success: boolean
  project_id: string | null
  snapshot: Record<string, unknown> | null
  error: string | null
}

export interface ProjectRecord {
  id: string
  name: string
  repo_url: string
  visibility: string
  status: string
  file_count: number
  line_count: number
  progress: number
  progress_stage: string
  progress_message: string
  files_discovered: number
  files_parsed: number
  user_id: string
  error: string | null
  created_at: string
  updated_at: string
  respect_gitignore: boolean
}

export interface DeviceCodeResponse {
  device_code: string
  user_code: string
  verification_uri: string
  expires_in: number
  interval: number
}

/** Device-flow poll result. The token itself stays in the backend (OS keychain). */
export interface LoginPollResult {
  connected: boolean
  login?: string
  error?: string | null
  error_description?: string | null
}

export interface GithubStatus {
  connected: boolean
  login: string | null
}

export interface GitHubUser {
  id: number
  login: string
  name: string | null
  avatar_url: string | null
}

export interface GitHubRepoSummary {
  id: number
  full_name: string
  html_url: string
  private: boolean
  owner_login: string
  owner_type: string
  updated_at: string
  default_branch: string
}

/** One changed file. A file with staged and unstaged edits appears twice. */
export interface GitChange {
  path: string
  /** The name before a rename or copy. */
  oldPath: string | null
  /** Git's letter: M, A, D, R, C, T, U (conflict) or ? (new). */
  status: string
  staged: boolean
  /** Null for a binary or new file. */
  additions: number | null
  deletions: number | null
}

export interface GitBranch {
  /** Full name, such as `refs/heads/main`. */
  id: string
  name: string
  remote: boolean
}

export interface GitOverview {
  /** Null when a commit is checked out directly. */
  branch: string | null
  /** Null before the first commit. */
  head: string | null
  upstream: string | null
  ahead: number
  behind: number
  branches: GitBranch[]
  changes: GitChange[]
  /** Changes in total; `changes` stops at a limit. */
  totalChanges: number
  /** Differs whenever a branch or tag moves. */
  refsKey: string
}

export interface GitRef {
  kind: "head" | "branch" | "remote" | "tag"
  name: string
}

export interface GitCommit {
  sha: string
  parents: string[]
  author: string
  date: string
  subject: string
  refs: GitRef[]
}

export interface GitCommitDetail {
  sha: string
  parents: string[]
  author: string
  date: string
  message: string
  files: GitChange[]
  /** Files in total; `files` stops at a limit. */
  totalFiles: number
}

/** Which two versions a patch compares. */
export type GitPatchSource = { kind: "commit"; sha: string } | { kind: "staged" } | { kind: "unstaged" }

/** A repository of a project: the project's folder (`dir` is "") or one inside it. */
export interface GitRepo {
  repoUrl: string
  dir: string
}

// ── Analysis ──

export async function enqueueAnalysis(
  input: string,
  options?: { githubToken?: string; respectGitignore?: boolean }
): Promise<{ projectId: string }> {
  const result = await rpc<AnalyzeResult>("analysis.enqueue", {
    input,
    visibility: "PRIVATE",
    githubToken: options?.githubToken ?? null,
    respectGitignore: options?.respectGitignore ?? true,
  })

  if (!result.success) {
    throw new Error(result.error ?? "Failed to queue analysis")
  }

  return {
    projectId: result.project_id!,
  }
}

export async function refreshAnalysis(
  projectId: string,
  options?: { respectGitignore?: boolean }
): Promise<{ projectId: string }> {
  const result = await rpc<AnalyzeResult>("analysis.refresh", {
    projectId,
    respectGitignore: options?.respectGitignore,
  })

  if (!result.success) {
    throw new Error(result.error ?? "Failed to queue refresh")
  }

  return {
    projectId: result.project_id!,
  }
}

/** The same city with its files grouped another way, or of one folder only. Only what changes comes from Rust. */
export async function regroupProject(projectId: string, snapshot: CitySnapshot, mode: LayoutMode, folder?: string): Promise<CitySnapshot> {
  type Regrouped = Pick<CitySnapshot, "districts"> & { places: Pick<FileData, "path" | "district" | "subFolder" | "position">[] }
  const regrouped = await invoke<Regrouped | null>("regroup_project", { projectId, mode, folder })
  if (!regrouped) throw new Error("This project has no stored city")
  const places = new Map(regrouped.places.map((place) => [place.path, place]))
  return {
    ...snapshot,
    groupedBy: mode === "folder" ? undefined : mode,
    folder,
    districts: regrouped.districts,
    files: snapshot.files
      .filter((file) => !folder || places.has(file.path))
      .map((file) => ({ ...file, subFolder: undefined, ...places.get(file.path) })),
  }
}

export async function getSourceFile(repoUrl: string, filePath: string): Promise<string> {
  return rpc<string>("analysis.getSourceFile", { repoUrl, filePath })
}

// ── File editing (local projects only; GitHub downloads are read-only) ──

export interface FileCapabilities {
  editable: boolean
  reason: string | null
}

// ── Agent mode ──

export type AgentEventKind =
  | "read"
  | "edit"
  | "create"
  | "delete"
  | "search"
  | "command"
  | "subagent"
  | "error"

/** A single chronological step an agent took in a session. */
export interface AgentEvent {
  seq: number
  tsMs: number
  /** ISO 8601 timestamp. */
  at: string
  kind: AgentEventKind
  /** Project-relative forward-slash path when the step targets a repo file. */
  filePath: string | null
  toolName: string
  summary?: string | null
  linesAdded?: number | null
  linesRemoved?: number | null
}

/** A file a coding agent touched in one of its sessions. */
export interface AgentFile {
  /** Project-relative path. */
  path: string
  /** True once the agent has edited the file; false while it has only read it. */
  edited: boolean
  edits: number
  /** ISO time of the latest touch. */
  at: string
}

export interface AgentProfile {
  id: string
  name: string
  color: string
  icon: string
  builtin: boolean
  enabled: boolean
  sourceKind: "builtin" | "jsonl" | "regex" | "sqlite" | "hook" | "otlp" | "dropfolder"
  config: Record<string, unknown>
}

/** What a session's own log says it is doing right now. */
export interface AgentTurn {
  state: "thinking" | "running" | "asking" | "failed" | "done"
  sinceMs: number
  /** The running tool, as the agent calls it. */
  tool: string | null
}

export interface AgentSession {
  /** Dynamic profile ID: "claude", "codex", "opencode", "antigravity", "gemini-cli", or drop-folder ID. */
  agent: string
  id: string
  parentSessionId?: string | null
  /** At work: the log says so, or it changed in the last two minutes. */
  active: boolean
  idleSeconds: number
  currentFile: string | null
  /** Rolled-up unique files (newest first) for Files / Uncommitted views. */
  files: AgentFile[]
  /** Chronological ordered trail events (oldest first) for Trail & 3D/2D arcs. */
  events: AgentEvent[]
  /** Missing for agents whose log does not say when a turn ends. */
  turn?: AgentTurn | null
  /** What the conversation is called. */
  title?: string | null
  /** The app that runs the agent, if it is not running on its own. */
  app?: string | null
}

export interface AgentActivity {
  sessions: AgentSession[]
  /** Project-relative paths with uncommitted changes. */
  uncommitted: string[]
  profiles: AgentProfile[]
}

export interface DiscoveredAgent {
  id: string
  name: string
  detected: boolean
  enabled: boolean
  detectedPaths: string[]
  totalSessions: number
  projectSessions: number
  supportsHookInstall: boolean
}

export interface TestProfileResult {
  matchedEvents: AgentEvent[]
  skippedLines: number
  error?: string | null
}

export interface AgentHookSnippet {
  agentId: string
  title: string
  format: string
  snippet: string
  targetPath?: string | null
}

export interface IngestServerStatus {
  enabled: boolean
  running: boolean
  port: number
  token: string
  dropFolderPath: string
}

/** What coding agents have been doing in a local project (read from their session logs and git). */
export async function getAgentActivity(repoUrl: string): Promise<AgentActivity> {
  return rpc<AgentActivity>("agents.activity", { repoUrl })
}

/** Persisted historical agent sessions and trails for a local project. */
export async function getAgentSessionsHistory(
  repoUrl: string,
  limit?: number
): Promise<AgentSession[]> {
  return rpc<AgentSession[]>(
    "agents.sessions.history",
    limit !== undefined ? { repoUrl, limit } : { repoUrl }
  ).catch(emptyWhenBackendUnavailable([]))
}

/** Probe known PC agent locations without parsing full transcripts. */
export async function discoverAgents(repoUrl?: string): Promise<DiscoveredAgent[]> {
  return rpc<DiscoveredAgent[]>(
    "agents.discover",
    repoUrl ? { repoUrl } : {}
  ).catch(emptyWhenBackendUnavailable([]))
}

/** Return merged built-in and custom agent profiles. */
export async function listAgentProfiles(): Promise<AgentProfile[]> {
  return rpc<AgentProfile[]>("agents.profiles.list").catch(emptyWhenBackendUnavailable([]))
}

/** Validate and save a built-in override or custom agent profile. */
export async function upsertAgentProfile(profile: AgentProfile): Promise<AgentProfile> {
  return rpc<AgentProfile>("agents.profiles.upsert", { profile })
}

/** Delete a custom agent profile (built-ins are toggled via upsert instead). */
export async function deleteAgentProfile(id: string): Promise<void> {
  await rpc<null>("agents.profiles.delete", { id })
}

/** Dry-run a custom JSONL / Regex / SQLite profile on a sample file. */
export async function testAgentProfile(
  profile: AgentProfile,
  samplePath: string,
  repoUrl: string
): Promise<TestProfileResult> {
  return rpc<TestProfileResult>("agents.profiles.test", { profile, samplePath, repoUrl })
}

/** Fetch a ready-to-copy hook / OTLP / curl / drop-folder snippet for an agent. */
export async function getAgentHookSnippet(agentId: string): Promise<AgentHookSnippet> {
  return rpc<AgentHookSnippet>("agents.hooks.snippet", { agentId })
}

/** Read current loopback HTTP & OTLP ingest server status and token. */
export async function getIngestServerStatus(): Promise<IngestServerStatus> {
  return rpc<IngestServerStatus>("agents.ingestServer.status")
}

/** Enable/disable or reconfigure the loopback HTTP & OTLP ingest server. */
export async function configureIngestServer(
  enabled: boolean,
  port?: number
): Promise<IngestServerStatus> {
  return rpc<IngestServerStatus>(
    "agents.ingestServer.configure",
    port !== undefined ? { enabled, port } : { enabled }
  )
}

export async function fileCapabilities(repoUrl: string): Promise<FileCapabilities> {
  return rpc<FileCapabilities>("files.capabilities", { repoUrl }).catch(
    emptyWhenBackendUnavailable({ editable: false, reason: "Editing needs the desktop app." })
  )
}

export async function writeFile(repoUrl: string, filePath: string, content: string): Promise<void> {
  await rpc<null>("files.write", { repoUrl, filePath, content })
}

export async function createFile(repoUrl: string, filePath: string, content = ""): Promise<void> {
  await rpc<null>("files.create", { repoUrl, filePath, content })
}

export async function createDir(repoUrl: string, dirPath: string): Promise<void> {
  await rpc<null>("files.createDir", { repoUrl, filePath: dirPath })
}

export async function duplicatePath(repoUrl: string, filePath: string): Promise<string> {
  return rpc<string>("files.duplicate", { repoUrl, filePath })
}

export async function copyPaths(repoUrl: string, paths: string[], destDir: string): Promise<string[]> {
  return rpc<string[]>("files.copy", { repoUrl, paths, destDir })
}

export async function revealInOS(repoUrl: string, filePath: string): Promise<void> {
  await rpc<null>("files.revealInOS", { repoUrl, filePath })
}

/** Moves the file to the Trash. */
export async function deleteFile(repoUrl: string, filePath: string): Promise<void> {
  await rpc<null>("files.delete", { repoUrl, filePath })
}

export async function trashLocalPaths(paths: string[]): Promise<string[]> {
  return rpc<string[]>("files.trashLocal", { paths })
}

export async function renameFile(repoUrl: string, fromPath: string, toPath: string): Promise<void> {
  await rpc<null>("files.rename", { repoUrl, fromPath, toPath })
}

/** Move local files/folders into `destDir`. Never overwrites; returns the new paths. */
export async function moveLocalPaths(paths: string[], destDir: string): Promise<string[]> {
  return rpc<string[]>("files.moveLocal", { paths, destDir })
}

export async function renameLocalPath(path: string, newName: string): Promise<string> {
  return rpc<string>("files.renameLocal", { path, newName })
}

/** Copy local files/folders into `destDir`; a taken name gets "-copy". Returns the new paths. */
export async function copyLocalPaths(paths: string[], destDir: string): Promise<string[]> {
  return rpc<string[]>("files.copyLocal", { paths, destDir })
}

/** Make an "untitled folder" in `path` and return where it is. */
export async function createLocalFolder(path: string): Promise<string> {
  return rpc<string>("files.createLocalDir", { path })
}

/** Show a local file or folder in the file manager of the system. */
export async function revealLocalPath(path: string): Promise<void> {
  await rpc<null>("files.revealLocal", { path })
}

/** Create a new local file; fails if the path already exists. */
export async function createLocalFile(path: string, content: string): Promise<void> {
  await rpc<null>("files.createLocal", { path, content })
}

/** Translate Markdown with `model`, or with the one Cody uses. Code blocks stay as written. */
export async function translateMarkdown(text: string, language: string, model?: string): Promise<string> {
  const result = await rpc<{ text: string }>("markdown.translate", { text, language, model })
  return result.text
}

/** A piece of text spoken by a speech model, as an address an `Audio` can play. Without `server` the provider of Cody speaks. */
export async function createSpeech(params: { text: string; server?: string; model: string; voice: string }): Promise<string> {
  const { audio, mime } = await rpc<{ audio: string; mime: string }>("speech.create", params)
  return `data:${mime};base64,${audio}`
}

export async function writeLocalFile(path: string, content: string): Promise<void> {
  await rpc<null>("files.writeLocal", { path, content })
}

// ── Projects ──

export async function getProjects(): Promise<ProjectRecord[]> {
  return rpc<ProjectRecord[]>("projects.list").catch(emptyWhenBackendUnavailable([]))
}

export async function getProject(projectId: string): Promise<ProjectRecord | null> {
  return rpc<ProjectRecord | null>("projects.get", { id: projectId }).catch(emptyWhenBackendUnavailable(null))
}

export interface ThumbnailDistrict {
  name: string
  color: string
  bounds?: { x: number; z: number; width: number; depth: number }
  subDistricts?: ThumbnailDistrict[]
}

export interface ThumbnailData {
  districts: ThumbnailDistrict[]
  files: Array<{
    position: { x: number; z: number }
    lines: number
    width: number
    district: string
  }>
}

export async function getProjectSnapshot(projectId: string): Promise<Record<string, unknown> | null> {
  if (!isTauri()) {
    return null
  }
  return recolorSnapshot(await invoke<Record<string, unknown> | null>("get_project_snapshot", { projectId }))
}

export async function getProjectNetwork(projectId: string): Promise<Record<string, unknown> | null> {
  if (!isTauri()) {
    return null
  }
  return invoke<Record<string, unknown> | null>("get_project_network", { projectId })
}

export async function getProjectThumbnailData(
  projectId: string,
  maxBuildings?: number,
): Promise<ThumbnailData | null> {
  const params: Record<string, unknown> = { projectId }
  if (typeof maxBuildings === "number") params.maxBuildings = maxBuildings
  const data = await rpc<ThumbnailData | null>("projects.getThumbnailData", params)
    .catch(emptyWhenBackendUnavailable(null))
  return recolorSnapshot(data)
}

export async function deleteProject(id: string): Promise<void> {
  await rpc<null>("projects.delete", { id })
}

export async function cancelProject(id: string): Promise<void> {
  await rpc<null>("projects.cancel", { id })
}

// ── Git ──

/** Folders of a local project that are repositories, as paths inside it; none for a GitHub project. */
export async function gitRepos(repoUrl: string): Promise<string[]> {
  return rpc<string[]>("git.repos", { repoUrl })
}

export async function gitOverview(repo: GitRepo): Promise<GitOverview> {
  return rpc<GitOverview>("git.overview", { ...repo })
}

/** Commits, newest first. `ref` is a branch's full name; null means every branch and tag. */
export async function gitLog(
  repo: GitRepo,
  ref: string | null,
  skip: number,
  limit: number,
): Promise<{ commits: GitCommit[]; more: boolean }> {
  return rpc("git.log", { ...repo, ref, skip, limit })
}

export async function gitCommitDetail(repo: GitRepo, sha: string): Promise<GitCommitDetail> {
  return rpc<GitCommitDetail>("git.commitDetail", { ...repo, sha })
}

/** A unified diff of `paths`, or of everything when there are none. */
export async function gitPatch(
  repo: GitRepo,
  source: GitPatchSource,
  paths: string[],
): Promise<{ text: string; truncated: boolean }> {
  return rpc("git.patch", { ...repo, source, paths })
}

/** Stage files, or every change when `paths` is left out. */
export async function gitStage(repo: GitRepo, paths?: string[]): Promise<void> {
  await rpc<null>("git.stage", { ...repo, paths })
}

export async function gitUnstage(repo: GitRepo, paths?: string[]): Promise<void> {
  await rpc<null>("git.unstage", { ...repo, paths })
}

/** Commit what is staged, running the repository's own hooks. */
export async function gitCommit(repo: GitRepo, message: string): Promise<void> {
  await rpc<null>("git.commit", { ...repo, message })
}

// ── GitHub Auth ──

export async function githubLoginStart(): Promise<DeviceCodeResponse> {
  return rpc<DeviceCodeResponse>("github.loginStart")
}

export async function githubLoginPoll(deviceCode: string): Promise<LoginPollResult> {
  return rpc<LoginPollResult>("github.loginPoll", { deviceCode })
}

/** The signed-in GitHub user, or null when GitHub isn't connected. */
export async function githubGetUser(): Promise<GitHubUser | null> {
  return rpc<GitHubUser | null>("github.getUser").catch(emptyWhenBackendUnavailable(null))
}

export async function githubImportCliSession(): Promise<GitHubUser> {
  return rpc<GitHubUser>("github.importCliSession")
}

export async function githubStatus(): Promise<GithubStatus> {
  return rpc<GithubStatus>("github.status").catch(emptyWhenBackendUnavailable({ connected: false, login: null }))
}

export async function listGithubRepos(
  visibility: "all" | "private" | "public" = "all",
  page?: number
): Promise<GitHubRepoSummary[]> {
  if (page) {
    return rpc<GitHubRepoSummary[]>("github.listRepos", { visibility, page }).catch(emptyWhenBackendUnavailable([]))
  }

  const repos: GitHubRepoSummary[] = []
  for (let nextPage = 1; nextPage <= 10; nextPage += 1) {
    const batch = await rpc<GitHubRepoSummary[]>("github.listRepos", {
      visibility,
      page: nextPage,
    }).catch(emptyWhenBackendUnavailable([]))

    repos.push(...batch)
    if (batch.length < 100) break
  }

  return repos
}

export async function listTrendingGithubRepos(): Promise<GitHubRepoSummary[]> {
  return rpc<GitHubRepoSummary[]>("github.trendingRepos").catch(emptyWhenBackendUnavailable([]))
}

export interface GitHubProfile {
  login: string
  name: string | null
  avatarUrl: string
  htmlUrl: string
  bio: string | null
  company: string | null
  location: string | null
  blog: string | null
  email: string | null
  twitterUsername: string | null
  hireable: boolean | null
  followers: number
  following: number
  publicRepos: number
  publicGists: number
  createdAt: string
  totalStars: number
  topLanguages: { language: string; repos: number }[]
  topRepos: { fullName: string; htmlUrl: string; description: string | null; language: string | null; stars: number }[]
  orgs: { login: string; avatarUrl: string }[]
}

/** Full profile of the signed-in user (or `login`), via octocrab. Null when signed out. */
export async function getGithubProfile(login?: string): Promise<GitHubProfile | null> {
  return rpc<GitHubProfile | null>("github.profile", login ? { login } : {})
}

export interface RepoSearchHit {
  fullName: string
  htmlUrl: string
  description: string | null
  language: string | null
  topics: string[]
  stars: number
  forks: number
  pushedAt: string | null
  ownerAvatar: string | null
  score: number
  /** The user's words this repo matched. */
  matched: string[]
}

export interface RepoSearchResult {
  /** How the words were read, as a GitHub search string. */
  githubQuery: string
  /** The words actually searched, when the AI model rewrote them (typos, descriptions). */
  correctedQuery?: string | null
  totalCount: number
  hits: RepoSearchHit[]
}

/** Natural-language GitHub search, re-ranked by the user's words. */
export async function searchGithubRepos(query: string): Promise<RepoSearchResult> {
  if (isTauri()) return rpc<RepoSearchResult>("github.search", { query })
  return searchGithubInBrowser(query)
}

export interface RepoPeek {
  fullName: string
  htmlUrl: string
  description: string | null
  homepage: string | null
  ownerAvatar: string | null
  stars: number
  forks: number
  openIssues: number
  language: string | null
  license: string | null
  topics: string[]
  pushedAt: string | null
  defaultBranch: string | null
  archived: boolean
  languages: { name: string; bytes: number }[]
  readme: string | null
  readmePath: string | null
}

export interface PeekEntry {
  name: string
  path: string
  kind: "file" | "dir" | "symlink" | "submodule" | string
  size: number
}

export interface PeekContents {
  entries: PeekEntry[] | null
  text: string | null
  tooLargeOrBinary: boolean
  size: number
}

/** "owner/repo" from a GitHub link, `owner/repo`, or an SSH remote. */
export function toOwnerRepo(input: string): string {
  return input
    .trim()
    .replace(/^(https?:\/\/)?(www\.)?github\.com\//i, "")
    .replace(/^(ssh:\/\/)?git@github\.com[:/]/i, "")
    .replace(/\.git$/i, "")
    .split(/[/?#]/)
    .slice(0, 2)
    .join("/")
}

/** Look at a GitHub repo without cloning it: details, README and languages. */
export async function peekRepo(repo: string): Promise<RepoPeek> {
  if (isTauri()) return rpc<RepoPeek>("github.peek", { repo })
  const name = toOwnerRepo(repo)
  const [info, languages, readme] = await Promise.all([
    githubJson<{
      full_name: string
      html_url: string
      description: string | null
      homepage: string | null
      owner?: { avatar_url?: string }
      stargazers_count: number
      forks_count: number
      open_issues_count: number
      language: string | null
      license: { spdx_id?: string; name?: string } | null
      topics?: string[]
      pushed_at: string | null
      default_branch: string | null
      archived: boolean
    }>(`repos/${name}`),
    githubJson<Record<string, number>>(`repos/${name}/languages`).catch(() => ({})),
    githubJson<{ path: string; content: string }>(`repos/${name}/readme`).catch(() => null),
  ])
  const license = info.license
    ? info.license.spdx_id && info.license.spdx_id !== "NOASSERTION"
      ? info.license.spdx_id
      : (info.license.name ?? null)
    : null
  return {
    fullName: info.full_name,
    htmlUrl: info.html_url,
    description: info.description,
    homepage: info.homepage || null,
    ownerAvatar: info.owner?.avatar_url ?? null,
    stars: info.stargazers_count,
    forks: info.forks_count,
    openIssues: info.open_issues_count,
    language: info.language,
    license,
    topics: info.topics ?? [],
    pushedAt: info.pushed_at,
    defaultBranch: info.default_branch,
    archived: info.archived,
    languages: Object.entries(languages)
      .map(([n, bytes]) => ({ name: n, bytes }))
      .sort((a, b) => b.bytes - a.bytes),
    readme: readme ? decodeBase64Text(readme.content) : null,
    readmePath: readme?.path ?? null,
  }
}

/** A folder listing or a file's text inside a GitHub repo. */
export async function peekRepoContents(repo: string, path: string): Promise<PeekContents> {
  if (isTauri()) return rpc<PeekContents>("github.peekContents", { repo, path })
  const clean = path.replace(/^\/+|\/+$/g, "")
  const data = await githubJson<
    | { type: string; path: string; size: number; content?: string; encoding?: string }
    | { type: string; name: string; path: string; size: number }[]
  >(`repos/${toOwnerRepo(repo)}/contents/${clean.split("/").map(encodeURIComponent).join("/")}`)
  if (Array.isArray(data)) {
    const entries = data
      .map((e) => ({ name: e.name, path: e.path, kind: e.type, size: e.size }))
      .sort((a, b) => Number(a.kind !== "dir") - Number(b.kind !== "dir") || a.name.localeCompare(b.name))
    return { entries, text: null, tooLargeOrBinary: false, size: 0 }
  }
  const text = data.content && data.encoding === "base64" ? decodeBase64Text(data.content) : null
  return { entries: null, text, tooLargeOrBinary: text === null, size: data.size }
}

async function githubJson<T>(path: string): Promise<T> {
  const res = await fetch(`https://api.github.com/${path}`, { headers: { Accept: "application/vnd.github+json" } })
  if (res.status === 403 || res.status === 429) throw new Error("GitHub limit reached. Wait a minute and try again.")
  if (res.status === 404) throw new Error("Not found on GitHub (private repos need the desktop app and sign-in).")
  if (!res.ok) throw new Error(`GitHub returned HTTP ${res.status}`)
  return (await res.json()) as T
}

/** Base64 → UTF-8 text, or null for binary content. */
function decodeBase64Text(b64: string): string | null {
  const bytes = Uint8Array.from(atob(b64.replace(/\s/g, "")), (c) => c.charCodeAt(0))
  if (bytes.includes(0)) return null
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}

const BROWSER_STOPWORDS = new Set(
  "a an the and or for with that to of on in is are my i we find show search repo repos repository project projects github using written built based good best".split(" "),
)

/**
 * Outside the desktop app there is no backend, so ask GitHub directly
 * (public API, no sign-in) and rank by how many of the user's words each repo matches.
 * The desktop app does the full reading of the sentence (language, stars, owner…).
 */
async function searchGithubInBrowser(query: string): Promise<RepoSearchResult> {
  const terms = [...new Set(query.toLowerCase().split(/[^a-z0-9+#.-]+/).filter((w) => w && !BROWSER_STOPWORDS.has(w)))]
  const githubQuery = (terms.length ? terms.slice(0, 6).join(" OR ") : query.trim()) + " archived:false"
  const res = await fetch(`https://api.github.com/search/repositories?per_page=50&q=${encodeURIComponent(githubQuery)}`, {
    headers: { Accept: "application/vnd.github+json" },
  })
  if (res.status === 403 || res.status === 429) throw new Error("GitHub search limit reached. Wait a minute and try again.")
  if (!res.ok) throw new Error(`GitHub search failed (HTTP ${res.status})`)
  const data = (await res.json()) as {
    total_count: number
    items: {
      full_name: string
      name: string
      html_url: string
      description: string | null
      language: string | null
      topics?: string[]
      stargazers_count: number
      forks_count: number
      pushed_at: string | null
      owner?: { avatar_url?: string }
    }[]
  }
  const hits: RepoSearchHit[] = data.items.map((r) => {
    const name = r.name.toLowerCase()
    const hay = `${(r.topics ?? []).join(" ")} ${r.description ?? ""}`.toLowerCase()
    const matched = terms.filter((t) => name.includes(t) || hay.includes(t))
    const nameHits = terms.filter((t) => name.includes(t)).length
    const coverage = terms.length ? (matched.length + 0.5 * nameHits) / (terms.length * 1.5) : 0.5
    const popularity = Math.min(1, Math.log10(r.stargazers_count + 1) / 5)
    const exactName = terms.length > 0 && name.replace(/[^a-z0-9]/g, "") === terms.join("") ? 0.25 : 0
    return {
      fullName: r.full_name,
      htmlUrl: r.html_url,
      description: r.description,
      language: r.language,
      topics: r.topics ?? [],
      stars: r.stargazers_count,
      forks: r.forks_count,
      pushedAt: r.pushed_at,
      ownerAvatar: r.owner?.avatar_url ?? null,
      score: Math.round((0.7 * coverage + 0.3 * popularity + exactName) * 1000) / 1000,
      matched,
    }
  })
  // GitHub's fuzzy match brings in repos sharing none of the words ("codecity" → codecs); drop them.
  const relevant = hits.some((h) => h.matched.length > 0) ? hits.filter((h) => h.matched.length > 0) : hits
  relevant.sort((a, b) => b.score - a.score)
  return { githubQuery, totalCount: data.total_count, hits: relevant.slice(0, 20) }
}

export type TrendingSince = "daily" | "weekly" | "monthly"

export interface TrendingRepo {
  rank: number
  owner: string
  name: string
  fullName: string
  htmlUrl: string
  description: string | null
  language: string | null
  languageColor: string | null
  stars: number
  forks: number
  /** Stars gained in the chosen period. */
  starsInPeriod: number
  /** Avatar URLs of the top contributors. */
  builtBy: string[]
}

export interface TrendingDeveloper {
  rank: number
  login: string
  name: string | null
  avatarUrl: string | null
  htmlUrl: string
  /** `owner/repo` GitHub highlights for this developer. */
  popularRepo: string | null
  popularRepoDescription: string | null
}

export async function listTrending(since: TrendingSince, language?: string): Promise<TrendingRepo[]> {
  return rpc<TrendingRepo[]>("github.trending", { kind: "repositories", since, language })
}

export async function listTrendingDevelopers(since: TrendingSince, language?: string): Promise<TrendingDeveloper[]> {
  return rpc<TrendingDeveloper[]>("github.trending", { kind: "developers", since, language })
}


export async function logoutGithub(): Promise<void> {
  await rpc<null>("github.logout")
}

export async function findProjectIcon(repoUrl: string): Promise<string | null> {
  return rpc<string | null>("files.findProjectIcon", { repoUrl }).catch(
    emptyWhenBackendUnavailable(null)
  )
}

export interface BrowseEntry {
  name: string
  path: string
  isDir: boolean
  size: number
  isRepo: boolean
  isHidden: boolean
  /** Last change, in milliseconds since 1970; 0 when unknown. */
  modified: number
}

export interface BrowseShortcut {
  label: string
  path: string
}

export interface BrowseDirResult {
  path: string
  home: string
  parent: string | null
  shortcuts: BrowseShortcut[]
  entries: BrowseEntry[]
}

export interface FolderEstimate {
  path: string
  fileCount: number
  totalBytes: number
  capped: boolean
  isLarge: boolean
  reason: string | null
}

export async function browseLocalDir(path?: string): Promise<BrowseDirResult | null> {
  return rpc<BrowseDirResult>("files.browseDir", { path: path ?? null }).catch(
    emptyWhenBackendUnavailable(null)
  )
}

export async function estimateFolderSize(path: string): Promise<FolderEstimate> {
  return rpc<FolderEstimate>("files.estimateFolder", { path })
}

export async function openLocalFileInViewer(path: string): Promise<string | null> {
  return rpc<string | null>("files.openLocalFile", { path })
}

/** A file in an analysed project, or one the user opened by path. */
export interface FileTarget {
  repoUrl?: string
  filePath?: string
  path?: string
}

/** The whole text of a document too big for the editor, up to 50 MB. */
export function readDocument(file: FileTarget): Promise<string> {
  return rpc("files.readDocument", { ...file })
}

export interface SqliteTableInfo {
  name: string
  kind: string
  sql: string | null
}

/** Which rows of which table, in what order. */
export interface SqliteSelection {
  table: string
  query?: string
  sort?: { column: string; descending: boolean }
}

export type SqliteCell = string | number | null

export function listSqliteTables(file: FileTarget): Promise<SqliteTableInfo[]> {
  return rpc("files.sqliteTables", { ...file })
}

/** Rows in a table, or null when counting takes too long. */
export function countSqliteRows(file: FileTarget, table: string): Promise<number | null> {
  return rpc("files.sqliteCount", { ...file, table })
}

/** Counts and orders the selected rows; pages of the same selection are fast from then on. */
export function openSqliteRows(
  file: FileTarget,
  selection: SqliteSelection,
): Promise<{ total: number; truncated: boolean }> {
  return rpc("files.sqliteOpen", { ...file, ...selection })
}

export function readSqliteRows(
  file: FileTarget,
  selection: SqliteSelection,
  offset: number,
  limit: number,
): Promise<{ columns: string[]; rows: SqliteCell[][] }> {
  return rpc("files.sqlitePage", { ...file, ...selection, offset, limit })
}

/** Counts the lines of a file of any size; with `quoted`, the rows of a CSV. */
export function openRecords(file: FileTarget, quoted: boolean): Promise<{ total: number; size: number }> {
  return rpc("files.recordsOpen", { ...file, quoted })
}

/** At most 1,000 rows at once. Long rows are clipped unless read on their own. */
export function readRecords(file: FileTarget, quoted: boolean, rows: number[]): Promise<string[]> {
  return rpc("files.recordsRead", { ...file, quoted, rows })
}

export interface RecordFilter {
  query: string
  level?: "error" | "warn" | "info" | "debug"
}

/** Numbers of the rows from `skip` on that match, up to a million. */
export function findRecords(
  file: FileTarget,
  quoted: boolean,
  filter: RecordFilter,
  skip: number,
): Promise<{ rows: number[]; truncated: boolean }> {
  return rpc("files.recordsFind", { ...file, quoted, ...filter, skip })
}

export interface ArchiveEntryInfo {
  name: string
  isDir: boolean
  size: number
  compressedSize: number
}

export interface ArchiveInspectResult {
  format: string
  fileSize: number
  totalEntries: number
  totalUncompressed: number
  totalCompressed: number
  truncated: boolean
  entries: ArchiveEntryInfo[]
  textPreview: string | null
}

export async function inspectArchiveFile(params: {
  repoUrl?: string
  filePath?: string
  path?: string
}): Promise<ArchiveInspectResult> {
  return rpc<ArchiveInspectResult>("files.inspectArchive", params)
}

export interface ArchiveEntryContent {
  name: string
  size: number
  mime: string
  isBinary: boolean
  text: string | null
  absolutePath: string | null
}

export async function readArchiveEntry(params: {
  repoUrl?: string
  filePath?: string
  path?: string
  entryName: string
}): Promise<ArchiveEntryContent> {
  return rpc<ArchiveEntryContent>("files.readArchiveEntry", params)
}

export interface DocBlock {
  kind: "heading" | "paragraph" | "list_item" | "table" | "slide"
  level?: number
  text?: string
  rows?: string[][]
}

export interface DocSheet {
  name: string
  rows: string[][]
  truncated: boolean
}

export interface DocumentInspectResult {
  format: string
  fileSize: number
  blocks: DocBlock[]
  sheets: DocSheet[]
  plainText: string
}

export async function inspectDocumentFile(params: {
  repoUrl?: string
  filePath?: string
  path?: string
}): Promise<DocumentInspectResult> {
  return rpc<DocumentInspectResult>("files.inspectDocument", params)
}

export interface EpubTocItem {
  label: string
  href: string
  fragment: string | null
  chapterIndex: number | null
  depth: number
}

export interface EpubChapterMeta {
  index: number
  id: string
  href: string
  title: string
  size: number
}

export interface EpubInspectResult {
  title: string
  author: string | null
  publisher: string | null
  language: string | null
  description: string | null
  fileSize: number
  coverDataUrl: string | null
  chapters: EpubChapterMeta[]
  toc: EpubTocItem[]
}

export interface EpubChapterContent {
  href: string
  title: string | null
  html: string
  plainText: string
  wordCount: number
}

export async function inspectEpubFile(params: {
  repoUrl?: string
  filePath?: string
  path?: string
}): Promise<EpubInspectResult> {
  return rpc<EpubInspectResult>("files.inspectEpub", params)
}

export async function readEpubChapter(params: {
  repoUrl?: string
  filePath?: string
  path?: string
  chapterHref: string
}): Promise<EpubChapterContent> {
  return rpc<EpubChapterContent>("files.readEpubChapter", params)
}

export interface TensorEntry {
  name: string
  dtype: string
  shape: number[]
  elements: number
  byteSize: number
}

export interface TensorMetaPair {
  key: string
  value: string
}

export interface TensorInspectResult {
  format: string
  fileSize: number
  tensorCount: number
  totalParams: number
  truncated: boolean
  metadata: TensorMetaPair[]
  tensors: TensorEntry[]
}

export async function inspectTensorFile(params: {
  repoUrl?: string
  filePath?: string
  path?: string
}): Promise<TensorInspectResult> {
  return rpc<TensorInspectResult>("files.inspectTensor", params)
}

export interface HexInspectResult {
  fileSize: number
  offset: number
  bytes: number[]
  magicLabel: string | null
}

export async function inspectHexFile(params: {
  repoUrl?: string
  filePath?: string
  path?: string
  offset?: number
  length?: number
}): Promise<HexInspectResult> {
  return rpc<HexInspectResult>("files.inspectHex", params)
}

export async function readBinaryFileBase64(params: {
  repoUrl?: string
  filePath?: string
  path?: string
}): Promise<string> {
  return rpc<string>("files.readBinaryBase64", params)
}

export type WorkspaceSearchMode = "all" | "files" | "content"

export interface FileSearchHit {
  path: string
  name: string
  dir: string
  score: number
}

export interface ContentSearchHit {
  path: string
  name: string
  dir: string
  line: number
  column: number
  before: string
  matched: string
  after: string
}

export interface WorkspaceSearchResult {
  folders?: FileSearchHit[]
  files: FileSearchHit[]
  content: ContentSearchHit[]
  scannedFiles: number
  truncated: boolean
  elapsedMs: number
}

export async function searchWorkspace(params: {
  repoUrl?: string
  rootPath?: string
  query: string
  mode?: WorkspaceSearchMode
  maxFiles?: number
  maxContent?: number
  caseSensitive?: boolean
}): Promise<WorkspaceSearchResult> {
  return rpc<WorkspaceSearchResult>("files.search", params)
}

export interface ProjectStatusResult {
  exists: boolean
  isLocal: boolean
  resolvedPath: string | null
  stale: boolean
  reason: string | null
  changedFiles: number
  dirtyCount: number
  headCommit: string | null
  branch?: string | null
  analyzedAt: string
  /** Which tier decided this verdict (see `check_project_status_impl`). */
  staleCheck?: "fallback" | "cached" | "head_changed" | "status_changed" | "files_changed" | "clean"
}

export async function checkProjectStatus(projectId: string): Promise<ProjectStatusResult | null> {
  return rpc<ProjectStatusResult>("projects.checkStatus", { projectId }).catch(
    emptyWhenBackendUnavailable<ProjectStatusResult | null>(null)
  )
}

/** Where new copies of GitHub repositories are saved. */
export interface RepoFolder {
  path: string
  isDefault: boolean
}

export async function repoFolder(): Promise<RepoFolder> {
  return rpc("github.folder", {})
}

/** Null goes back to the app's own folder. */
export async function setRepoFolder(path: string | null): Promise<RepoFolder> {
  return rpc("github.setFolder", { path })
}

/** The newest commit of a GitHub project, or null when the city already shows it or GitHub does not answer. */
export async function newerCommit(projectId: string): Promise<string | null> {
  return rpc<string | null>("projects.newerCommit", { projectId })
}

export async function setAutoRefreshProject(
  projectId: string,
  enabled: boolean
): Promise<{ enabled: boolean }> {
  return rpc<{ enabled: boolean }>("project.setAutoRefresh", { projectId, enabled })
}

/** Event name emitted by the Rust `ProjectWatcher` once a burst settles. */
export const AUTO_REFRESH_EVENT = "project:auto-refresh"

export interface AutoRefreshPayload {
  projectId: string
}

/** Subscribe to auto-refresh events; resolves to the unlisten function. */
export async function listenAutoRefresh(
  cb: (payload: AutoRefreshPayload) => void
): Promise<() => void> {
  const { listen } = await import("@tauri-apps/api/event")
  const unlisten = await listen<AutoRefreshPayload>(AUTO_REFRESH_EVENT, (event) =>
    cb(event.payload)
  )
  return unlisten
}

export async function updateProjectPath(
  projectId: string,
  repoUrl: string,
): Promise<ProjectRecord> {
  return rpc<ProjectRecord>("projects.updatePath", { projectId, repoUrl })
}

export async function pickFolderDialog(): Promise<string | null> {
  return rpc<string | null>("files.pickFolderDialog").catch(
    emptyWhenBackendUnavailable<string | null>(null)
  )
}

// ── OpenUI Assistant (Gateway proxy + SQLite threads) ──

export interface OpenUiModelOption {
  id: string
  label: string
  provider: string
}

export interface OpenUiStatus {
  configured: boolean
  provider: "demo" | "direct" | "gateway" | "router"
  baseUrl: string
  model: string
  /** The provider behind "router", when one was chosen. */
  router: string | null
  hasRouterKey: boolean
  /** Every provider "router" can reach. */
  routers: { id: string; label: string; group: string }[]
  hasGatewayKey: boolean
  hasDirectKey: boolean
  keySource: "keychain" | "env" | "none"
  defaultModel: string
  models: OpenUiModelOption[]
}

export interface OpenUiThreadRecord {
  id: string
  projectId: string
  title: string
  createdAt: string
  updatedAt: string
}

export async function getOpenUiStatus(): Promise<OpenUiStatus> {
  return rpc<OpenUiStatus>("openui.status").catch(
    emptyWhenBackendUnavailable<OpenUiStatus>({
      configured: false,
      provider: "direct",
      baseUrl: "http://127.0.0.1:8080/v1",
      model: "qwen2.5-coder",
      router: null,
      hasRouterKey: false,
      routers: [],
      hasGatewayKey: false,
      hasDirectKey: false,
      keySource: "none",
      defaultModel: "openai/gpt-5",
      models: [
        { id: "openai/gpt-5", label: "GPT-5", provider: "OpenAI" },
        { id: "anthropic/claude-sonnet-4-5", label: "Claude Sonnet 4.5", provider: "Anthropic" },
      ],
    })
  )
}

export async function setOpenUiConfig(params: {
  provider: "demo" | "direct" | "gateway" | "router"
  router?: string
  baseUrl?: string
  model?: string
  apiKey?: string
}): Promise<{ ok: boolean }> {
  return rpc<{ ok: boolean }>("openui.setConfig", params)
}

/** The models at an address, or those of a provider behind "router". */
export async function discoverOpenUiModels(
  from: { baseUrl: string } | { router: string },
  apiKey?: string
): Promise<{ models: string[] }> {
  return rpc<{ models: string[] }>("openui.discoverModels", { ...from, apiKey })
}

export async function clearOpenUiApiKey(router?: string): Promise<{ configured: boolean; keySource: string }> {
  return rpc<{ configured: boolean; keySource: string }>("openui.clearKey", { router })
}

export async function listOpenUiThreads(projectId: string): Promise<OpenUiThreadRecord[]> {
  return rpc<OpenUiThreadRecord[]>("openui.threads.list", { projectId }).catch(
    emptyWhenBackendUnavailable([])
  )
}

export async function createOpenUiThread(projectId: string, title: string): Promise<OpenUiThreadRecord> {
  return rpc<OpenUiThreadRecord>("openui.threads.create", { projectId, title })
}

export async function deleteOpenUiThread(threadId: string): Promise<void> {
  await rpc<null>("openui.threads.delete", { threadId })
}

export async function getOpenUiMessages(threadId: string): Promise<unknown[]> {
  return rpc<unknown[]>("openui.threads.messages", { threadId }).catch(
    emptyWhenBackendUnavailable([])
  )
}

export async function startOpenUiChat(params: {
  requestId: string
  projectId: string
  threadId: string
  model: string
  userMessage: unknown
  assistantName?: string
}): Promise<{ started: boolean }> {
  return rpc<{ started: boolean }>("openui.chat", params)
}

export async function cancelOpenUiChat(requestId: string): Promise<{ cancelled: boolean }> {
  return rpc<{ cancelled: boolean }>("openui.cancel", { requestId }).catch(
    emptyWhenBackendUnavailable({ cancelled: false })
  )
}


export interface OpenUiTraceEvent {
  seq: number
  tsMs: number
  requestId: string
  kind: "turn_start" | "round" | "tool" | "turn_end" | "error"
  name: string
  durMs: number | null
  detail: Record<string, unknown>
}

export async function getOpenUiTrace(): Promise<OpenUiTraceEvent[]> {
  return rpc<OpenUiTraceEvent[]>("openui.trace", {}).catch(emptyWhenBackendUnavailable([] as OpenUiTraceEvent[]))
}

export async function clearOpenUiTrace(): Promise<void> {
  await rpc("openui.trace.clear", {}).catch(emptyWhenBackendUnavailable(undefined))
}
