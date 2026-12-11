/**
 * Desktop backend client.
 *
 * The frontend speaks JSON-RPC 2.0 to Rust through a single Tauri bridge
 * command (`rpc`). Tauri only transports the request; Rust owns the method
 * router and analysis contract.
 */
import { recolorSnapshot } from "@/lib/district-colors"
import { invoke } from "@tauri-apps/api/core"
import type { CitySnapshot, LayoutMode } from "@/lib/types/city"

export function isTauri(): boolean {
  if (typeof window === "undefined") return false
  return !!(window as any).__TAURI_INTERNALS__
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
    throw new Error(`${response.error.message} (${response.error.code})`)
  }

  return response.result as T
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

export interface CommitSummary {
  sha: string
  message: string
  author: string
  date: string
  files: string[]
}

// ── Analysis ──

export async function enqueueAnalysis(
  input: string,
  options?: { githubToken?: string }
): Promise<{ projectId: string }> {
  const result = await rpc<AnalyzeResult>("analysis.enqueue", {
    input,
    visibility: "PRIVATE",
    githubToken: options?.githubToken ?? null,
  })

  if (!result.success) {
    throw new Error(result.error ?? "Failed to queue analysis")
  }

  return {
    projectId: result.project_id!,
  }
}

export async function refreshAnalysis(projectId: string): Promise<{ projectId: string }> {
  const result = await rpc<AnalyzeResult>("analysis.refresh", {
    projectId,
  })

  if (!result.success) {
    throw new Error(result.error ?? "Failed to queue refresh")
  }

  return {
    projectId: result.project_id!,
  }
}

export async function recomputeSnapshot(
  snapshot: CitySnapshot,
  hiddenPaths: string[],
  hiddenExtensions: string[],
  layoutMode: LayoutMode
): Promise<CitySnapshot> {
  return rpc<CitySnapshot>("analysis.recomputeSnapshot", {
    snapshot,
    hiddenPaths,
    hiddenExtensions,
    layoutMode,
  })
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

export interface AgentSession {
  /** Dynamic profile ID: "claude", "codex", "opencode", "antigravity", "gemini-cli", or drop-folder ID. */
  agent: string
  id: string
  parentSessionId?: string | null
  /** The session's log changed in the last two minutes. */
  active: boolean
  idleSeconds: number
  currentFile: string | null
  /** Rolled-up unique files (newest first) for Files / Uncommitted views. */
  files: AgentFile[]
  /** Chronological ordered trail events (oldest first) for Trail & 3D/2D arcs. */
  events: AgentEvent[]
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

export async function renameLocalPath(path: string, newName: string): Promise<string> {
  return rpc<string>("files.renameLocal", { path, newName })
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

export async function getProjectSnapshot(projectId: string): Promise<Record<string, unknown> | null> {
  return rpc<Record<string, unknown> | null>("projects.getSnapshot", { projectId })
    .then(recolorSnapshot)
    .catch(emptyWhenBackendUnavailable(null))
}

export async function deleteProject(id: string): Promise<void> {
  await rpc<null>("projects.delete", { id })
}

export async function cancelProject(id: string): Promise<void> {
  await rpc<null>("projects.cancel", { id })
}

// ── Git ──

export async function getCommits(repoUrl: string, page: number): Promise<CommitSummary[]> {
  return rpc<CommitSummary[]>("git.getCommits", { repoUrl, page })
}

export async function getCommitFiles(repoUrl: string, sha: string): Promise<string[]> {
  return rpc<string[]>("git.getCommitFiles", { repoUrl, sha })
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


export async function logoutGithub(): Promise<void> {
  await rpc<null>("github.logout")
}

// ── Security ──

export type Severity = "ERROR" | "WARNING" | "INFO"

export interface SecurityFinding {
  id: string
  scan_id: string
  project_id: string
  severity: Severity
  rule_id: string
  file_path: string
  start_line: number
  end_line: number
  message: string
  snippet: string | null
}

export interface SecurityScanRecord {
  id: string
  project_id: string
  status: "PENDING" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELLED"
  ruleset: string
  total_findings: number
  error: string | null
  started_at: string
  finished_at: string | null
}

export interface SecurityScanResult {
  scan: SecurityScanRecord
  findings: SecurityFinding[]
}

export async function startSecurityScan(
  projectId: string,
  projectRoot: string
): Promise<{ scanId: string }> {
  return rpc<{ scanId: string }>("security.scan", { projectId, projectRoot })
}

export async function getSecurityScan(projectId: string): Promise<SecurityScanResult | null> {
  return rpc<SecurityScanResult | null>("security.get", { projectId }).catch(
    emptyWhenBackendUnavailable(null)
  )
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

export interface SqliteTableInfo {
  name: string
  kind: string
  rowCount: number
  sql: string | null
}

export interface SqliteInspectResult {
  fileSize: number
  tables: SqliteTableInfo[]
  activeTable: string | null
  columns: string[]
  rows: unknown[][]
  totalRows: number
}

export async function inspectSqliteFile(params: {
  repoUrl?: string
  filePath?: string
  path?: string
  table?: string
  limit?: number
  offset?: number
}): Promise<SqliteInspectResult> {
  return rpc<SqliteInspectResult>("files.inspectSqlite", params)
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
}

export async function checkProjectStatus(projectId: string): Promise<ProjectStatusResult | null> {
  return rpc<ProjectStatusResult>("projects.checkStatus", { projectId }).catch(
    emptyWhenBackendUnavailable<ProjectStatusResult | null>(null)
  )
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
  provider: "demo" | "direct" | "gateway"
  baseUrl: string
  model: string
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
  provider: "demo" | "direct" | "gateway"
  baseUrl?: string
  model?: string
  apiKey?: string
}): Promise<{ ok: boolean }> {
  return rpc<{ ok: boolean }>("openui.setConfig", params)
}

export async function discoverOpenUiModels(
  baseUrl: string,
  apiKey?: string
): Promise<{ models: string[] }> {
  return rpc<{ models: string[] }>("openui.discoverModels", { baseUrl, apiKey })
}

export async function setOpenUiApiKey(apiKey: string): Promise<{ configured: boolean; keySource: string }> {
  return rpc<{ configured: boolean; keySource: string }>("openui.setKey", { apiKey })
}

export async function clearOpenUiApiKey(): Promise<{ configured: boolean; keySource: string }> {
  return rpc<{ configured: boolean; keySource: string }>("openui.clearKey")
}

export async function listOpenUiThreads(projectId: string): Promise<OpenUiThreadRecord[]> {
  return rpc<OpenUiThreadRecord[]>("openui.threads.list", { projectId }).catch(
    emptyWhenBackendUnavailable([])
  )
}

export async function createOpenUiThread(projectId: string, title: string): Promise<OpenUiThreadRecord> {
  return rpc<OpenUiThreadRecord>("openui.threads.create", { projectId, title })
}

export async function updateOpenUiThread(threadId: string, title: string): Promise<OpenUiThreadRecord> {
  return rpc<OpenUiThreadRecord>("openui.threads.update", { threadId, title })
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
