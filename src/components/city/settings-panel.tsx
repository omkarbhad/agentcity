"use client"

import { useCallback, useEffect, useMemo, useState, startTransition } from "react"
import { open as openFileDialog } from "@tauri-apps/plugin-dialog"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@codecity/ui/components/dialog"
import { Chip, type ChipColor } from "@/components/base/badges/chip"
import { Counter } from "@/components/base/badges/counter"
import { StatusDot } from "@/components/base/badges/status-dot"
import { Button } from "@/components/base/buttons/button"
import { Input } from "@/components/base/input/input"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/base/segmented-control/segmented-control"
import { SpinnerGlyph } from "@/components/base/spinner/spinner"
import { Switch } from "@/components/base/switch/switch"
import { SwitchCard } from "@/components/base/switch/switch-card"
import { AssistantMascot } from "@/components/logo"
import { AppIcon } from "@/components/ui/app-icon"
import {
  CheckIcon,
  CircleAlertIcon,
  CodeXmlIcon,
  CopyIcon,
  EyeIcon,
  EyeOffIcon,
  FolderOpenIcon,
  FolderTreeIcon,
  PaletteIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  RobotIcon,
  TerminalIcon,
  Trash2Icon,
} from "@/components/ui/icons"
import {
  APPEARANCES,
  FILE_ICON_THEMES,
  ISLAND_LAYOUTS,
  MONO_FONTS,
  TERRAIN_STYLES,
  UI_FONTS,
  useSettings,
  type Appearance,
  type IslandLayout,
} from "@/lib/settings"
import {
  clearOpenUiApiKey,
  discoverOpenUiModels,
  getAgentHookSnippet,
  getOpenUiStatus,
  isTauri,
  setOpenUiConfig,
  testAgentProfile,
  type AgentEventKind,
  type AgentHookSnippet,
  type AgentProfile,
  type DiscoveredAgent,
  type IngestServerStatus,
  type OpenUiStatus,
  type TestProfileResult,
} from "@/lib/tauri"
import { DISTRICT_PALETTE as P } from "@/lib/theme"
import { cx } from "@/utils/cx"
import { DiagnosticsSettings } from "./diagnostics-settings"
import { FileIcon } from "./file-icons"
import { useCityStore } from "./use-city-store"
import {
  AGENTS,
  resolveAgentMeta,
  useAgentProfiles,
  useDiscoveredAgents,
  useIngestServer,
} from "./use-agent-activity"

const SETTINGS_TABS = ["appearance", "explorer", "agents", "ai", "diagnostics"] as const
type SettingsTab = (typeof SETTINGS_TABS)[number]

interface ProviderPreset {
  id: string
  label: string
  badge: string
  provider: "demo" | "direct" | "gateway"
  baseUrl?: string
  model?: string
  keyPlaceholder?: string
  needsKey: boolean
  hint: string
}

const PRESETS: ProviderPreset[] = [
  {
    id: "hermes",
    label: "Hermes Agent",
    badge: "Local",
    provider: "direct",
    baseUrl: "http://127.0.0.1:8642/v1",
    model: "hermes-agent",
    keyPlaceholder: "Optional Hermes bearer token",
    needsKey: false,
    hint: "Connects to your local Hermes Gateway (127.0.0.1:8642) for interactive codebase analysis.",
  },
  {
    id: "qwen-talos",
    label: "Qwen (Talos)",
    badge: "Cloud",
    provider: "direct",
    baseUrl: "https://token-plan.maas.qwencloudapi.com/compatible-mode/v1",
    model: "qwen3.8-flash",
    keyPlaceholder: "Optional (read from ~/.hermes/config.yaml)",
    needsKey: false,
    hint: "Qwen cloud endpoint. Reads your key automatically from ~/.hermes/config.yaml.",
  },
  {
    id: "demo",
    label: "Built-in Demo",
    badge: "Offline",
    provider: "demo",
    needsKey: false,
    hint: "Instant offline mode: queries your real project snapshot in Rust with zero API calls.",
  },
  {
    id: "qwen-local",
    label: "Local OpenAI",
    badge: "Local",
    provider: "direct",
    baseUrl: "http://127.0.0.1:8080/v1",
    model: "qwen2.5-coder",
    keyPlaceholder: "Optional (not needed for local)",
    needsKey: false,
    hint: "Works with llama-server (:8080), LM Studio (:1234), or Ollama (:11434).",
  },
  {
    id: "gemini",
    label: "Gemini",
    badge: "API Key",
    provider: "direct",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    model: "gemini-2.5-flash",
    keyPlaceholder: "Paste GEMINI_API_KEY…",
    needsKey: true,
    hint: "Direct Google Gemini OpenAI-compatible API. Key stored in OS keychain.",
  },
  {
    id: "gateway",
    label: "OpenUI Gateway",
    badge: "BYOK",
    provider: "gateway",
    keyPlaceholder: "Paste THESYS_API_KEY…",
    needsKey: true,
    hint: "Routes through api.thesys.dev with live UI Autofix and 15+ providers.",
  },
]

const SAMPLES: { name: string; folder?: boolean; color?: string }[] = [
  { name: "src", folder: true },
  { name: "index.tsx", color: P[0] },
  { name: "main.rs", color: P[4] },
  { name: "app.py", color: P[1] },
  { name: "package.json", color: P[3] },
  { name: "README.md", color: P[2] },
  { name: "Dockerfile", color: P[5] },
]

function SectionHeader({ title, description }: { title: string; description?: string }) {
  return (
    <div className="mb-3">
      <h3 className="text-[13px] font-semibold tracking-[-0.01em] text-text-primary">{title}</h3>
      {description ? <p className="mt-0.5 text-[11.5px] text-text-tertiary">{description}</p> : null}
    </div>
  )
}

function CodyAiSettings() {
  const desktop = isTauri()
  const [status, setStatus] = useState<OpenUiStatus | null>(null)
  const [presetId, setPresetId] = useState("hermes")
  const [baseUrlInput, setBaseUrlInput] = useState("http://127.0.0.1:8642/v1")
  const [modelInput, setModelInput] = useState("hermes-agent")
  const [apiKeyInput, setApiKeyInput] = useState("")
  const [discoveredModels, setDiscoveredModels] = useState<string[]>([])
  const [discovering, setDiscovering] = useState(false)
  const [saving, setSaving] = useState(false)
  const [savedFlash, setSavedFlash] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const syncFromStatus = useCallback((s: OpenUiStatus) => {
    setStatus(s)
    if (s.provider === "demo") setPresetId("demo")
    else if (s.provider === "gateway") setPresetId("gateway")
    else if (s.baseUrl.includes("127.0.0.1:8642")) setPresetId("hermes")
    else if (s.baseUrl.includes("qwencloudapi")) setPresetId("qwen-talos")
    else if (s.baseUrl.includes("generativelanguage.googleapis")) setPresetId("gemini")
    else setPresetId("qwen-local")

    if (s.baseUrl) setBaseUrlInput(s.baseUrl)
    if (s.model) setModelInput(s.model)
  }, [])

  useEffect(() => {
    if (!desktop) return
    void getOpenUiStatus()
      .then(syncFromStatus)
      .catch(() => {})
  }, [desktop, syncFromStatus])

  const activePreset = PRESETS.find((p) => p.id === presetId) ?? PRESETS[0]

  const selectPreset = (preset: ProviderPreset) => {
    setPresetId(preset.id)
    setError(null)
    setDiscoveredModels([])
    if (preset.baseUrl) setBaseUrlInput(preset.baseUrl)
    if (preset.model) setModelInput(preset.model)
  }

  const handleDiscover = async () => {
    setDiscovering(true)
    setError(null)
    try {
      const { models } = await discoverOpenUiModels(baseUrlInput.trim(), apiKeyInput.trim() || undefined)
      setDiscoveredModels(models)
      if (models.length > 0 && !models.includes(modelInput.trim())) {
        setModelInput(models[0])
      }
      if (models.length === 0) {
        setError("Endpoint responded, but returned no models.")
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setDiscovering(false)
    }
  }

  const handleSave = async () => {
    setSaving(true)
    setError(null)
    try {
      await setOpenUiConfig({
        provider: activePreset.provider,
        baseUrl: activePreset.provider === "direct" ? baseUrlInput.trim() : undefined,
        model: activePreset.provider !== "demo" ? modelInput.trim() : undefined,
        apiKey: apiKeyInput.trim() || undefined,
      })
      const next = await getOpenUiStatus()
      syncFromStatus(next)
      setApiKeyInput("")
      setSavedFlash(true)
      window.setTimeout(() => setSavedFlash(false), 1800)
      window.dispatchEvent(new CustomEvent("codecity:ai-config-changed"))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  const handleClearKey = async () => {
    setSaving(true)
    setError(null)
    try {
      await clearOpenUiApiKey()
      const next = await getOpenUiStatus()
      syncFromStatus(next)
      window.dispatchEvent(new CustomEvent("codecity:ai-config-changed"))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  if (!desktop) {
    return (
      <div className="rounded-2xl border border-separator-border bg-background-secondary-default/50 p-4 text-[12.5px] text-text-secondary">
        Cody AI provider settings are available in the native Agentcity desktop app so your endpoints and keys stay local.
      </div>
    )
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-3 rounded-2xl border border-separator-border bg-background-secondary-default/40 px-3.5 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <AssistantMascot className="size-7" />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-[13px] font-semibold text-text-primary">Cody</span>
              <Chip variant="caption" color="neutral" className="gap-1.5 py-0 text-[10.5px]">
                <StatusDot color={status?.configured ? "green" : "yellow"} halo={false} />
                {status?.configured
                  ? status.provider === "demo"
                    ? "Offline Demo"
                    : status.model || "Connected"
                  : "Not configured"}
              </Chip>
            </div>
            <p className="mt-0.5 truncate font-mono text-[11px] text-text-tertiary">
              {status?.provider === "demo"
                ? "Local Rust snapshot demo"
                : status?.baseUrl || "Select a provider below"}
            </p>
          </div>
        </div>
      </div>

      <section>
        <SectionHeader
          title="Provider"
          description="Pick a local agent, OpenAI-compatible server, cloud API, or offline demo."
        />
        <div className="grid grid-cols-2 gap-1.5">
          {PRESETS.map((preset) => {
            const active = preset.id === presetId
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => selectPreset(preset)}
                className={cx(
                  "flex cursor-pointer flex-col gap-1 rounded-xl border px-3 py-2 text-left transition-colors",
                  active
                    ? "border-primary/60 bg-background-secondary-default text-text-primary"
                    : "border-separator-border bg-transparent text-text-secondary hover:border-border-button-default hover:bg-background-secondary-default/50",
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-[12px] font-medium text-text-primary">{preset.label}</span>
                  <span className="shrink-0 rounded-md bg-background-tertiary-default px-1.5 py-px text-[10px] font-medium text-text-tertiary">
                    {preset.badge}
                  </span>
                </div>
              </button>
            )
          })}
        </div>
        <p className="mt-2 text-[11.5px] leading-relaxed text-text-tertiary">{activePreset.hint}</p>
      </section>

      {activePreset.provider !== "demo" && (
        <section className="space-y-3">
          {activePreset.provider === "direct" && (
            <Input
              label="Endpoint URL"
              size="small"
              value={baseUrlInput}
              onChange={setBaseUrlInput}
              placeholder="http://127.0.0.1:8642/v1"
              inputClassName="font-mono text-[12px]"
            />
          )}

          <div className="flex items-end gap-2">
            <Input
              label="Model"
              size="small"
              value={modelInput}
              onChange={setModelInput}
              placeholder={activePreset.model ?? "gpt-4o-mini"}
              inputClassName="font-mono text-[12px]"
              className="min-w-0 flex-1"
            />
            {activePreset.provider === "direct" && (
              <Button
                type="button"
                variant="secondary"
                size="small"
                disabled={discovering || !baseUrlInput.trim()}
                onClick={() => void handleDiscover()}
                className="shrink-0"
              >
                {discovering ? <SpinnerGlyph size="xs" /> : <AppIcon icon={RefreshCwIcon} className="size-3.5" />}
                Fetch
              </Button>
            )}
          </div>

          {discoveredModels.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {discoveredModels.slice(0, 10).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setModelInput(m)}
                  className={cx(
                    "cursor-pointer rounded-md border px-2 py-0.5 font-mono text-[11px] transition-colors",
                    modelInput === m
                      ? "border-primary/60 bg-primary/10 text-text-primary"
                      : "border-separator-border bg-background-secondary-default/60 text-text-secondary hover:text-text-primary",
                  )}
                >
                  {m}
                </button>
              ))}
            </div>
          )}

          <Input
            label="API Key"
            type="password"
            size="small"
            value={apiKeyInput}
            onChange={setApiKeyInput}
            placeholder={
              status?.configured && status.provider !== "demo"
                ? "Leave blank to keep saved key"
                : activePreset.keyPlaceholder ?? "Optional API key"
            }
            inputClassName="font-mono text-[12px]"
          />
        </section>
      )}

      {error && (
        <p className="rounded-xl border border-(--sev-high)/30 bg-(--sev-high)/10 px-3 py-2 text-[12px] text-(--sev-high)">
          {error}
        </p>
      )}

      <div className="flex items-center justify-between gap-2 border-t border-separator-border pt-3">
        <div>
          {status?.configured && status.provider !== "demo" && (
            <Button
              type="button"
              variant="quiet"
              size="small"
              disabled={saving}
              onClick={() => void handleClearKey()}
              className="text-text-destructive hover:text-text-destructive"
            >
              Remove saved key
            </Button>
          )}
        </div>
        <Button
          type="button"
          variant="primary"
          size="small"
          disabled={saving}
          onClick={() => void handleSave()}
        >
          {saving ? (
            <SpinnerGlyph size="xs" className="text-white" />
          ) : savedFlash ? (
            <AppIcon icon={CheckIcon} className="size-3.5" />
          ) : null}
          {saving ? "Saving…" : savedFlash ? "Saved" : "Save model settings"}
        </Button>
      </div>
    </div>
  )
}

const DEFAULT_DROP_FOLDER_PATH = "~/.agentcity/trails/<agent-id>/<session-id>.jsonl"

const AGENT_COLOR_SWATCHES = [
  "#e0875f",
  "#4fc3a1",
  "#38bdf8",
  "#a78bfa",
  "#f59e0b",
  "#ec4899",
  "#22c55e",
  "#f43f5e",
  "#14b8a6",
  "#6366f1",
] as const

type CustomSourceKind = "jsonl" | "regex" | "sqlite" | "hook" | "otlp" | "dropfolder"

const CUSTOM_SOURCE_KINDS: { id: CustomSourceKind; label: string; badge: string }[] = [
  { id: "jsonl", label: "JSONL", badge: "JSONL" },
  { id: "regex", label: "Regex", badge: "Regex" },
  { id: "sqlite", label: "SQLite", badge: "SQLite" },
  { id: "hook", label: "Hook", badge: "Hook" },
  { id: "otlp", label: "OTLP", badge: "OTLP" },
  { id: "dropfolder", label: "Drop", badge: "Drop folder" },
]

const SOURCE_KIND_CHIP_COLOR: Record<AgentProfile["sourceKind"], ChipColor> = {
  builtin: "neutral",
  jsonl: "blue",
  regex: "purple",
  sqlite: "orange",
  hook: "lime",
  otlp: "yellow",
  dropfolder: "cyan",
}

const EVENT_KIND_CHIP_COLOR: Record<AgentEventKind, ChipColor> = {
  read: "cyan",
  edit: "orange",
  create: "lime",
  delete: "rose",
  search: "blue",
  command: "purple",
  subagent: "yellow",
  error: "rose",
}

type HookQuickTarget = "claude" | "codex" | "cursor" | "otlp" | "curl"

const HOOK_QUICK_TARGETS: { id: HookQuickTarget; label: string }[] = [
  { id: "claude", label: "Claude Code" },
  { id: "codex", label: "Codex" },
  { id: "cursor", label: "Cursor" },
  { id: "otlp", label: "OTLP" },
  { id: "curl", label: "curl" },
]

function slugifyAgentId(name: string): string {
  const cleaned = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
  return cleaned ? `custom-${cleaned}` : "custom-agent"
}

function readConfigStr(config: Record<string, unknown> | undefined, key: string): string {
  const value = config?.[key]
  return typeof value === "string" ? value : ""
}

function useCopyFeedback() {
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const copy = useCallback((key: string, value: string) => {
    if (!value) return
    void navigator.clipboard.writeText(value).then(() => {
      setCopiedKey(key)
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev))
      }, 1600)
    })
  }, [])
  return { copiedKey, copy }
}

function buildFallbackHookSnippet(
  target: string,
  ingestStatus: IngestServerStatus | null
): AgentHookSnippet {
  const port = ingestStatus?.port ?? 4319
  const token = ingestStatus?.token || "<YOUR_INGEST_TOKEN>"
  const dropRoot = ingestStatus?.dropFolderPath || "~/.agentcity/trails"

  if (target === "otlp") {
    return {
      agentId: "otlp",
      title: "OpenTelemetry (OTLP/HTTP)",
      format: "sh",
      snippet: [
        `export OTEL_EXPORTER_OTLP_ENDPOINT="http://127.0.0.1:${port}"`,
        `export OTEL_EXPORTER_OTLP_PROTOCOL="http/json"`,
        `export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer ${token}"`,
      ].join("\n"),
    }
  }
  if (target === "curl") {
    return {
      agentId: "curl",
      title: "Direct Loopback HTTP Event",
      format: "sh",
      snippet: [
        `curl -X POST "http://127.0.0.1:${port}/v1/agent-events" \\`,
        `  -H "Authorization: Bearer ${token}" \\`,
        `  -H "Content-Type: application/json" \\`,
        `  -d '{"agentId":"custom-script","sessionId":"s1","cwd":"/path/to/repo","kind":"edit","toolName":"Edit","filePath":"src/index.ts"}'`,
      ].join("\n"),
    }
  }
  return {
    agentId: target,
    title: `${resolveAgentMeta(target).name} Hook`,
    format: "json",
    snippet: JSON.stringify(
      {
        hooks: {
          PostToolUse: [
            {
              matcher: "*",
              command: `codecity-cli hook --agent ${target} --url http://127.0.0.1:${port}`,
            },
          ],
        },
      },
      null,
      2
    ),
    targetPath: target === "dropfolder" ? `${dropRoot}/${target}/<session-id>.jsonl` : null,
  }
}

interface CustomAgentDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  editingProfile: AgentProfile | null
  repoUrl: string
  ingestStatus: IngestServerStatus | null
  onSave: (profile: AgentProfile) => Promise<AgentProfile>
  isSaving: boolean
}

function CustomAgentDialog({
  open,
  onOpenChange,
  editingProfile,
  repoUrl,
  ingestStatus,
  onSave,
  isSaving,
}: CustomAgentDialogProps) {
  const desktop = isTauri()
  const { copiedKey, copy } = useCopyFeedback()

  const [name, setName] = useState("")
  const [color, setColor] = useState<string>(AGENT_COLOR_SWATCHES[0])
  const [sourceKind, setSourceKind] = useState<CustomSourceKind>("jsonl")

  // Shared path / glob for jsonl / regex / sqlite
  const [pathInput, setPathInput] = useState("")

  // JSONL pointers
  const [tsPath, setTsPath] = useState("/timestamp")
  const [sessionIdPath, setSessionIdPath] = useState("/session_id")
  const [cwdPath, setCwdPath] = useState("/cwd")
  const [toolNamePath, setToolNamePath] = useState("/tool")
  const [filePathPtr, setFilePathPtr] = useState("/path")

  // Regex pattern
  const [regexPattern, setRegexPattern] = useState(
    "^(?P<ts>\\S+)\\s+\\[(?P<action>\\w+)\\]\\s+(?P<path>\\S+)"
  )

  // SQLite query
  const [sqliteQuery, setSqliteQuery] = useState(
    "SELECT ts_ms, session_id, kind, file_path, tool_name, summary FROM events ORDER BY ts_ms ASC"
  )

  // Live sample tester state
  const [samplePath, setSamplePath] = useState("")
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<TestProfileResult | null>(null)
  const [testError, setTestError] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setTestResult(null)
    setTestError(null)
    setSaveError(null)

    if (editingProfile) {
      const cfg = editingProfile.config ?? {}
      const kind: CustomSourceKind =
        editingProfile.sourceKind === "builtin" ? "jsonl" : editingProfile.sourceKind
      setName(editingProfile.name)
      setColor(editingProfile.color || AGENT_COLOR_SWATCHES[0])
      setSourceKind(kind)
      const p = readConfigStr(cfg, "path")
      setPathInput(p)
      setSamplePath(p && !p.includes("*") ? p : "")
      setTsPath(readConfigStr(cfg, "tsPath") || "/timestamp")
      setSessionIdPath(readConfigStr(cfg, "sessionIdPath") || "/session_id")
      setCwdPath(readConfigStr(cfg, "cwdPath") || "/cwd")
      setToolNamePath(readConfigStr(cfg, "toolNamePath") || "/tool")
      setFilePathPtr(readConfigStr(cfg, "filePathPtr") || "/path")
      setRegexPattern(
        readConfigStr(cfg, "pattern") ||
          "^(?P<ts>\\S+)\\s+\\[(?P<action>\\w+)\\]\\s+(?P<path>\\S+)"
      )
      setSqliteQuery(
        readConfigStr(cfg, "query") ||
          "SELECT ts_ms, session_id, kind, file_path, tool_name, summary FROM events ORDER BY ts_ms ASC"
      )
    } else {
      setName("")
      setColor(AGENT_COLOR_SWATCHES[2])
      setSourceKind("jsonl")
      setPathInput("")
      setSamplePath("")
      setTsPath("/timestamp")
      setSessionIdPath("/session_id")
      setCwdPath("/cwd")
      setToolNamePath("/tool")
      setFilePathPtr("/path")
      setRegexPattern("^(?P<ts>\\S+)\\s+\\[(?P<action>\\w+)\\]\\s+(?P<path>\\S+)")
      setSqliteQuery(
        "SELECT ts_ms, session_id, kind, file_path, tool_name, summary FROM events ORDER BY ts_ms ASC"
      )
    }
  }, [open, editingProfile])

  const profileId = editingProfile ? editingProfile.id : slugifyAgentId(name)
  const isFileParserKind =
    sourceKind === "jsonl" || sourceKind === "regex" || sourceKind === "sqlite"

  const buildDraftProfile = useCallback((): AgentProfile => {
    let config: Record<string, unknown> = {}
    if (sourceKind === "jsonl") {
      config = {
        path: pathInput.trim(),
        ...(tsPath.trim() ? { tsPath: tsPath.trim() } : {}),
        ...(sessionIdPath.trim() ? { sessionIdPath: sessionIdPath.trim() } : {}),
        ...(cwdPath.trim() ? { cwdPath: cwdPath.trim() } : {}),
        ...(toolNamePath.trim() ? { toolNamePath: toolNamePath.trim() } : {}),
        ...(filePathPtr.trim() ? { filePathPtr: filePathPtr.trim() } : {}),
      }
    } else if (sourceKind === "regex") {
      config = {
        path: pathInput.trim(),
        pattern: regexPattern.trim(),
      }
    } else if (sourceKind === "sqlite") {
      config = {
        path: pathInput.trim(),
        query: sqliteQuery.trim(),
      }
    }
    return {
      id: profileId,
      name: name.trim() || "Custom Agent",
      color,
      icon: editingProfile?.icon || "robot",
      builtin: false,
      enabled: editingProfile ? editingProfile.enabled : true,
      sourceKind,
      config,
    }
  }, [
    color,
    cwdPath,
    editingProfile,
    filePathPtr,
    name,
    pathInput,
    profileId,
    regexPattern,
    sessionIdPath,
    sourceKind,
    sqliteQuery,
    toolNamePath,
    tsPath,
  ])

  const handleBrowsePath = async (target: "source" | "sample") => {
    if (!desktop) return
    try {
      const selected = await openFileDialog({
        multiple: false,
        directory: false,
        title:
          target === "sample"
            ? "Choose a sample transcript or database file"
            : sourceKind === "sqlite"
              ? "Choose a SQLite database file"
              : "Choose a log or transcript file",
        filters:
          sourceKind === "sqlite"
            ? [{ name: "SQLite databases", extensions: ["db", "sqlite", "sqlite3", "vscdb"] }]
            : undefined,
      })
      const chosen = typeof selected === "string" ? selected : Array.isArray(selected) ? selected[0] : null
      if (!chosen) return
      if (target === "source") {
        setPathInput(chosen)
        if (!samplePath) setSamplePath(chosen)
      } else {
        setSamplePath(chosen)
      }
    } catch (err) {
      setTestError(err instanceof Error ? err.message : "Could not open file picker")
    }
  }

  const handleTestSample = async () => {
    const resolvedSample =
      samplePath.trim() || (pathInput.trim() && !pathInput.includes("*") ? pathInput.trim() : "")
    if (!resolvedSample) {
      setTestError("Pick or enter a sample file path to test.")
      return
    }
    setTesting(true)
    setTestError(null)
    setTestResult(null)
    try {
      const res = await testAgentProfile(buildDraftProfile(), resolvedSample, repoUrl)
      setTestResult(res)
    } catch (err) {
      setTestError(err instanceof Error ? err.message : String(err))
    } finally {
      setTesting(false)
    }
  }

  const handleSave = async () => {
    if (!name.trim()) {
      setSaveError("Give this agent a display name.")
      return
    }
    if (isFileParserKind && !pathInput.trim()) {
      setSaveError(
        sourceKind === "sqlite"
          ? "Enter the path to the SQLite database file."
          : "Enter a file path or glob pattern."
      )
      return
    }
    if (sourceKind === "regex" && !regexPattern.trim()) {
      setSaveError("Enter a regex pattern with named captures.")
      return
    }
    if (sourceKind === "sqlite" && !sqliteQuery.trim()) {
      setSaveError("Enter a read-only SELECT query.")
      return
    }
    setSaveError(null)
    try {
      await onSave(buildDraftProfile())
      onOpenChange(false)
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err))
    }
  }

  const port = ingestStatus?.port ?? 4319
  const dropPathSnippet = `${ingestStatus?.dropFolderPath || "~/.agentcity/trails"}/${profileId}/<session-id>.jsonl`
  const pushSnippet = useMemo(() => {
    if (sourceKind === "hook") {
      return `codecity-cli hook --agent ${profileId} --url http://127.0.0.1:${port}`
    }
    if (sourceKind === "otlp") {
      return [
        `export OTEL_EXPORTER_OTLP_ENDPOINT="http://127.0.0.1:${port}"`,
        `export OTEL_EXPORTER_OTLP_PROTOCOL="http/json"`,
        `# Set resource attribute gen_ai.system="${profileId}"`,
      ].join("\n")
    }
    return dropPathSnippet
  }, [dropPathSnippet, port, profileId, sourceKind])

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!isSaving) onOpenChange(next) }}>
      <DialogContent className="max-w-[540px] gap-0 overflow-hidden rounded-[18px] border border-(--border-pixel) bg-(--bg) p-0 shadow-(--shadow-lg)">
        <DialogHeader className="border-b border-separator-border px-5 py-4">
          <DialogTitle className="text-[14px] font-semibold text-text-primary">
            {editingProfile ? `Edit ${editingProfile.name}` : "Add custom agent"}
          </DialogTitle>
          <DialogDescription className="text-[12px] text-text-tertiary">
            Map any local transcript, log file, read-only SQLite database, hook, OTLP stream, or drop folder onto the city.
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[68vh] space-y-4 overflow-y-auto px-5 py-4 scroll-thin">
          {/* Name + ID preview */}
          <div className="space-y-1.5">
            <Input
              label="Agent name"
              size="small"
              value={name}
              onChange={setName}
              placeholder="e.g. Hermes, CrewAI, Internal Bot"
            />
            <p className="font-mono text-[10.5px] text-text-tertiary">
              Profile ID: <span className="text-text-secondary">{profileId}</span>
            </p>
          </div>

          {/* Accent color swatches */}
          <div className="space-y-1.5">
            <span className="block text-[12px] font-medium text-text-primary">Accent color</span>
            <div role="radiogroup" aria-label="Agent accent color" className="flex flex-wrap items-center gap-2">
              {AGENT_COLOR_SWATCHES.map((swatch) => {
                const selected = color.toLowerCase() === swatch.toLowerCase()
                return (
                  <button
                    key={swatch}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    aria-label={`Color ${swatch}`}
                    onClick={() => setColor(swatch)}
                    className={cx(
                      "flex size-6 cursor-pointer items-center justify-center rounded-full border transition-transform outline-none",
                      selected
                        ? "scale-110 border-text-primary ring-2 ring-border-focus-ring ring-offset-1 ring-offset-(--bg)"
                        : "border-transparent hover:scale-105"
                    )}
                    style={{ backgroundColor: swatch }}
                  >
                    {selected && <AppIcon icon={CheckIcon} className="size-3 text-white" />}
                  </button>
                )
              })}
            </div>
          </div>

          {/* Source kind SegmentedControl */}
          <div className="space-y-1.5">
            <span className="block text-[12px] font-medium text-text-primary">Source kind</span>
            <SegmentedControl
              aria-label="Custom agent source kind"
              variant="solid"
              selectedKeys={new Set([sourceKind])}
              onSelectionChange={(keys) => {
                const first = [...keys][0]
                if (
                  first === "jsonl" ||
                  first === "regex" ||
                  first === "sqlite" ||
                  first === "hook" ||
                  first === "otlp" ||
                  first === "dropfolder"
                ) {
                  setSourceKind(first)
                  setTestResult(null)
                  setTestError(null)
                }
              }}
              className="w-full"
            >
              {CUSTOM_SOURCE_KINDS.map((k) => (
                <SegmentedControlItem
                  key={k.id}
                  id={k.id}
                  className="flex-1 justify-center px-1.5 text-[11.5px]"
                >
                  {k.label}
                </SegmentedControlItem>
              ))}
            </SegmentedControl>
          </div>

          {/* Dynamic source config fields */}
          {sourceKind === "jsonl" && (
            <div className="space-y-3 rounded-xl border border-separator-border bg-background-secondary-default/40 p-3">
              <div className="flex items-end gap-2">
                <Input
                  label="Transcript path or glob"
                  size="small"
                  value={pathInput}
                  onChange={setPathInput}
                  placeholder="~/.my-agent/sessions/*.jsonl"
                  inputClassName="font-mono text-[11.5px]"
                  className="min-w-0 flex-1"
                />
                {desktop && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="small"
                    leadingIcon={FolderOpenIcon}
                    onClick={() => void handleBrowsePath("source")}
                    className="shrink-0"
                  >
                    Browse
                  </Button>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <Input
                  label="Timestamp pointer"
                  size="small"
                  value={tsPath}
                  onChange={setTsPath}
                  placeholder="/timestamp"
                  inputClassName="font-mono text-[11.5px]"
                />
                <Input
                  label="Session ID pointer"
                  size="small"
                  value={sessionIdPath}
                  onChange={setSessionIdPath}
                  placeholder="/session_id"
                  inputClassName="font-mono text-[11.5px]"
                />
                <Input
                  label="Working dir (cwd) pointer"
                  size="small"
                  value={cwdPath}
                  onChange={setCwdPath}
                  placeholder="/cwd"
                  inputClassName="font-mono text-[11.5px]"
                />
                <Input
                  label="Tool name pointer"
                  size="small"
                  value={toolNamePath}
                  onChange={setToolNamePath}
                  placeholder="/tool/name"
                  inputClassName="font-mono text-[11.5px]"
                />
              </div>
              <Input
                label="File path pointer"
                size="small"
                value={filePathPtr}
                onChange={setFilePathPtr}
                placeholder="/tool/input/file_path"
                inputClassName="font-mono text-[11.5px]"
                hint="RFC 6901 JSON pointers (e.g. /tool/input/path) extracted from each JSONL line."
              />
            </div>
          )}

          {sourceKind === "regex" && (
            <div className="space-y-3 rounded-xl border border-separator-border bg-background-secondary-default/40 p-3">
              <div className="flex items-end gap-2">
                <Input
                  label="Log path or glob"
                  size="small"
                  value={pathInput}
                  onChange={setPathInput}
                  placeholder="~/.my-agent/logs/*.log"
                  inputClassName="font-mono text-[11.5px]"
                  className="min-w-0 flex-1"
                />
                {desktop && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="small"
                    leadingIcon={FolderOpenIcon}
                    onClick={() => void handleBrowsePath("source")}
                    className="shrink-0"
                  >
                    Browse
                  </Button>
                )}
              </div>

              <Input
                label="Regex pattern"
                size="small"
                value={regexPattern}
                onChange={setRegexPattern}
                placeholder="^(?P<ts>\S+)\s+\[(?P<action>\w+)\]\s+(?P<path>\S+)"
                inputClassName="font-mono text-[11.5px]"
                hint="Named capture groups: (?P<ts>...) (?P<action>...) (?P<path>...) and optional (?P<session>...)"
              />
            </div>
          )}

          {sourceKind === "sqlite" && (
            <div className="space-y-3 rounded-xl border border-separator-border bg-background-secondary-default/40 p-3">
              <div className="flex items-end gap-2">
                <Input
                  label="SQLite database path"
                  size="small"
                  value={pathInput}
                  onChange={setPathInput}
                  placeholder="~/.my-agent/state.db"
                  inputClassName="font-mono text-[11.5px]"
                  className="min-w-0 flex-1"
                />
                {desktop && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="small"
                    leadingIcon={FolderOpenIcon}
                    onClick={() => void handleBrowsePath("source")}
                    className="shrink-0"
                  >
                    Browse
                  </Button>
                )}
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="cc-custom-sqlite-query"
                  className="block text-[12px] font-medium text-text-primary"
                >
                  Read-only SELECT query
                </label>
                <textarea
                  id="cc-custom-sqlite-query"
                  rows={4}
                  value={sqliteQuery}
                  onChange={(e) => setSqliteQuery(e.target.value)}
                  spellCheck={false}
                  placeholder="SELECT ts_ms, session_id, kind, file_path, tool_name, summary FROM events"
                  className="w-full rounded-2lg bg-background-tertiary-default px-2.5 py-2 font-mono text-[11.5px] leading-relaxed text-text-primary ring-2 ring-inset ring-transparent transition-shadow outline-none placeholder:text-text-tertiary focus:ring-border-button-active"
                />
                <p className="text-[11px] leading-snug text-text-tertiary">
                  Guardrails enforced in Rust: read-only open, SELECT-only authorizer (blocks writes, ATTACH &amp; PRAGMA), 1,000-row cap, 2s timeout. Alias columns as{" "}
                  <code className="font-mono text-text-secondary">ts_ms, session_id, kind, file_path, tool_name, summary</code>.
                </p>
              </div>
            </div>
          )}

          {!isFileParserKind && (
            <div className="space-y-2.5 rounded-xl border border-separator-border bg-background-secondary-default/40 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] font-medium text-text-primary">
                  {sourceKind === "hook"
                    ? "Hook forwarder command"
                    : sourceKind === "otlp"
                      ? "OTLP/HTTP exporter settings"
                      : "Drop folder file path"}
                </span>
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  leadingIcon={copiedKey === "wizard-push" ? CheckIcon : CopyIcon}
                  onClick={() => copy("wizard-push", pushSnippet)}
                >
                  {copiedKey === "wizard-push" ? "Copied" : "Copy"}
                </Button>
              </div>
              <pre className="overflow-x-auto rounded-lg border border-separator-border bg-background-primary-default px-2.5 py-2 font-mono text-[11px] leading-relaxed text-text-primary">
                {pushSnippet}
              </pre>
              <p className="text-[11.5px] leading-relaxed text-text-tertiary">
                Saving registers <code className="font-mono text-text-secondary">{profileId}</code> with this display name and color so incoming events match your custom styling automatically.
              </p>
            </div>
          )}

          {/* Live sample tester */}
          {isFileParserKind && (
            <div className="space-y-2.5 rounded-xl border border-separator-border bg-background-secondary-default/30 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] font-medium text-text-primary">Live sample test</span>
                <span className="text-[11px] text-text-tertiary">Dry-runs up to 200 lines/rows</span>
              </div>
              <div className="flex items-end gap-1.5">
                <Input
                  aria-label="Sample file path"
                  size="small"
                  value={samplePath}
                  onChange={setSamplePath}
                  placeholder={
                    pathInput && !pathInput.includes("*")
                      ? pathInput
                      : "Pick or paste a concrete sample file path…"
                  }
                  inputClassName="font-mono text-[11.5px]"
                  className="min-w-0 flex-1"
                />
                {desktop && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="small"
                    iconOnly
                    leadingIcon={FolderOpenIcon}
                    aria-label="Pick sample file"
                    title="Pick sample file"
                    onClick={() => void handleBrowsePath("sample")}
                    className="shrink-0"
                  />
                )}
                <Button
                  type="button"
                  variant="secondary"
                  size="small"
                  disabled={!desktop || testing}
                  onClick={() => void handleTestSample()}
                  className="shrink-0"
                >
                  {testing ? <SpinnerGlyph size="xs" /> : null}
                  Test on sample file
                </Button>
              </div>

              {testError && (
                <p className="rounded-lg border border-(--sev-high)/30 bg-(--sev-high)/10 px-2.5 py-1.5 text-[11.5px] text-(--sev-high)">
                  {testError}
                </p>
              )}

              {testResult && (
                <div className="space-y-2">
                  {testResult.error && (
                    <p className="rounded-lg border border-(--sev-high)/30 bg-(--sev-high)/10 px-2.5 py-1.5 text-[11.5px] text-(--sev-high)">
                      {testResult.error}
                    </p>
                  )}
                  <div className="flex items-center justify-between gap-2 text-[11.5px]">
                    <span className="font-medium text-text-primary">
                      Matched {testResult.matchedEvents.length}{" "}
                      {testResult.matchedEvents.length === 1 ? "event" : "events"}
                    </span>
                    <span className="font-mono text-[11px] text-text-tertiary">
                      Skipped {testResult.skippedLines}
                    </span>
                  </div>
                  {testResult.matchedEvents.length > 0 && (
                    <div className="max-h-36 space-y-1 overflow-y-auto rounded-lg border border-separator-border bg-background-primary-default p-2 scroll-thin">
                      {testResult.matchedEvents.slice(0, 12).map((ev, idx) => (
                        <div
                          key={`${ev.seq}-${ev.tsMs}-${idx}`}
                          className="flex items-center gap-1.5 text-[11px]"
                        >
                          <Chip
                            variant="caption"
                            color={EVENT_KIND_CHIP_COLOR[ev.kind] ?? "neutral"}
                            className="h-4 shrink-0 px-1 py-0 text-[9.5px] leading-none"
                          >
                            {ev.kind}
                          </Chip>
                          <span className="shrink-0 font-mono text-text-secondary">
                            {ev.toolName}
                          </span>
                          <span className="min-w-0 flex-1 truncate font-mono text-text-primary">
                            {ev.filePath ?? ev.summary ?? "-"}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {saveError && (
            <p className="rounded-xl border border-(--sev-high)/30 bg-(--sev-high)/10 px-3 py-2 text-[12px] text-(--sev-high)">
              {saveError}
            </p>
          )}
        </div>

        <DialogFooter className="border-t border-separator-border px-5 py-3">
          <Button
            type="button"
            variant="quiet"
            size="small"
            disabled={isSaving}
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="primary"
            size="small"
            disabled={!desktop || isSaving}
            onClick={() => void handleSave()}
          >
            {isSaving ? <SpinnerGlyph size="xs" className="text-white" /> : null}
            {isSaving ? "Saving…" : editingProfile ? "Save changes" : "Add agent"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function AgentsSettings() {
  const desktop = isTauri()
  const repoUrl = useCityStore((s) => s.repoUrl)
  const agentMode = useCityStore((s) => s.agentMode)
  const setAgentMode = useCityStore((s) => s.setAgentMode)
  const showAgentTrails = useCityStore((s) => s.showAgentTrails)
  const setShowAgentTrails = useCityStore((s) => s.setShowAgentTrails)
  const agentTrailIncludeReads = useCityStore((s) => s.agentTrailIncludeReads)
  const setAgentTrailIncludeReads = useCityStore((s) => s.setAgentTrailIncludeReads)

  const {
    agents: discoveredAgents,
    isFetching: scanningPc,
    refetch: rescanPc,
  } = useDiscoveredAgents(repoUrl || undefined)
  const {
    profiles,
    upsertProfile,
    deleteProfile,
    isSaving: savingProfile,
    isDeleting: deletingProfile,
  } = useAgentProfiles()
  const {
    status: ingestStatus,
    configure: configureIngest,
    isUpdating: updatingIngest,
    error: ingestError,
  } = useIngestServer()

  const { copiedKey, copy } = useCopyFeedback()

  // Section 1: inline hook setup drawer per detected agent
  const [expandedHookAgentId, setExpandedHookAgentId] = useState<string | null>(null)
  const [inlineHookSnippets, setInlineHookSnippets] = useState<Record<string, AgentHookSnippet>>({})
  const [loadingInlineHookId, setLoadingInlineHookId] = useState<string | null>(null)
  const [togglingAgentId, setTogglingAgentId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  // Section 2: Add / Edit custom agent dialog
  const [wizardOpen, setWizardOpen] = useState(false)
  const [editingProfile, setEditingProfile] = useState<AgentProfile | null>(null)

  // Section 3: Local Ingest & Hooks
  const [tokenRevealed, setTokenRevealed] = useState(false)
  const [quickTarget, setQuickTarget] = useState<HookQuickTarget>("claude")
  const [quickSnippet, setQuickSnippet] = useState<AgentHookSnippet | null>(null)
  const [loadingQuickSnippet, setLoadingQuickSnippet] = useState(false)

  useEffect(() => {
    if (!desktop) {
      setQuickSnippet(buildFallbackHookSnippet(quickTarget, null))
      return
    }
    let cancelled = false
    setLoadingQuickSnippet(true)
    void getAgentHookSnippet(quickTarget)
      .then((res) => {
        if (!cancelled) setQuickSnippet(res)
      })
      .catch(() => {
        if (!cancelled) setQuickSnippet(buildFallbackHookSnippet(quickTarget, ingestStatus))
      })
      .finally(() => {
        if (!cancelled) setLoadingQuickSnippet(false)
      })
    return () => {
      cancelled = true
    }
  }, [desktop, quickTarget, ingestStatus])

  const sortedDiscovered = useMemo(() => {
    if (discoveredAgents.length > 0) {
      return [...discoveredAgents].sort((a, b) => Number(b.detected) - Number(a.detected))
    }
    // Web preview / pre-load fallback showing the 14 built-in agents
    return Object.entries(AGENTS).map<DiscoveredAgent>(([id, meta]) => ({
      id,
      name: meta.name,
      detected: false,
      enabled: true,
      detectedPaths: [],
      totalSessions: 0,
      projectSessions: 0,
      supportsHookInstall: id === "claude" || id === "codex" || id === "cursor" || id === "gemini-cli",
    }))
  }, [discoveredAgents])

  const customProfiles = useMemo(
    () => profiles.filter((p) => !p.builtin),
    [profiles]
  )

  const handleToggleDiscovered = useCallback(
    async (agent: DiscoveredAgent, nextEnabled: boolean) => {
      if (!desktop) return
      setTogglingAgentId(agent.id)
      setActionError(null)
      try {
        const existing = profiles.find((p) => p.id === agent.id)
        const meta = resolveAgentMeta(agent.id, profiles)
        const payload: AgentProfile = existing
          ? { ...existing, enabled: nextEnabled }
          : {
              id: agent.id,
              name: agent.name || meta.name,
              color: meta.color,
              icon: "robot",
              builtin: true,
              enabled: nextEnabled,
              sourceKind: "builtin",
              config: {},
            }
        await upsertProfile(payload)
      } catch (err) {
        setActionError(err instanceof Error ? err.message : String(err))
      } finally {
        setTogglingAgentId(null)
      }
    },
    [desktop, profiles, upsertProfile]
  )

  const handleToggleInlineHook = useCallback(
    async (agentId: string) => {
      if (expandedHookAgentId === agentId) {
        setExpandedHookAgentId(null)
        return
      }
      setExpandedHookAgentId(agentId)
      if (inlineHookSnippets[agentId]) return
      setLoadingInlineHookId(agentId)
      try {
        const snippet = desktop
          ? await getAgentHookSnippet(agentId)
          : buildFallbackHookSnippet(agentId, ingestStatus)
        setInlineHookSnippets((prev) => ({ ...prev, [agentId]: snippet }))
      } catch {
        setInlineHookSnippets((prev) => ({
          ...prev,
          [agentId]: buildFallbackHookSnippet(agentId, ingestStatus),
        }))
      } finally {
        setLoadingInlineHookId((prev) => (prev === agentId ? null : prev))
      }
    },
    [desktop, expandedHookAgentId, ingestStatus, inlineHookSnippets]
  )

  const handleDeleteCustom = useCallback(
    async (profile: AgentProfile) => {
      if (!desktop) return
      setActionError(null)
      try {
        await deleteProfile(profile.id)
      } catch (err) {
        setActionError(err instanceof Error ? err.message : String(err))
      }
    },
    [desktop, deleteProfile]
  )

  const handleToggleIngest = useCallback(
    async (nextEnabled: boolean) => {
      if (!desktop) return
      setActionError(null)
      try {
        await configureIngest(nextEnabled, ingestStatus?.port)
      } catch (err) {
        setActionError(err instanceof Error ? err.message : String(err))
      }
    },
    [configureIngest, desktop, ingestStatus?.port]
  )

  const port = ingestStatus?.port ?? 4319
  const eventsUrl = `http://127.0.0.1:${port}/v1/agent-events`
  const tracesUrl = `http://127.0.0.1:${port}/v1/traces`
  const dropFolderDisplay = ingestStatus?.dropFolderPath
    ? `${ingestStatus.dropFolderPath}/<agent-id>/<session-id>.jsonl`
    : DEFAULT_DROP_FOLDER_PATH
  const tokenValue = ingestStatus?.token ?? ""

  return (
    <div className="space-y-5">
      {/* Core tracking toggles */}
      <section className="space-y-2">
        <SectionHeader
          title="Agent tracking"
          description="Monitor local coding agent sessions and replay their file trails in the city. Nothing leaves this computer."
        />
        <SwitchCard
          title="Agent mode"
          description="Read local agent transcripts and git status for the open project"
          isSelected={agentMode}
          onChange={setAgentMode}
        />
        <SwitchCard
          title="Agent trails"
          description="Draw chronological Sky-Arcs, 2D trail edges, and numbered waypoints between touched files"
          isSelected={showAgentTrails}
          onChange={setShowAgentTrails}
        />
        <SwitchCard
          title="Include read & search hops"
          description="Show file reads and searches alongside edits in trails and playback"
          isSelected={agentTrailIncludeReads}
          onChange={setAgentTrailIncludeReads}
        />
      </section>

      {actionError && (
        <p className="rounded-xl border border-(--sev-high)/30 bg-(--sev-high)/10 px-3 py-2 text-[12px] text-(--sev-high)">
          {actionError}
        </p>
      )}

      {/* Section 1: Detected on this PC */}
      <section>
        <div className="mb-3 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-[13px] font-semibold tracking-[-0.01em] text-text-primary">
              Detected on this PC
            </h3>
            <p className="mt-0.5 text-[11.5px] text-text-tertiary">
              Built-in read-only providers probed from standard local directories.
            </p>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="small"
            disabled={!desktop || scanningPc}
            onClick={() => void rescanPc()}
            className="shrink-0"
          >
            {scanningPc ? (
              <SpinnerGlyph size="xs" />
            ) : (
              <AppIcon icon={RefreshCwIcon} className="size-3.5" />
            )}
            {scanningPc ? "Scanning…" : "Scan PC"}
          </Button>
        </div>

        <div className="space-y-1.5">
          {sortedDiscovered.map((agent) => {
            const meta = resolveAgentMeta(agent.id, profiles)
            const pathHint = agent.detectedPaths[0] ?? (agent.detected ? "Detected locally" : "Not detected")
            const sessionCount =
              repoUrl && agent.projectSessions > 0 ? agent.projectSessions : agent.totalSessions
            const isExpanded = expandedHookAgentId === agent.id
            const hookSnippet = inlineHookSnippets[agent.id]
            const isLoadingHook = loadingInlineHookId === agent.id

            return (
              <div
                key={agent.id}
                className="overflow-hidden rounded-xl border border-separator-border bg-background-secondary-default/40"
              >
                <div className="flex items-center justify-between gap-2.5 px-3 py-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <StatusDot
                      color={agent.detected ? "green" : "indigo"}
                      halo={false}
                      className={cx(!agent.detected && "opacity-30")}
                      title={agent.detected ? "Detected on this PC" : "Not found"}
                    />
                    <span
                      aria-hidden="true"
                      className="size-2 shrink-0 rounded-full"
                      style={{ backgroundColor: meta.color }}
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-[12.5px] font-medium text-text-primary">
                          {agent.name || meta.name}
                        </span>
                        {agent.detected && (
                          <Chip variant="caption" color="lime" className="h-4 px-1.5 py-0 text-[9.5px]">
                            Found
                          </Chip>
                        )}
                      </div>
                      <p
                        className="mt-0.5 truncate font-mono text-[10.5px] text-text-tertiary"
                        title={agent.detectedPaths.join("\n") || pathHint}
                      >
                        {pathHint}
                      </p>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    {agent.supportsHookInstall && (
                      <Button
                        type="button"
                        variant={isExpanded ? "secondary" : "quiet"}
                        size="xs"
                        leadingIcon={TerminalIcon}
                        aria-expanded={isExpanded}
                        onClick={() => void handleToggleInlineHook(agent.id)}
                      >
                        Hook setup
                      </Button>
                    )}
                    <span
                      title={`${agent.projectSessions} in project · ${agent.totalSessions} total`}
                    >
                      <Counter color={agent.detected && sessionCount > 0 ? "primary" : "neutral"}>
                        {sessionCount}
                      </Counter>
                    </span>
                    <Switch
                      size="sm"
                      aria-label={`Enable ${agent.name || meta.name}`}
                      isSelected={agent.enabled}
                      isDisabled={!desktop || togglingAgentId === agent.id}
                      onChange={(next) => void handleToggleDiscovered(agent, next)}
                    />
                  </div>
                </div>

                {isExpanded && (
                  <div className="space-y-2 border-t border-separator-border bg-background-primary-default/70 px-3 py-2.5">
                    {isLoadingHook ? (
                      <div className="flex items-center gap-2 text-[11.5px] text-text-tertiary">
                        <SpinnerGlyph size="xs" />
                        <span>Loading hook snippet…</span>
                      </div>
                    ) : hookSnippet ? (
                      <>
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <span className="text-[11.5px] font-medium text-text-primary">
                              {hookSnippet.title}
                            </span>
                            {hookSnippet.targetPath && (
                              <p className="truncate font-mono text-[10.5px] text-text-tertiary">
                                {hookSnippet.targetPath}
                              </p>
                            )}
                          </div>
                          <Button
                            type="button"
                            variant="secondary"
                            size="xs"
                            leadingIcon={copiedKey === `hook-${agent.id}` ? CheckIcon : CopyIcon}
                            onClick={() => copy(`hook-${agent.id}`, hookSnippet.snippet)}
                          >
                            {copiedKey === `hook-${agent.id}` ? "Copied" : "Copy"}
                          </Button>
                        </div>
                        <pre className="overflow-x-auto rounded-lg border border-separator-border bg-background-primary-default px-2.5 py-2 font-mono text-[10.5px] leading-relaxed text-text-primary">
                          {hookSnippet.snippet}
                        </pre>
                      </>
                    ) : null}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </section>

      {/* Section 2: Custom Agents ("+ Add Agent") */}
      <section>
        <div className="mb-3 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-[13px] font-semibold tracking-[-0.01em] text-text-primary">
              Custom agents
            </h3>
            <p className="mt-0.5 text-[11.5px] text-text-tertiary">
              Track any custom agent via JSONL pointers, regex logs, read-only SQLite, hooks, OTLP, or drop folder.
            </p>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="small"
            leadingIcon={PlusIcon}
            onClick={() => {
              setEditingProfile(null)
              setWizardOpen(true)
            }}
            className="shrink-0"
          >
            Add Agent
          </Button>
        </div>

        {customProfiles.length === 0 ? (
          <div className="rounded-xl border border-dashed border-separator-border bg-background-secondary-default/25 px-3.5 py-3 text-[12px] text-text-tertiary">
            No custom agents configured yet. Click <span className="font-medium text-text-secondary">Add Agent</span> to connect a custom JSONL transcript, regex log, SQLite DB, or push stream.
          </div>
        ) : (
          <div className="space-y-1.5">
            {customProfiles.map((profile) => {
              const pathPreview = readConfigStr(profile.config, "path")
              const kindLabel =
                CUSTOM_SOURCE_KINDS.find((k) => k.id === profile.sourceKind)?.badge ??
                profile.sourceKind
              return (
                <div
                  key={profile.id}
                  className="flex items-center justify-between gap-2.5 rounded-xl border border-separator-border bg-background-secondary-default/40 px-3 py-2"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span
                      aria-hidden="true"
                      className="size-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: profile.color }}
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-[12.5px] font-medium text-text-primary">
                          {profile.name}
                        </span>
                        <Chip
                          variant="caption"
                          color={SOURCE_KIND_CHIP_COLOR[profile.sourceKind] ?? "neutral"}
                          className="h-4 px-1.5 py-0 text-[9.5px]"
                        >
                          {kindLabel}
                        </Chip>
                      </div>
                      <p className="mt-0.5 truncate font-mono text-[10.5px] text-text-tertiary">
                        {pathPreview || profile.id}
                      </p>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <Switch
                      size="sm"
                      aria-label={`Enable ${profile.name}`}
                      isSelected={profile.enabled}
                      isDisabled={!desktop || savingProfile}
                      onChange={(next) =>
                        void upsertProfile({ ...profile, enabled: next }).catch((err) => {
                          setActionError(err instanceof Error ? err.message : String(err))
                        })
                      }
                      className="mr-1"
                    />
                    <Button
                      type="button"
                      variant="quiet"
                      size="xs"
                      iconOnly
                      leadingIcon={PencilIcon}
                      aria-label={`Edit ${profile.name}`}
                      title="Edit profile"
                      onClick={() => {
                        setEditingProfile(profile)
                        setWizardOpen(true)
                      }}
                    />
                    <Button
                      type="button"
                      variant="quiet"
                      size="xs"
                      iconOnly
                      leadingIcon={Trash2Icon}
                      aria-label={`Delete ${profile.name}`}
                      title="Delete profile"
                      disabled={!desktop || deletingProfile}
                      onClick={() => void handleDeleteCustom(profile)}
                      className="text-text-tertiary hover:text-text-destructive"
                    />
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </section>

      {/* Section 3: Local Ingest & Hooks */}
      <section className="space-y-2.5">
        <SectionHeader
          title="Local Ingest & Hooks"
          description="Loopback-only HTTP & OTLP receiver (127.0.0.1) plus drop-folder tailing for live agent pushes."
        />

        <SwitchCard
          title="Loopback HTTP & OTLP receiver"
          description={
            ingestStatus?.running
              ? `Listening strictly on 127.0.0.1:${port} (Bearer token required)`
              : "Disabled: turn on to accept live hook events and OTLP spans locally"
          }
          isSelected={Boolean(ingestStatus?.enabled)}
          isDisabled={!desktop || updatingIngest}
          onChange={(next) => void handleToggleIngest(next)}
        />

        {ingestError && (
          <p className="rounded-xl border border-(--sev-high)/30 bg-(--sev-high)/10 px-3 py-2 text-[12px] text-(--sev-high)">
            {ingestError instanceof Error ? ingestError.message : String(ingestError)}
          </p>
        )}

        <div className="space-y-2.5 rounded-xl border border-separator-border bg-background-secondary-default/40 p-3">
          {/* Status header */}
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-[11.5px] font-medium text-text-secondary">
              <StatusDot
                color={ingestStatus?.running ? "green" : "yellow"}
                halo={Boolean(ingestStatus?.running)}
              />
              {ingestStatus?.running ? `Running on 127.0.0.1:${port}` : "Receiver stopped"}
            </span>
            <Chip variant="caption" color="neutral" className="py-0 text-[10px]">
              Localhost only
            </Chip>
          </div>

          {/* Endpoints */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-text-tertiary">Hook events endpoint</span>
              <Button
                type="button"
                variant="secondary"
                size="xs"
                leadingIcon={copiedKey === "events-url" ? CheckIcon : CopyIcon}
                onClick={() => copy("events-url", eventsUrl)}
              >
                {copiedKey === "events-url" ? "Copied" : "Copy"}
              </Button>
            </div>
            <pre className="overflow-x-auto rounded-lg border border-separator-border bg-background-primary-default px-2.5 py-1.5 font-mono text-[11px] text-text-primary">
              {eventsUrl}
            </pre>

            <div className="flex items-center justify-between gap-2 pt-1">
              <span className="text-[11px] font-medium text-text-tertiary">OTLP/HTTP traces endpoint</span>
              <Button
                type="button"
                variant="secondary"
                size="xs"
                leadingIcon={copiedKey === "traces-url" ? CheckIcon : CopyIcon}
                onClick={() => copy("traces-url", tracesUrl)}
              >
                {copiedKey === "traces-url" ? "Copied" : "Copy"}
              </Button>
            </div>
            <pre className="overflow-x-auto rounded-lg border border-separator-border bg-background-primary-default px-2.5 py-1.5 font-mono text-[11px] text-text-primary">
              {tracesUrl}
            </pre>
          </div>

          {/* Bearer token (masked by default) */}
          <div className="space-y-1 pt-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-text-tertiary">Bearer token</span>
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  variant="quiet"
                  size="xs"
                  iconOnly
                  leadingIcon={tokenRevealed ? EyeOffIcon : EyeIcon}
                  aria-label={tokenRevealed ? "Hide bearer token" : "Reveal bearer token"}
                  title={tokenRevealed ? "Hide token" : "Reveal token"}
                  disabled={!tokenValue}
                  onClick={() => setTokenRevealed((v) => !v)}
                />
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  leadingIcon={copiedKey === "token" ? CheckIcon : CopyIcon}
                  disabled={!tokenValue}
                  onClick={() => copy("token", tokenValue)}
                >
                  {copiedKey === "token" ? "Copied" : "Copy token"}
                </Button>
              </div>
            </div>
            <div className="overflow-x-auto rounded-lg border border-separator-border bg-background-primary-default px-2.5 py-1.5 font-mono text-[11px] text-text-primary">
              {!tokenValue
                ? desktop
                  ? "Generated automatically on start"
                  : "Available in desktop app"
                : tokenRevealed
                  ? tokenValue
                  : "•".repeat(Math.min(Math.max(tokenValue.length, 24), 36))}
            </div>
          </div>

          {/* Drop folder path */}
          <div className="space-y-1 pt-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-text-tertiary">Drop folder path</span>
              <Button
                type="button"
                variant="secondary"
                size="xs"
                leadingIcon={copiedKey === "drop-path" ? CheckIcon : CopyIcon}
                onClick={() => copy("drop-path", dropFolderDisplay)}
              >
                {copiedKey === "drop-path" ? "Copied" : "Copy path"}
              </Button>
            </div>
            <pre className="overflow-x-auto rounded-lg border border-separator-border bg-background-primary-default px-2.5 py-1.5 font-mono text-[11px] text-text-primary">
              {dropFolderDisplay}
            </pre>
          </div>
        </div>

        {/* Quick Hook & Integration Snippets */}
        <div className="space-y-2.5 rounded-xl border border-separator-border bg-background-secondary-default/40 p-3">
          <div className="flex items-center gap-1.5">
            <AppIcon icon={CodeXmlIcon} className="size-3.5 text-text-tertiary" />
            <span className="text-[12px] font-medium text-text-primary">Quick setup snippets</span>
          </div>

          <SegmentedControl
            aria-label="Hook snippet target"
            variant="solid"
            selectedKeys={new Set([quickTarget])}
            onSelectionChange={(keys) => {
              const first = [...keys][0]
              if (
                first === "claude" ||
                first === "codex" ||
                first === "cursor" ||
                first === "otlp" ||
                first === "curl"
              ) {
                setQuickTarget(first)
              }
            }}
            className="w-full"
          >
            {HOOK_QUICK_TARGETS.map((t) => (
              <SegmentedControlItem
                key={t.id}
                id={t.id}
                className="flex-1 justify-center px-1.5 text-[11px]"
              >
                {t.label}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>

          {loadingQuickSnippet ? (
            <div className="flex items-center gap-2 py-2 text-[11.5px] text-text-tertiary">
              <SpinnerGlyph size="xs" />
              <span>Loading snippet…</span>
            </div>
          ) : quickSnippet ? (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <span className="text-[11.5px] font-medium text-text-secondary">
                    {quickSnippet.title}
                  </span>
                  {quickSnippet.targetPath && (
                    <p className="truncate font-mono text-[10.5px] text-text-tertiary">
                      {quickSnippet.targetPath}
                    </p>
                  )}
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  leadingIcon={copiedKey === `quick-${quickTarget}` ? CheckIcon : CopyIcon}
                  onClick={() => copy(`quick-${quickTarget}`, quickSnippet.snippet)}
                >
                  {copiedKey === `quick-${quickTarget}` ? "Copied" : "Copy snippet"}
                </Button>
              </div>
              <pre className="overflow-x-auto rounded-lg border border-separator-border bg-background-primary-default px-2.5 py-2 font-mono text-[11px] leading-relaxed text-text-primary">
                {quickSnippet.snippet}
              </pre>
            </div>
          ) : null}
        </div>
      </section>

      <CustomAgentDialog
        open={wizardOpen}
        onOpenChange={setWizardOpen}
        editingProfile={editingProfile}
        repoUrl={repoUrl}
        ingestStatus={ingestStatus}
        onSave={upsertProfile}
        isSaving={savingProfile}
      />
    </div>
  )
}

export function SettingsPanel({ initialTab = "appearance" }: { initialTab?: SettingsTab }) {
  const [tab, setTab] = useState<SettingsTab>(initialTab)
  const appearance = useSettings((s) => s.appearance)
  const setAppearance = useSettings((s) => s.setAppearance)
  const terrainStyle = useSettings((s) => s.terrainStyle)
  const setTerrainStyle = useSettings((s) => s.setTerrainStyle)
  const islandLayout = useSettings((s) => s.islandLayout)
  const setIslandLayout = useSettings((s) => s.setIslandLayout)
  const islandFolderDepth = useSettings((s) => s.islandFolderDepth)
  const setIslandFolderDepth = useSettings((s) => s.setIslandFolderDepth)
  const showTrees = useSettings((s) => s.showTrees)
  const setShowTrees = useSettings((s) => s.setShowTrees)
  const uiFont = useSettings((s) => s.uiFont)
  const setUiFont = useSettings((s) => s.setUiFont)
  const monoFont = useSettings((s) => s.monoFont)
  const setMonoFont = useSettings((s) => s.setMonoFont)
  const fileIconTheme = useSettings((s) => s.fileIconTheme)
  const setFileIconTheme = useSettings((s) => s.setFileIconTheme)
  const indentGuides = useSettings((s) => s.indentGuides)
  const setIndentGuides = useSettings((s) => s.setIndentGuides)
  const textHighlight = useSettings((s) => s.textHighlight)
  const setTextHighlight = useSettings((s) => s.setTextHighlight)

  useEffect(() => {
    setTab(initialTab)
  }, [initialTab])

  const navItems = [
    { id: "appearance", label: "Appearance", icon: PaletteIcon },
    { id: "explorer", label: "Explorer", icon: FolderTreeIcon },
    { id: "agents", label: "Agents", icon: RobotIcon },
    { id: "ai", label: "Cody AI", icon: null },
    { id: "diagnostics", label: "Diagnostics", icon: CircleAlertIcon },
  ] as const

  return (
    <div className="flex h-[min(72vh,560px)] min-h-0 overflow-hidden bg-(--bg)">
      {/* BoardUI Settings left navigation rail */}
      <nav
        aria-label="Settings sections"
        className="flex w-[208px] shrink-0 flex-col gap-0.5 border-r border-(--border-pixel) bg-(--bg-card)/40 p-2.5"
      >
        {navItems.map((item) => {
          const active = tab === item.id
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={cx(
                "flex h-8 cursor-pointer items-center gap-2 rounded-2lg px-2.5 text-left text-[12.5px] transition-colors outline-none",
                active
                  ? "bg-background-tertiary-default font-medium text-text-primary"
                  : "text-text-secondary hover:bg-background-primary-hover hover:text-text-primary",
              )}
            >
              {item.icon === null ? (
                <AssistantMascot className="size-4" />
              ) : (
                <AppIcon
                  icon={item.icon}
                  active={active}
                  className={cx("size-4 shrink-0", active ? "text-text-primary" : "text-text-tertiary")}
                />
              )}
              <span className="truncate">{item.label}</span>
            </button>
          )
        })}
      </nav>

      {/* Right settings content pane */}
      <div className="min-h-0 flex-1 overflow-y-auto px-7 py-5 scroll-thin">
        {tab === "appearance" && (
          <div className="max-w-[640px] space-y-6">
            <section className="flex items-center justify-between gap-4">
              <div className="min-w-0">
                <h3 className="text-[13px] font-semibold tracking-[-0.01em] text-text-primary">Theme</h3>
                <p className="mt-0.5 text-[11.5px] text-text-tertiary">Switch between system, light, or dark appearance.</p>
              </div>
              <SegmentedControl
                aria-label="Appearance"
                variant="solid"
                selectedKeys={new Set([appearance])}
                onSelectionChange={(keys) => {
                  const first = [...keys][0]
                  if (typeof first === "string") {
                    startTransition(() => setAppearance(first as Appearance))
                  }
                }}
                className="shrink-0"
              >
                {APPEARANCES.map((a) => (
                  <SegmentedControlItem key={a.key} id={a.key} className="justify-center px-3">
                    {a.label}
                  </SegmentedControlItem>
                ))}
              </SegmentedControl>
            </section>

            <section>
              <SectionHeader
                title="City terrain"
                description="Choose how the 3D city sits in the world, infinite ground or an island."
              />
              <div role="radiogroup" aria-label="City terrain" className="grid grid-cols-2 gap-1.5">
                {TERRAIN_STYLES.map((t) => {
                  const active = terrainStyle === t.key
                  return (
                    <button
                      key={t.key}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => startTransition(() => setTerrainStyle(t.key))}
                      className={cx(
                        "flex cursor-pointer flex-col gap-0.5 rounded-xl border px-3 py-2 text-left transition-colors",
                        active
                          ? "border-primary/60 bg-background-secondary-default"
                          : "border-separator-border bg-transparent hover:border-border-button-default hover:bg-background-secondary-default/50",
                      )}
                    >
                      <span className="text-[12.5px] font-medium text-text-primary">{t.label}</span>
                      <span className="text-[11px] leading-snug text-text-tertiary">{t.hint}</span>
                    </button>
                  )
                })}
              </div>
              {terrainStyle !== "plain" && (
                <div className="mt-2.5 space-y-2.5">
                  <SegmentedControl
                    aria-label="Island layout"
                    variant="solid"
                    selectedKeys={new Set([islandLayout])}
                    onSelectionChange={(keys) => {
                      const first = [...keys][0]
                      if (typeof first === "string") {
                        startTransition(() => setIslandLayout(first as IslandLayout))
                      }
                    }}
                    className="w-full"
                  >
                    {ISLAND_LAYOUTS.map((l) => (
                      <SegmentedControlItem key={l.key} id={l.key} className="flex-1 justify-center">
                        {l.label}
                      </SegmentedControlItem>
                    ))}
                  </SegmentedControl>
                  {islandLayout === "archipelago" && (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11.5px]">
                        <span className="font-medium text-text-secondary">Island folder depth</span>
                        <span className="text-text-tertiary">
                          {islandFolderDepth === 1
                            ? "Top-level folders"
                            : `Split to depth ${islandFolderDepth}`}
                        </span>
                      </div>
                      <SegmentedControl
                        aria-label="Island folder depth"
                        variant="solid"
                        selectedKeys={new Set([String(islandFolderDepth)])}
                        onSelectionChange={(keys) => {
                          const first = [...keys][0]
                          const parsed = Number(first)
                          if (parsed === 1 || parsed === 2 || parsed === 3) {
                            startTransition(() => setIslandFolderDepth(parsed))
                          }
                        }}
                        className="w-full"
                      >
                        {([1, 2, 3] as const).map((d) => (
                          <SegmentedControlItem key={d} id={String(d)} className="flex-1 justify-center tabular-nums">
                            Depth {d}
                          </SegmentedControlItem>
                        ))}
                      </SegmentedControl>
                    </div>
                  )}
                  <SwitchCard
                    title="Trees & parks"
                    description="Show pocket parks, street trees, and coastal pines"
                    isSelected={showTrees}
                    onChange={(on) => startTransition(() => setShowTrees(on))}
                  />
                </div>
              )}
            </section>

            <section>
              <SectionHeader title="Interface font" />
              <div role="radiogroup" aria-label="UI font" className="grid grid-cols-1 gap-1.5">
                {UI_FONTS.map((f) => {
                  const active = uiFont === f.key
                  return (
                    <button
                      key={f.key}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => setUiFont(f.key)}
                      style={{ fontFamily: f.family }}
                      className={cx(
                        "flex cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left transition-colors",
                        active
                          ? "border-primary/60 bg-background-secondary-default"
                          : "border-separator-border bg-transparent hover:border-border-button-default hover:bg-background-secondary-default/50",
                      )}
                    >
                      <span className="text-[12.5px] font-medium text-text-primary">{f.label}</span>
                      <span className="truncate text-[11px] text-text-tertiary">{f.preview}</span>
                    </button>
                  )
                })}
              </div>
            </section>

            <section>
              <SectionHeader title="Code & mono font" />
              <div role="radiogroup" aria-label="Code and mono font" className="grid grid-cols-1 gap-1.5">
                {MONO_FONTS.map((f) => {
                  const active = monoFont === f.key
                  return (
                    <button
                      key={f.key}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => setMonoFont(f.key)}
                      className={cx(
                        "flex cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left transition-colors",
                        active
                          ? "border-primary/60 bg-background-secondary-default"
                          : "border-separator-border bg-transparent hover:border-border-button-default hover:bg-background-secondary-default/50",
                      )}
                    >
                      <span className="shrink-0 text-[12.5px] font-medium text-text-primary">{f.label}</span>
                      <span style={{ fontFamily: f.family }} className="truncate text-[11px] text-text-tertiary">
                        {f.preview}
                      </span>
                    </button>
                  )
                })}
              </div>
            </section>
          </div>
        )}

        {tab === "explorer" && (
          <div className="max-w-[640px] space-y-6">
            <section>
              <SectionHeader title="File icons" description="Choose the icon pack used in Explorer and tabs." />
              <div role="radiogroup" aria-label="File icons" className="flex flex-col gap-1.5">
                {FILE_ICON_THEMES.map((t) => {
                  const active = fileIconTheme === t.key
                  return (
                    <button
                      key={t.key}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => setFileIconTheme(t.key)}
                      className={cx(
                        "flex cursor-pointer flex-col gap-2 rounded-xl border px-3 py-2.5 text-left transition-colors",
                        active
                          ? "border-primary/60 bg-background-secondary-default"
                          : "border-separator-border bg-transparent hover:border-border-button-default hover:bg-background-secondary-default/50",
                      )}
                    >
                      <span className="flex min-w-0 flex-col gap-0.5">
                        <span className="text-[12.5px] font-semibold text-text-primary">{t.label}</span>
                        <span className="truncate text-[11px] text-text-tertiary">{t.description}</span>
                      </span>
                      <span className="flex items-center gap-2" aria-hidden="true">
                        {SAMPLES.map((s) => (
                          <FileIcon key={s.name} name={s.name} folder={s.folder} color={s.color} theme={t.key} />
                        ))}
                      </span>
                    </button>
                  )
                })}
              </div>
            </section>

            <section>
              <SectionHeader title="File tree" />
              <SwitchCard
                title="Indent guides"
                description="Show vertical nesting lines in Explorer"
                isSelected={indentGuides}
                onChange={setIndentGuides}
              />
            </section>

            <section>
              <SectionHeader title="Markdown" />
              <SwitchCard
                title="Highlight plain text"
                description="Color headings, list labels, numbers and quotes in text blocks that have no language"
                isSelected={textHighlight}
                onChange={setTextHighlight}
              />
            </section>
          </div>
        )}

        {tab === "agents" && <AgentsSettings />}

        {tab === "ai" && <CodyAiSettings />}

        {tab === "diagnostics" && <DiagnosticsSettings />}
      </div>
    </div>
  )
}

/** The settings window. Also opens on `codecity:open-settings`, whose detail names the tab. */
export function SettingsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [tab, setTab] = useState<SettingsTab>("appearance")
  useEffect(() => {
    const show = (event: Event) => {
      const wanted = (event as CustomEvent<string | undefined>).detail
      setTab(SETTINGS_TABS.find((known) => known === wanted) ?? "appearance")
      onOpenChange(true)
    }
    window.addEventListener("codecity:open-settings", show)
    return () => window.removeEventListener("codecity:open-settings", show)
  }, [onOpenChange])

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next)
        if (!next) setTab("appearance")
      }}
    >
      <DialogContent
        className="flex w-[92vw] flex-col gap-0 overflow-hidden rounded-[18px] border border-(--border-pixel) bg-(--bg) p-0 shadow-(--shadow-lg) sm:max-w-[920px]"
      >
        <DialogHeader className="flex h-11 flex-row items-center border-b border-(--border-pixel) px-5">
          <DialogTitle className="text-[14px] font-semibold text-(--cream)">Settings</DialogTitle>
        </DialogHeader>
        <SettingsPanel initialTab={tab} />
      </DialogContent>
    </Dialog>
  )
}
