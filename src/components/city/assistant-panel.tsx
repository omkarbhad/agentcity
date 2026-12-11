"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { ThemeProvider } from "@openuidev/react-ui"
import { BuiltinActionType, type ActionEvent } from "@openuidev/react-lang"
import { listen } from "@tauri-apps/api/event"
import { open as openExternal } from "@tauri-apps/plugin-shell"
import {
  ArrowDownIcon,
  ArrowUpRightIcon,
  ChatIcon,
  CheckIcon,
  CollapseIcon,
  CopyIcon,
  ExpandIcon,
  HistoryIcon,
  NotePencilIcon,
  PulseIcon,
  RefreshCwIcon,
  SearchIcon,
  SettingsIcon,
  SparkleIcon,
  Trash2Icon,
  XIcon,
} from "@/components/ui/icons"
import { AppIcon } from "@/components/ui/app-icon"
import { AssistantMascot } from "@/components/logo"
import { Loader } from "@/components/ui/loader"
import { Chip } from "@/components/base/badges/chip"
import { Button as BuiButton } from "@/components/base/buttons/button"
import { CloseButton } from "@/components/base/buttons/close-button"
import { IconButton } from "@/components/base/buttons/icon-button"
import { Input } from "@/components/base/input/input"
import { SpinnerGlyph } from "@/components/base/spinner/spinner"
import { ScrollFade, useScrollFade } from "@/components/foundations/scroll-fade/scroll-fade"
import { cx } from "@/utils/cx"
import { AssistantTrace } from "./assistant-trace"
import { ChatInput } from "./chat-input"
import type { ChatCommand } from "./chat-suggestions"
import {
  AgentTurn,
  type AgentToolStep,
  type AgentTurnData,
} from "./agent-turn"
import { codecityDark, codecityLight } from "@/lib/openui-theme"
import { useResolvedTheme } from "@/lib/settings"
import {
  cancelOpenUiChat,
  clearOpenUiApiKey,
  createOpenUiThread,
  deleteOpenUiThread,
  discoverOpenUiModels,
  getOpenUiMessages,
  getOpenUiStatus,
  isTauri,
  listOpenUiThreads,
  setOpenUiConfig,
  startOpenUiChat,
  type OpenUiStatus,
  type OpenUiTraceEvent,
} from "@/lib/tauri"
import { useCityStore } from "./use-city-store"
import { useEditorStore } from "./use-editor-store"

interface OpenUiChunkEvent {
  kind: "chunk" | "tool_start" | "tool_result" | "error" | "done"
  data?: unknown
  text?: string
  id?: string
  arguments?: string
  content?: string
  name?: string
  errorType?: string
  message?: string
}

interface ThreadItem {
  id: string
  title: string
  createdAt: number
  updatedAt: number
}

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
    hint: "Connects to your local Hermes Gateway (127.0.0.1:8642) and renders interactive OpenUI & BoardUI artifacts for your codebase.",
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
    hint: "Qwen cloud endpoint Talos runs on. The key is read from your Hermes config, nothing to paste.",
  },
  {
    id: "demo",
    label: "Built-in Demo",
    badge: "Offline",
    provider: "demo",
    needsKey: false,
    hint: "Instant offline mode: queries your real project snapshot in Rust and streams live OpenUI Mermaid diagrams, hotspots, and clickable file cards.",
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
    hint: "Works with llama-server (:8080), LM Studio (:1234), or Ollama (:11434). No API key needed.",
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
    hint: "Direct Google Gemini OpenAI-compatible API (gemini-2.5-flash, gemini-2.5-pro). Stored in OS keychain.",
  },
  {
    id: "gateway",
    label: "OpenUI Gateway",
    badge: "BYOK",
    provider: "gateway",
    keyPlaceholder: "Paste THESYS_API_KEY…",
    needsKey: true,
    hint: "Routes through api.thesys.dev with live UI Autofix, 15+ providers, and BYOK on the free tier.",
  },
]

const STARTERS = [
  {
    label: "Map core architecture",
    prompt: "Give me an architecture overview of this project with a Mermaid diagram and key entrypoint file cards.",
  },
  {
    label: "Find top complexity hubs",
    prompt: "Find the top 6 highest-complexity and highest-fan-in files and render a breakdown chart plus clickable file cards.",
  },
  {
    label: "Trace startup flow",
    prompt: "Trace the main application startup flow across files and explain each step visually.",
  },
  {
    label: "Highlight audit risks",
    prompt: "Inspect the largest and most coupled modules and summarize potential maintainability or security hotspots.",
  },
]

const DEMO_TRACE_EVENTS: OpenUiTraceEvent[] = [
  {
    seq: 1,
    tsMs: 0,
    requestId: "demo-turn-1",
    kind: "turn_start",
    name: "qwen3.8-flash",
    durMs: 0,
    detail: { systemChars: 14200, historyMessages: 1, historyChars: 120 },
  },
  {
    seq: 2,
    tsMs: 42,
    requestId: "demo-turn-1",
    kind: "tool",
    name: "overview",
    durMs: 42,
    detail: { outputBytes: 3840, args: '{"depth":2}' },
  },
  {
    seq: 3,
    tsMs: 110,
    requestId: "demo-turn-1",
    kind: "tool",
    name: "hubs",
    durMs: 68,
    detail: { outputBytes: 5120, args: '{"limit":6}' },
  },
  {
    seq: 4,
    tsMs: 1590,
    requestId: "demo-turn-1",
    kind: "round",
    name: "round 1",
    durMs: 1480,
    detail: {
      ttfbMs: 310,
      firstTokenMs: 420,
      requestChars: 18400,
      usage: { prompt_tokens: 4120, completion_tokens: 680 },
      toolCalls: 2,
    },
  },
  {
    seq: 5,
    tsMs: 1620,
    requestId: "demo-turn-1",
    kind: "turn_end",
    name: "done",
    durMs: 1620,
    detail: { completedOk: true },
  },
]

const DEMO_OPENUI_REPLY = `root = Stack([intro, diagram, cards, sec])
intro = TextContent("Here is the core architecture of **codecity**, a Tauri 2 desktop app pairing a Rust analysis engine with a Next.js static frontend and interactive 3D/2D city canvas.", "default")
diagram = CodeCityMermaid("flowchart LR\\n  UI[Next.js Frontend] -->|JSON-RPC| Tauri[src-tauri/lib.rs]\\n  Tauri --> Core[codecity-core AST]\\n  Tauri --> Files[files.rs Inspectors]\\n  Tauri --> DB[(SQLite Store)]", "System Architecture")
cards = Stack([card1, card2])
card1 = CodeCityFileCard("src-tauri/src/lib.rs", "Central JSON-RPC router bridging Tauri commands, SQLite persistence, file inspectors, and OpenUI streaming.", "Rust", 842, 34, 15)
card2 = CodeCityFileCard("src/components/city/project-shell.tsx", "Sculpted bento workspace shell coordinating the file tree, 3D city canvas, editor tabs, and Assistant panel.", "TypeScript", 798, 22, 307)
sec = CodeCitySecurityList("Key Audit Notes", [
  { severity: "low", title: "Large project thumbnail eager loading guarded", path: "src/components/dashboard/my-projects-tab.tsx", line: 112, detail: "IntersectionObserver + 15k file guard prevents startup freezes." },
  { severity: "info", title: "SQLite inspector strictly read-only", path: "src-tauri/src/files.rs", line: 1208, detail: "Uses SQLITE_OPEN_READ_ONLY | SQLITE_OPEN_NO_MUTEX." }
])`

function guessPresetId(status: OpenUiStatus | null): string {
  if (!status || !status.configured) return "hermes"
  if (status.provider === "demo") return "demo"
  if (status.provider === "gateway") return "gateway"
  const u = status.baseUrl.toLowerCase()
  if (u.includes(":8642")) return "hermes"
  if (u.includes("qwencloudapi.com")) return "qwen-talos"
  if (u.includes("generativelanguage.googleapis.com")) return "gemini"
  return "qwen-local"
}

async function openSafeUrl(url: string) {
  if (!/^https:\/\//i.test(url)) return
  if (isTauri()) {
    await openExternal(url)
  } else {
    window.open(url, "_blank", "noopener,noreferrer")
  }
}

function makeTitle(prompt: string): string {
  const clean = prompt.replace(/\s+/g, " ").trim()
  if (!clean) return "New thread"
  return clean.length > 48 ? `${clean.slice(0, 47)}…` : clean
}

function formatRelativeTime(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000))
  if (diffSec < 60) return "now"
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m`
  const diffHour = Math.floor(diffMin / 60)
  if (diffHour < 24) return `${diffHour}h`
  const diffDay = Math.floor(diffHour / 24)
  if (diffDay < 7) return `${diffDay}d`
  const diffWeek = Math.floor(diffDay / 7)
  return `${diffWeek}w`
}

function messagesToTurns(raw: unknown[]): AgentTurnData[] {
  const turns: AgentTurnData[] = []
  let current: AgentTurnData | null = null
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i]
    if (!item || typeof item !== "object") continue
    const m = item as Record<string, unknown>
    const role = String(m.role ?? "")
    const rawContent = m.content
    const text =
      typeof rawContent === "string"
        ? rawContent
        : Array.isArray(rawContent)
          ? rawContent
              .map((p) => (typeof p === "object" && p && "text" in p ? String((p as { text?: unknown }).text ?? "") : ""))
              .join("")
          : ""
    if (role === "user") {
      if (current) turns.push(current)
      current = {
        id: `msg-${i}`,
        question: text,
        content: "",
        status: "done",
        startedAt: Date.now(),
        tools: [],
      }
    } else if (role === "assistant" && current) {
      if (text) current.content = current.content ? `${current.content}\n${text}` : text
      const toolCalls = Array.isArray(m.tool_calls) ? m.tool_calls : []
      for (const rawTc of toolCalls) {
        if (!rawTc || typeof rawTc !== "object") continue
        const tc = rawTc as { id?: unknown; function?: { name?: unknown; arguments?: unknown } }
        const id = String(tc.id ?? `tc-${i}-${current.tools.length}`)
        const name = String(tc.function?.name ?? "tool")
        const args = typeof tc.function?.arguments === "string" ? tc.function.arguments : undefined
        current.tools.push({ id, name, args, status: "done" })
      }
    } else if (role === "tool" && current) {
      const callId = String(m.tool_call_id ?? "")
      const isErr = text.trimStart().startsWith('{"error"')
      const existing = current.tools.find((t) => t.id === callId)
      if (existing) {
        existing.output = text.slice(0, 4000)
        existing.outputBytes = text.length
        existing.status = isErr ? "error" : "done"
      }
    }
  }
  if (current) turns.push(current)
  return turns
}

const CHAT_COMMANDS: ChatCommand[] = [
  {
    name: "overview",
    hint: "Architecture map and diagram",
    prompt: "Give me an architecture overview of this project with a Mermaid diagram and key entrypoint file cards.",
  },
  {
    name: "hubs",
    hint: "Most complex and most imported files",
    prompt: "Find the highest-complexity and most-imported hub files in this codebase and explain why they matter.",
  },
  {
    name: "startup",
    hint: "What runs when the app starts",
    prompt: "Trace the startup flow across the main application entrypoints with a step-by-step diagram.",
  },
  {
    name: "explain",
    hint: "The attached or selected files",
    prompt: "Explain how the referenced files work, their key symbols, and what depends on them.",
  },
]

export interface AssistantPanelProps {
  projectId?: string
  projectName: string
  /** Active git branch, shown under the message box. */
  branch?: string
  /** Relative file paths in the project, offered after `@` in the message box. */
  filePaths?: string[]
  expanded: boolean
  onToggleExpand: () => void
  onClose: () => void
  onRunSecurityScan?: () => void
  /** Local interactive demo harness for browser preview & visual QA (no Tauri backend required). */
  demoMode?: boolean
  demoUnconfigured?: boolean
}

export function AssistantPanel({
  projectId,
  projectName,
  branch,
  filePaths = [],
  expanded,
  onToggleExpand,
  onClose,
  onRunSecurityScan,
  demoMode = false,
  demoUnconfigured = false,
}: AssistantPanelProps) {
  const [status, setStatus] = useState<OpenUiStatus | null>(null)
  const [selectedModel, setSelectedModel] = useState("hermes-agent")
  const [configOpen, setConfigOpen] = useState(false)
  const [traceOpen, setTraceOpen] = useState(false)
  const [threadsOpen, setThreadsOpen] = useState(false)
  const [presetId, setPresetId] = useState("hermes")
  const [baseUrlInput, setBaseUrlInput] = useState("http://127.0.0.1:8642/v1")
  const [modelInput, setModelInput] = useState("hermes-agent")
  const [apiKeyInput, setApiKeyInput] = useState("")
  const [showOptionalToken, setShowOptionalToken] = useState(false)
  const [discoveredModels, setDiscoveredModels] = useState<string[]>([])
  const [discovering, setDiscovering] = useState(false)
  const [saving, setSaving] = useState(false)
  const [configError, setConfigError] = useState<string | null>(null)

  // Conversation & thread state
  const [threads, setThreads] = useState<ThreadItem[]>([])
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null)
  const [threadSearch, setThreadSearch] = useState("")
  const [copiedTranscript, setCopiedTranscript] = useState(false)
  const [turns, setTurns] = useState<AgentTurnData[]>([])
  const [input, setInput] = useState("")
  const [attachedFiles, setAttachedFiles] = useState<string[]>([])
  const [activeIndex, setActiveIndex] = useState(0)
  const selectedCityFile = useCityStore((s) => s.selectedFile)
  const scrollFade = useScrollFade()

  const [follows, setFollows] = useState(true)
  const [overflows, setOverflows] = useState(false)

  const activeRequestRef = useRef<{ requestId: string; cancel: () => void } | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const turnRefs = useRef(new Map<string, HTMLElement>())
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const modelRef = useRef(selectedModel)
  modelRef.current = selectedModel

  const demoStoreRef = useRef<{
    threads: ThreadItem[]
    turnsByThread: Record<string, AgentTurnData[]>
  }>({
    threads: [
      {
        id: "demo-t1",
        title: "Map core architecture",
        createdAt: Date.now() - 1000 * 60 * 15,
        updatedAt: Date.now() - 1000 * 60 * 15,
      },
      {
        id: "demo-t2",
        title: "Audit SQLite reader safety",
        createdAt: Date.now() - 1000 * 60 * 60 * 2,
        updatedAt: Date.now() - 1000 * 60 * 60 * 2,
      },
    ],
    turnsByThread: {
      "demo-t1": [
        {
          id: "demo-turn-seeded-1",
          question: "Give me an architecture overview of this project with a Mermaid diagram and key entrypoint file cards.",
          content: DEMO_OPENUI_REPLY,
          status: "done",
          startedAt: Date.now() - 1000 * 60 * 15,
          elapsedMs: 1620,
          tools: [
            { id: "t1", name: "overview", args: '{"depth":2}', status: "done" },
            { id: "t2", name: "hubs", args: '{"limit":6}', status: "done" },
          ],
        },
      ],
      "demo-t2": [
        {
          id: "demo-turn-seeded-2",
          question: "Is the SQLite inspector strictly read-only?",
          content:
            "Yes, `inspect_sqlite` in `src-tauri/src/files.rs` opens databases with `SQLITE_OPEN_READ_ONLY | SQLITE_OPEN_NO_MUTEX`, caps page size at 200 rows, and validates paths against the project root or OS-opened allowlist.",
          status: "done",
          startedAt: Date.now() - 1000 * 60 * 60 * 2,
          elapsedMs: 940,
          tools: [{ id: "t3", name: "get_source", args: '{"path":"src-tauri/src/files.rs"}', status: "done" }],
        },
      ],
    },
  })

  const activePreset = useMemo(
    () => PRESETS.find((p) => p.id === presetId) ?? PRESETS[0],
    [presetId]
  )
  const activeThread = useMemo(
    () => threads.find((t) => t.id === activeThreadId) ?? null,
    [threads, activeThreadId]
  )
  const resolvedTheme = useResolvedTheme()
  const desktop = demoMode || isTauri()
  const configured = status?.configured ?? false
  const busy = turns.some((t) => t.status === "running")

  const refreshStatus = useCallback(async () => {
    if (demoMode) {
      const mock: OpenUiStatus = {
        configured: !demoUnconfigured,
        provider: "direct",
        keySource: "none",
        baseUrl: "https://token-plan.maas.qwencloudapi.com/compatible-mode/v1",
        model: "qwen3.8-flash",
        defaultModel: "qwen3.8-flash",
        hasDirectKey: false,
        hasGatewayKey: false,
        models: [],
      }
      setStatus(mock)
      setPresetId(guessPresetId(mock))
      setBaseUrlInput(mock.baseUrl)
      setModelInput(mock.model)
      setSelectedModel(mock.model)
      return
    }
    const next = await getOpenUiStatus()
    setStatus(next)
    setPresetId(guessPresetId(next))
    setBaseUrlInput(next.baseUrl)
    setModelInput(next.model)
    setSelectedModel(next.model || next.defaultModel)
  }, [demoMode, demoUnconfigured])

  const loadThreads = useCallback(async () => {
    if (demoMode) {
      setThreads([...demoStoreRef.current.threads])
      return
    }
    if (!projectId || !isTauri()) return
    try {
      const rows = await listOpenUiThreads(projectId)
      setThreads(
        rows.map((r) => {
          const createdAt = Number.isNaN(Date.parse(r.createdAt)) ? Date.now() : Date.parse(r.createdAt)
          const updatedAt = Number.isNaN(Date.parse(r.updatedAt)) ? createdAt : Date.parse(r.updatedAt)
          return {
            id: r.id,
            title: r.title,
            createdAt,
            updatedAt,
          }
        })
      )
    } catch {
      // ignore
    }
  }, [demoMode, projectId])

  useEffect(() => {
    void refreshStatus()
  }, [refreshStatus])

  useEffect(() => {
    if (configured) void loadThreads()
  }, [configured, loadThreads])

  // Cleanup any in-flight stream on unmount
  useEffect(() => {
    return () => {
      activeRequestRef.current?.cancel()
    }
  }, [])

  // Reset copy-transcript checkmark after 1.6s
  useEffect(() => {
    if (!copiedTranscript) return
    const id = window.setTimeout(() => setCopiedTranscript(false), 1600)
    return () => window.clearTimeout(id)
  }, [copiedTranscript])

  // Escape closes any open panel overlay or threads drawer
  useEffect(() => {
    if (!threadsOpen && !traceOpen && !configOpen) return
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return
      if (configOpen) {
        e.preventDefault()
        e.stopPropagation()
        setConfigError(null)
        setConfigOpen(false)
        return
      }
      if (traceOpen) {
        e.preventDefault()
        e.stopPropagation()
        setTraceOpen(false)
        return
      }
      if (threadsOpen) {
        e.preventDefault()
        e.stopPropagation()
        setThreadsOpen(false)
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [configOpen, threadsOpen, traceOpen])

  // Auto-scroll to bottom while following
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    if (follows) {
      el.scrollTop = el.scrollHeight
    }
    const fromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
    setOverflows(fromBottom > 36)
  }, [turns, follows])

  const syncActiveFromScroll = useCallback(
    (el: HTMLDivElement) => {
      if (turns.length === 0) return
      const threshold = el.scrollTop + 32
      let idx = 0
      for (let i = 0; i < turns.length; i++) {
        const node = turnRefs.current.get(turns[i].id)
        if (node && node.offsetTop <= threshold) idx = i
      }
      setActiveIndex(idx)
    },
    [turns]
  )

  const jumpToTurn = useCallback(
    (index: number) => {
      const el = scrollRef.current
      const target = turns[index]
      if (!el || !target) return
      const node = turnRefs.current.get(target.id)
      setActiveIndex(index)
      setFollows(false)
      el.scrollTop = node ? Math.max(0, node.offsetTop - 8) : 0
      setOverflows(el.scrollHeight - el.scrollTop - el.clientHeight > 36)
    },
    [turns]
  )

  const selectThread = useCallback(
    async (threadId: string) => {
      activeRequestRef.current?.cancel()
      setActiveThreadId(threadId)
      scrollFade.reset()
      if (!expanded) setThreadsOpen(false)
      if (demoMode) {
        setTurns(demoStoreRef.current.turnsByThread[threadId] ?? [])
        setFollows(true)
        return
      }
      try {
        const raw = await getOpenUiMessages(threadId)
        setTurns(messagesToTurns(raw))
        setFollows(true)
      } catch {
        setTurns([])
      }
    },
    [demoMode, expanded, scrollFade]
  )

  const startNewChat = useCallback(() => {
    activeRequestRef.current?.cancel()
    setActiveThreadId(null)
    setTurns([])
    setActiveIndex(0)
    setFollows(true)
    setOverflows(false)
    scrollFade.reset()
    if (!expanded) setThreadsOpen(false)
    requestAnimationFrame(() => textareaRef.current?.focus())
  }, [expanded, scrollFade])

  const handleDeleteThread = useCallback(
    async (id: string) => {
      if (demoMode) {
        demoStoreRef.current.threads = demoStoreRef.current.threads.filter((t) => t.id !== id)
        delete demoStoreRef.current.turnsByThread[id]
        setThreads([...demoStoreRef.current.threads])
      } else {
        await deleteOpenUiThread(id).catch(() => {})
        await loadThreads()
      }
      if (activeThreadId === id) {
        setActiveThreadId(null)
        setTurns([])
      }
    },
    [activeThreadId, demoMode, loadThreads]
  )

  const stopActiveRun = useCallback(() => {
    activeRequestRef.current?.cancel()
  }, [])

  const sendMessage = useCallback(
    async (promptText: string) => {
      const clean = promptText.trim()
      if (!clean || busy) return
      setInput("")
      setFollows(true)
      setConfigOpen(false)
      setTraceOpen(false)

      const startedAt = Date.now()
      const turnId = `turn-${startedAt}-${Math.random().toString(36).slice(2, 7)}`
      const initialTurn: AgentTurnData = {
        id: turnId,
        question: clean,
        content: "",
        status: "running",
        startedAt,
        tools: [],
      }

      setTurns((prev) => [...prev, initialTurn])

      const patchTurn = (updater: (t: AgentTurnData) => AgentTurnData) => {
        setTurns((prev) => prev.map((t) => (t.id === turnId ? updater(t) : t)))
      }

      // Demo mode streaming simulation
      if (demoMode) {
        let tid = activeThreadId
        if (!tid) {
          tid = `demo-${Date.now()}`
          const now = Date.now()
          const newThread: ThreadItem = {
            id: tid,
            title: makeTitle(clean),
            createdAt: now,
            updatedAt: now,
          }
          demoStoreRef.current.threads = [newThread, ...demoStoreRef.current.threads]
          setThreads([...demoStoreRef.current.threads])
          setActiveThreadId(tid)
        }

        let cancelled = false
        activeRequestRef.current = {
          requestId: turnId,
          cancel: () => {
            cancelled = true
            patchTurn((t) =>
              t.status === "running"
                ? { ...t, status: "stopped", elapsedMs: Date.now() - t.startedAt }
                : t
            )
            activeRequestRef.current = null
          },
        }

        const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
        patchTurn((t) => ({
          ...t,
          tools: [...t.tools, { id: "c1", name: "overview", args: '{"depth":2}', status: "running" }],
        }))
        await wait(320)
        if (cancelled) return
        patchTurn((t) => ({
          ...t,
          tools: t.tools.map((s) => (s.id === "c1" ? { ...s, status: "done" } : s)),
        }))
        patchTurn((t) => ({
          ...t,
          tools: [...t.tools, { id: "c2", name: "hubs", args: '{"limit":6}', status: "running" }],
        }))
        await wait(320)
        if (cancelled) return
        patchTurn((t) => ({
          ...t,
          tools: t.tools.map((s) => (s.id === "c2" ? { ...s, status: "done" } : s)),
        }))

        const lines = DEMO_OPENUI_REPLY.split("\n")
        let acc = ""
        for (const line of lines) {
          if (cancelled) return
          acc += `${line}\n`
          const snapshot = acc
          patchTurn((t) => ({ ...t, content: snapshot }))
          await wait(45)
        }
        if (cancelled) return
        const finalElapsed = Date.now() - startedAt
        patchTurn((t) => ({ ...t, status: "done", elapsedMs: finalElapsed }))
        activeRequestRef.current = null
        return
      }

      // Real Tauri backend streaming
      if (!projectId) {
        patchTurn((t) => ({
          ...t,
          status: "error",
          error: "Open a project before starting an Assistant conversation.",
          elapsedMs: Date.now() - startedAt,
        }))
        return
      }

      let tid = activeThreadId
      if (!tid) {
        try {
          const rec = await createOpenUiThread(projectId, makeTitle(clean))
          tid = rec.id
          setActiveThreadId(tid)
          void loadThreads()
        } catch (err) {
          patchTurn((t) => ({
            ...t,
            status: "error",
            error: err instanceof Error ? err.message : String(err),
            elapsedMs: Date.now() - startedAt,
          }))
          return
        }
      }

      const requestId =
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2)}`

      let unlisten: (() => void) | null = null
      let closed = false

      const finish = () => {
        if (unlisten) {
          unlisten()
          unlisten = null
        }
        if (activeRequestRef.current?.requestId === requestId) {
          activeRequestRef.current = null
        }
      }

      activeRequestRef.current = {
        requestId,
        cancel: () => {
          if (closed) return
          closed = true
          finish()
          void cancelOpenUiChat(requestId)
          patchTurn((t) =>
            t.status === "running"
              ? { ...t, status: "stopped", elapsedMs: Date.now() - t.startedAt }
              : t
          )
        },
      }

      try {
        unlisten = await listen<OpenUiChunkEvent>(`openui:chunk:${requestId}`, (event) => {
          if (closed) return
          const payload = event.payload
          if (payload.kind === "tool_start" && payload.id) {
            const step: AgentToolStep = {
              id: payload.id,
              name: payload.name ?? "tool",
              args: payload.arguments,
              status: "running",
              startedAt: Date.now(),
            }
            patchTurn((t) => ({ ...t, tools: [...t.tools, step] }))
          } else if (payload.kind === "tool_result" && payload.id) {
            const outText = payload.content ?? ""
            const isErr = outText.trimStart().startsWith('{"error"')
            patchTurn((t) => ({
              ...t,
              tools: t.tools.map((s) =>
                s.id === payload.id
                  ? {
                      ...s,
                      status: isErr ? "error" : "done",
                      output: outText,
                      outputBytes: outText.length,
                      durationMs: s.startedAt ? Math.max(1, Date.now() - s.startedAt) : undefined,
                    }
                  : s
              ),
            }))
          } else if (payload.kind === "chunk" && payload.data) {
            const delta = (payload.data as { choices?: { delta?: { content?: string } }[] })
              .choices?.[0]?.delta?.content
            if (delta) {
              patchTurn((t) => ({ ...t, content: t.content + delta }))
            }
          } else if (payload.kind === "error") {
            closed = true
            finish()
            patchTurn((t) => ({
              ...t,
              status: "error",
              error: payload.message || "Model request failed.",
              elapsedMs: Date.now() - t.startedAt,
            }))
          } else if (payload.kind === "done") {
            closed = true
            finish()
            patchTurn((t) => ({
              ...t,
              status: "done",
              elapsedMs: Date.now() - t.startedAt,
            }))
          }
        })

        await startOpenUiChat({
          requestId,
          projectId,
          threadId: tid,
          model: modelRef.current,
          userMessage: { role: "user", content: clean },
        })
      } catch (err) {
        if (!closed) {
          closed = true
          finish()
          patchTurn((t) => ({
            ...t,
            status: "error",
            error: err instanceof Error ? err.message : String(err),
            elapsedMs: Date.now() - t.startedAt,
          }))
        }
      }
    },
    [activeThreadId, busy, demoMode, loadThreads, projectId]
  )

  const handleAction = useCallback(
    (event: ActionEvent) => {
      if (event.type === BuiltinActionType.ContinueConversation) {
        const msg =
          typeof event.params?.message === "string"
            ? event.params.message
            : event.humanFriendlyMessage || ""
        if (msg.trim()) void sendMessage(msg)
        return
      }
      if (event.type === BuiltinActionType.OpenUrl) {
        const url = typeof event.params?.url === "string" ? event.params.url : ""
        if (url) void openSafeUrl(url)
        return
      }
      if (event.type === "OpenFile") {
        const path = typeof event.params?.path === "string" ? event.params.path : ""
        if (path) {
          useEditorStore.getState().open(path)
          if (expanded) onToggleExpand()
        }
        return
      }
      if (event.type === "FocusBuilding") {
        const path = typeof event.params?.path === "string" ? event.params.path : ""
        if (path) {
          useEditorStore.getState().activate(null)
          useCityStore.getState().selectFile(path)
          if (expanded) onToggleExpand()
        }
        return
      }
      if (event.type === "RunSecurityScan") {
        onRunSecurityScan?.()
      }
    },
    [expanded, onToggleExpand, onRunSecurityScan, sendMessage]
  )

  const selectPreset = useCallback((preset: ProviderPreset) => {
    setPresetId(preset.id)
    setConfigError(null)
    setDiscoveredModels([])
    setShowOptionalToken(false)
    if (preset.baseUrl) setBaseUrlInput(preset.baseUrl)
    if (preset.model) setModelInput(preset.model)
  }, [])

  const handleDiscover = useCallback(async () => {
    setDiscovering(true)
    setConfigError(null)
    try {
      const { models } = await discoverOpenUiModels(baseUrlInput, apiKeyInput || undefined)
      setDiscoveredModels(models)
      if (models.length > 0 && !models.includes(modelInput)) {
        setModelInput(models[0])
      }
      if (models.length === 0) {
        setConfigError("Server responded, but no models were listed. Type the model name manually.")
      }
    } catch (err) {
      setConfigError(err instanceof Error ? err.message : String(err))
    } finally {
      setDiscovering(false)
    }
  }, [apiKeyInput, baseUrlInput, modelInput])

  const handleSaveConfig = useCallback(async () => {
    setSaving(true)
    setConfigError(null)
    try {
      if (demoMode) {
        setStatus({
          configured: true,
          provider: activePreset.provider,
          keySource: "none",
          baseUrl: baseUrlInput.trim() || activePreset.baseUrl || "",
          model:
            activePreset.provider === "demo"
              ? "Demo"
              : modelInput.trim() || activePreset.model || "hermes-agent",
          defaultModel: activePreset.model || "hermes-agent",
          hasDirectKey: false,
          hasGatewayKey: false,
          models: [],
        })
        setConfigOpen(false)
        setSaving(false)
        return
      }
      if (activePreset.provider === "demo") {
        await setOpenUiConfig({ provider: "demo" })
      } else if (activePreset.provider === "gateway") {
        if (!apiKeyInput.trim() && !status?.hasGatewayKey) {
          setConfigError("Paste a valid THESYS_API_KEY first.")
          setSaving(false)
          return
        }
        await setOpenUiConfig({
          provider: "gateway",
          apiKey: apiKeyInput.trim() || undefined,
        })
      } else {
        const cleanUrl = baseUrlInput.trim()
        const cleanModel = modelInput.trim()
        if (!cleanUrl) {
          setConfigError("Enter a Base URL (e.g. http://127.0.0.1:8080/v1).")
          setSaving(false)
          return
        }
        if (!cleanModel) {
          setConfigError("Enter a model ID (e.g. qwen2.5-coder or gemini-2.5-flash).")
          setSaving(false)
          return
        }
        const isLocal = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])/i.test(cleanUrl)
        if (!isLocal && activePreset.id !== "qwen-talos" && !apiKeyInput.trim() && !status?.hasDirectKey) {
          setConfigError("An API key is required for remote endpoints.")
          setSaving(false)
          return
        }
        await setOpenUiConfig({
          provider: "direct",
          baseUrl: cleanUrl,
          model: cleanModel,
          apiKey: apiKeyInput.trim() || undefined,
        })
      }
      setApiKeyInput("")
      setConfigOpen(false)
      await refreshStatus()
    } catch (err) {
      setConfigError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }, [
    activePreset.baseUrl,
    activePreset.id,
    activePreset.model,
    activePreset.provider,
    apiKeyInput,
    baseUrlInput,
    demoMode,
    modelInput,
    refreshStatus,
    status?.hasDirectKey,
    status?.hasGatewayKey,
  ])

  const handleClearKeys = useCallback(async () => {
    setSaving(true)
    setConfigError(null)
    try {
      await clearOpenUiApiKey()
      await refreshStatus()
    } catch (err) {
      setConfigError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }, [refreshStatus])

  const renderProviderForm = (showCancel: boolean) => (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-1.5">
        {PRESETS.map((p) => {
          const active = presetId === p.id
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => selectPreset(p)}
              className={`flex h-9 items-center justify-between gap-1.5 rounded-[10px] border px-2.5 text-left transition-colors ${
                active
                  ? "border-primary/60 bg-primary/10 text-text-primary"
                  : "border-separator-border bg-background-primary-default text-text-secondary hover:border-border-button-hover hover:bg-background-secondary-default hover:text-text-primary"
              }`}
            >
              <span className="truncate text-[12px] font-medium">{p.label}</span>
              <span
                className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                  active ? "bg-primary/20 text-text-primary" : "bg-background-tertiary-default text-text-tertiary"
                }`}
              >
                {p.badge}
              </span>
            </button>
          )
        })}
      </div>

      <p className="rounded-[10px] border border-separator-border bg-background-primary-default px-3 py-2 text-[11.5px] leading-relaxed text-text-tertiary">
        {activePreset.hint}
      </p>

      {activePreset.provider === "demo" ? null : activePreset.provider === "direct" ? (
        <div className="space-y-2.5">
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <label className="text-[11.5px] font-medium text-text-secondary">Base URL</label>
              {presetId === "qwen-local" && (
                <div className="flex items-center gap-1 text-[10.5px] text-text-tertiary">
                  <BuiButton variant="quiet" size="xs" onClick={() => setBaseUrlInput("http://127.0.0.1:8080/v1")} className="h-5 px-1.5 text-[10.5px]">
                    :8080
                  </BuiButton>
                  <BuiButton variant="quiet" size="xs" onClick={() => setBaseUrlInput("http://127.0.0.1:1234/v1")} className="h-5 px-1.5 text-[10.5px]">
                    :1234
                  </BuiButton>
                  <BuiButton variant="quiet" size="xs" onClick={() => setBaseUrlInput("http://127.0.0.1:11434/v1")} className="h-5 px-1.5 text-[10.5px]">
                    :11434
                  </BuiButton>
                </div>
              )}
            </div>
            <Input
              size="small"
              aria-label="Base URL"
              value={baseUrlInput}
              onChange={setBaseUrlInput}
              placeholder="http://127.0.0.1:8080/v1"
              inputClassName="text-[12px]"
            />
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <label className="text-[11.5px] font-medium text-text-secondary">Model</label>
              <BuiButton
                variant="quiet"
                size="xs"
                disabled={discovering}
                leadingIcon={discovering ? undefined : RefreshCwIcon}
                onClick={() => void handleDiscover()}
                className="h-5 px-1.5 text-[11px]"
              >
                {discovering && <SpinnerGlyph size="xs" />}
                Detect models
              </BuiButton>
            </div>
            {discoveredModels.length > 0 ? (
              <div className="flex flex-wrap gap-1">
                {discoveredModels.slice(0, 8).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setModelInput(m)}
                    className={cx(
"cursor-pointer rounded-md border px-2 py-0.5 text-[11px] transition-colors",
                      modelInput === m
                        ? "border-primary/60 bg-primary/10 text-text-primary"
                        : "border-separator-border bg-background-secondary-default/60 text-text-secondary hover:text-text-primary",
                    )}
                  >
                    {m}
                  </button>
                ))}
              </div>
            ) : (
              <Input
                size="small"
                aria-label="Model"
                value={modelInput}
                onChange={setModelInput}
                placeholder={activePreset.model ?? "qwen2.5-coder"}
                inputClassName="text-[12px]"
              />
            )}
          </div>

          {activePreset.needsKey || showOptionalToken ? (
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <label className="text-[11.5px] font-medium text-text-secondary">
                  {activePreset.needsKey ? "API Key" : "Auth token (optional)"}
                </label>
                {activePreset.needsKey && status?.hasDirectKey && (
                  <Chip variant="caption" color="lime" className="py-0 text-[10px]">
                    Saved
                  </Chip>
                )}
              </div>
              <Input
                size="small"
                type="password"
                aria-label={activePreset.needsKey ? "API Key" : "Auth token (optional)"}
                value={apiKeyInput}
                onChange={setApiKeyInput}
                placeholder={
                  activePreset.needsKey && status?.hasDirectKey
                    ? "Saved in keychain (paste to replace)…"
                    : activePreset.keyPlaceholder
                }
                inputClassName="text-[12px]"
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleSaveConfig()
                }}
              />
            </div>
          ) : (
            <BuiButton
              variant="quiet"
              size="xs"
              onClick={() => setShowOptionalToken(true)}
              className="h-auto px-1 py-0.5 text-[11.5px]"
            >
              + Add auth token (optional)
            </BuiButton>
          )}
        </div>
      ) : (
        <div className="space-y-2.5">
          <div className="rounded-[9px] border border-separator-border bg-background-primary-default px-2.5 py-2 text-[11px] text-text-secondary">
            pnpm dlx @openuidev/cli@latest generate-api-key
          </div>
          <Input
            size="small"
            type="password"
            aria-label="THESYS_API_KEY"
            value={apiKeyInput}
            onChange={setApiKeyInput}
            placeholder={status?.hasGatewayKey ? "Saved in keychain (paste to replace)…" : "Paste THESYS_API_KEY…"}
            inputClassName="text-[12px]"
            onKeyDown={(e) => {
              if (e.key === "Enter") void handleSaveConfig()
            }}
          />
          <div className="flex items-center justify-between text-[11.5px]">
            <BuiButton
              variant="quiet"
              size="xs"
              trailingIcon={ArrowUpRightIcon}
              onClick={() => void openSafeUrl("https://console.thesys.dev/keys")}
              className="px-1.5 text-[11.5px]"
            >
              Thesys Console
            </BuiButton>
            <BuiButton
              variant="quiet"
              size="xs"
              trailingIcon={ArrowUpRightIcon}
              onClick={() => void openSafeUrl("https://console.thesys.dev/byok")}
              className="px-1.5 text-[11.5px]"
            >
              BYOK Setup
            </BuiButton>
          </div>
        </div>
      )}

      {configError && (
        <p className="rounded-[8px] border border-border-error-default/30 bg-background-tertiary-error px-2.5 py-1.5 text-[11.5px] text-text-error-primary">
          {configError}
        </p>
      )}

      <div className="flex items-center gap-2 pt-1">
        {showCancel && (
          <BuiButton
            type="button"
            variant="secondary"
            size="small"
            disabled={saving}
            onClick={() => {
              setConfigError(null)
              setConfigOpen(false)
            }}
          >
            Cancel
          </BuiButton>
        )}
        <BuiButton
          type="button"
          variant="primary"
          size="small"
          disabled={saving}
          onClick={() => void handleSaveConfig()}
          className="flex-1"
        >
          {saving ? "Connecting…" : "Connect & Use"}
        </BuiButton>
        {activePreset.needsKey && (status?.hasDirectKey || status?.hasGatewayKey) && (
          <BuiButton
            type="button"
            variant="secondary"
            size="small"
            disabled={saving}
            onClick={() => void handleClearKeys()}
          >
            Clear key
          </BuiButton>
        )}
      </div>
    </div>
  )

  const copyTranscript = useCallback(() => {
    if (turns.length === 0) return
    const markdown = turns
      .map((t) => {
        const q = `**User:**\n${t.question.trim()}`
        const a = t.content.trim()
          ? `**Cody:**\n${t.content.trim()}`
          : t.status === "error"
            ? `**Cody:**\n_Error: ${t.error || "No response was returned."}_`
            : t.status === "stopped"
              ? "**Cody:**\n_Stopped before answering._"
              : ""
        return a ? `${q}\n\n${a}` : q
      })
      .join("\n\n---\n\n")
    void navigator.clipboard
      ?.writeText(markdown)
      .then(() => setCopiedTranscript(true))
      .catch(() => {})
  }, [turns])

  const renderThreadsList = () => {
    const query = threadSearch.trim().toLowerCase()
    const filteredThreads = query
      ? threads.filter((t) => t.title.toLowerCase().includes(query))
      : threads

    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex h-10 shrink-0 items-center justify-between border-b border-separator-border px-3">
          <span className="text-[12px] font-semibold text-text-primary">Threads</span>
          <div className="flex items-center gap-1">
            <BuiButton
              variant="quiet"
              size="xs"
              iconOnly
              leadingIcon={NotePencilIcon}
              onClick={startNewChat}
              title="New chat"
              aria-label="New chat"
            />
            {!expanded && (
              <CloseButton
                size="sm"
                onClick={() => setThreadsOpen(false)}
                title="Close threads"
                aria-label="Close threads"
              />
            )}
          </div>
        </div>
        <div className="shrink-0 border-b border-separator-border p-2">
          <Input
            size="small"
            leadingIcon={SearchIcon}
            value={threadSearch}
            onChange={setThreadSearch}
            placeholder="Search threads…"
            aria-label="Search threads"
            inputClassName="text-[12px]"
            trailingAddon={
              threadSearch ? (
                <CloseButton
                  size="2xs"
                  aria-label="Clear thread search"
                  onClick={() => setThreadSearch("")}
                  className="bg-transparent"
                />
              ) : undefined
            }
          />
        </div>
        <div className="scroll-thin min-h-0 flex-1 space-y-0.5 overflow-y-auto p-2">
          {threads.length === 0 ? (
            <p className="px-2 py-4 text-center text-[12px] text-text-tertiary">No threads yet.</p>
          ) : filteredThreads.length === 0 ? (
            <p className="px-2 py-4 text-center text-[12px] text-text-tertiary">No matching threads.</p>
          ) : (
            filteredThreads.map((t) => {
              const active = t.id === activeThreadId
              return (
                <div
                  key={t.id}
                  onClick={() => void selectThread(t.id)}
                  role="button"
                  tabIndex={0}
                  aria-current={active ? "page" : undefined}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault()
                      void selectThread(t.id)
                    }
                  }}
                  className={cx(
                    "group flex h-8 cursor-pointer items-center gap-2 rounded-[8px] px-2 text-[12.5px] transition-colors",
                    active
                      ? "bg-background-tertiary-default font-medium text-text-primary"
                      : "text-text-secondary hover:bg-background-primary-default hover:text-text-primary",
                  )}
                >
                  <AppIcon icon={ChatIcon} className="size-3.5 shrink-0 text-text-tertiary" />
                  <span className="min-w-0 flex-1 truncate">{t.title}</span>
                  <span className="shrink-0 text-[10.5px] tabular-nums text-text-tertiary group-hover:hidden">
                    {formatRelativeTime(t.updatedAt)}
                  </span>
                  <BuiButton
                    variant="quiet"
                    size="xs"
                    iconOnly
                    leadingIcon={Trash2Icon}
                    aria-label={`Delete ${t.title}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      void handleDeleteThread(t.id)
                    }}
                    className="hidden size-5 shrink-0 hover:text-text-error-primary group-hover:inline-flex"
                  />
                </div>
              )
            })
          )}
        </div>
      </div>
    )
  }

  const openAiSettings = useCallback(() => {
    window.dispatchEvent(new CustomEvent("codecity:open-settings", { detail: "ai" }))
  }, [])

  // Sync immediately when Cody AI model/provider settings are updated in Settings Modal.
  useEffect(() => {
    if (demoMode || !isTauri()) return
    const onAiConfigChanged = () => {
      void getOpenUiStatus()
        .then((s) => {
          setStatus(s)
          if (s.model) setSelectedModel(s.model)
          else if (s.models[0]) setSelectedModel(s.models[0].id)
        })
        .catch(() => {})
    }
    window.addEventListener("codecity:ai-config-changed", onAiConfigChanged)
    return () => window.removeEventListener("codecity:ai-config-changed", onAiConfigChanged)
  }, [demoMode])

  return (
    <ThemeProvider mode={resolvedTheme} lightTheme={codecityLight} darkTheme={codecityDark}>
      <div className="cc-agent-panel relative flex h-full min-h-0 flex-col bg-background-primary-default text-text-primary">
        {/* Clean unified 40px header — transparent Cody mascot on left, quiet actions on right */}
        <header className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-separator-border bg-background-primary-default px-3">
          <div className="flex min-w-0 items-center gap-2">
            <AssistantMascot className="size-5 shrink-0" />
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="shrink-0 text-[13px] font-semibold tracking-[-0.01em] text-text-primary">
                Cody
              </span>
              {activeThread && turns.length > 0 && (
                <>
                  <span className="shrink-0 text-[12px] text-text-tertiary" aria-hidden="true">
                    /
                  </span>
                  <span
                    title={activeThread.title}
                    className="min-w-0 truncate text-[12px] font-normal text-text-secondary"
                  >
                    {activeThread.title}
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-0.5">
            {turns.length > 0 && (
              <BuiButton
                variant="quiet"
                size="xs"
                iconOnly
                leadingIcon={copiedTranscript ? CheckIcon : CopyIcon}
                onClick={copyTranscript}
                title={copiedTranscript ? "Copied transcript" : "Copy transcript"}
                aria-label={copiedTranscript ? "Copied transcript" : "Copy transcript"}
                className={copiedTranscript ? "text-state-success-text" : undefined}
              />
            )}
            {configured && (
              <>
                <BuiButton
                  variant="quiet"
                  size="xs"
                  iconOnly
                  leadingIcon={NotePencilIcon}
                  onClick={startNewChat}
                  title="New chat"
                  aria-label="New chat"
                />
                <BuiButton
                  variant="quiet"
                  size="xs"
                  iconOnly
                  leadingIcon={HistoryIcon}
                  onClick={() => {
                    setConfigOpen(false)
                    setTraceOpen(false)
                    setThreadsOpen((v) => !v)
                  }}
                  aria-label={threadsOpen ? "Hide threads" : "Show threads"}
                  aria-pressed={threadsOpen}
                  title="Thread history"
                  className={threadsOpen ? "bg-background-tertiary-default text-text-primary" : undefined}
                />
              </>
            )}

            {desktop && (
              <>
                <BuiButton
                  variant="quiet"
                  size="xs"
                  iconOnly
                  leadingIcon={PulseIcon}
                  onClick={() => {
                    setConfigOpen(false)
                    setThreadsOpen(false)
                    setTraceOpen((v) => !v)
                  }}
                  title="Trace: timings per round and tool"
                  aria-label="Trace"
                  aria-pressed={traceOpen}
                  className={traceOpen ? "bg-background-tertiary-default text-text-primary" : undefined}
                />
                <BuiButton
                  variant="quiet"
                  size="xs"
                  iconOnly
                  leadingIcon={SettingsIcon}
                  onClick={openAiSettings}
                  title="Cody model settings"
                  aria-label="Cody model settings"
                />
              </>
            )}

            <span className="mx-1 h-3.5 w-px bg-separator-border" aria-hidden="true" />

            <BuiButton
              variant="quiet"
              size="xs"
              iconOnly
              leadingIcon={expanded ? CollapseIcon : ExpandIcon}
              onClick={onToggleExpand}
              title={expanded ? "Dock to side panel" : "Expand full width"}
              aria-label={expanded ? "Dock to side panel" : "Expand full width"}
            />
            <BuiButton
              variant="quiet"
              size="xs"
              iconOnly
              leadingIcon={XIcon}
              onClick={onClose}
              title="Close Cody (⌘J)"
              aria-label="Close Cody"
            />
          </div>
        </header>

        {/* Trace overlay */}
        {traceOpen && desktop && (
          <AssistantTrace
            demoEvents={demoMode ? DEMO_TRACE_EVENTS : undefined}
            onClose={() => setTraceOpen(false)}
            className="absolute inset-x-0 top-10 bottom-0 z-30"
          />
        )}

        {/* Model & Provider switcher overlay */}
        {configOpen && desktop && configured && (
          <div className="absolute inset-x-0 top-10 bottom-0 z-30 flex flex-col overflow-hidden bg-background-primary-default">
            <div className="flex h-10 shrink-0 items-center justify-between border-b border-separator-border px-3.5">
              <div className="flex items-center gap-2">
                <AppIcon icon={SparkleIcon} className="size-3.5 text-primary" />
                <span className="text-[12.5px] font-semibold text-text-primary">Model & Provider</span>
              </div>
              <BuiButton
                variant="quiet"
                size="small"
                iconOnly
                leadingIcon={XIcon}
                aria-label="Close provider settings"
                onClick={() => {
                  setConfigError(null)
                  setConfigOpen(false)
                }}
              />
            </div>
            <div className="scroll-thin min-h-0 flex-1 overflow-y-auto p-3.5">
              <div className="mx-auto max-w-[440px]">{renderProviderForm(true)}</div>
            </div>
          </div>
        )}

        {/* Main body */}
        {!desktop ? (
          <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
            <div className="flex size-10 items-center justify-center rounded-xl border border-separator-border bg-background-secondary-default">
              <AppIcon icon={SparkleIcon} className="size-5 text-primary" />
            </div>
            <h3 className="mt-3 text-[13.5px] font-semibold text-text-primary">Desktop App Required</h3>
            <p className="mt-1.5 max-w-[260px] text-[12px] leading-relaxed text-text-tertiary">
              Agentcity Assistant runs through the native desktop backend so your endpoints and keys stay local.
            </p>
          </div>
        ) : status === null ? (
          <div className="flex flex-1 items-center justify-center p-6">
            <Loader size="sm" text="Loading Assistant…" />
          </div>
        ) : !configured ? (
          <div className="scroll-thin flex flex-1 flex-col items-center justify-center overflow-y-auto p-5">
            <div className="w-full max-w-[360px] rounded-[16px] border border-separator-border bg-background-secondary-default p-4 shadow-sm">
              <div className="mb-3.5 flex items-center gap-2.5">
                <AssistantMascot className="size-8 shrink-0 rounded-[8px]" />
                <div className="min-w-0">
                  <h3 className="text-[14px] font-semibold text-text-primary">Connect Assistant</h3>
                  <p className="text-[11.5px] text-text-tertiary">Choose a local agent, cloud model, or offline demo</p>
                </div>
              </div>
              {renderProviderForm(false)}
            </div>
          </div>
        ) : (
          <div className="relative flex min-h-0 flex-1 overflow-hidden">
            {/* Expanded mode: clean docked left threads sidebar */}
            {expanded && threadsOpen && (
              <aside className="flex w-[240px] shrink-0 flex-col border-r border-separator-border bg-background-secondary-default">
                {renderThreadsList()}
              </aside>
            )}

            {/* Docked mode: slide-over threads drawer */}
            {!expanded && (
              <>
                <div
                  aria-hidden="true"
                  onClick={() => setThreadsOpen(false)}
                  className={cx(
                    "absolute inset-0 z-20 bg-black/35 transition-opacity duration-250 ease-out",
                    threadsOpen ? "opacity-100" : "pointer-events-none opacity-0",
                  )}
                />
                <aside
                  aria-hidden={!threadsOpen}
                  inert={!threadsOpen}
                  className={cx(
                    "absolute inset-y-0 left-0 z-30 flex w-[260px] max-w-[82%] flex-col border-r border-separator-border bg-background-secondary-default shadow-lg transition-[transform,opacity] duration-250 ease-out",
                    threadsOpen
                      ? "translate-x-0 opacity-100"
                      : "pointer-events-none -translate-x-full opacity-0",
                  )}
                >
                  {renderThreadsList()}
                </aside>
              </>
            )}

            {/* Conversation stage */}
            <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
              <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
                <div
                  ref={scrollRef}
                  onWheel={(e) => {
                    if (e.deltaY < 0) setFollows(false)
                  }}
                  onScroll={(e) => {
                    scrollFade.onScroll(e)
                    const el = e.currentTarget
                    const fromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
                    setFollows(fromBottom <= 36)
                    setOverflows(fromBottom > 36)
                    syncActiveFromScroll(el)
                  }}
                  role="log"
                  aria-label="Agent conversation"
                  className={`scroll-thin min-h-0 flex-1 overflow-y-auto px-3.5 py-4 ${
                    !follows && overflows ? "cc-chat-has-more" : ""
                  }`}
                >
                  {turns.length === 0 ? (
                    <div className="mx-auto flex h-full max-w-[540px] flex-col items-center justify-center py-6 text-center">
                      <AssistantMascot className="size-10 rounded-[10px] shadow-sm" />
                      <h2 className="mt-3 text-[16px] font-semibold tracking-[-0.015em] text-text-primary">
                        {projectName}
                      </h2>
                      <p className="mt-1 max-w-[320px] text-[12.5px] leading-relaxed text-text-tertiary">
                        Explore architecture, call graphs, complexity hubs, and files with live interactive UI.
                      </p>

                      <div className="mt-5 grid w-full max-w-[380px] grid-cols-2 gap-1.5">
                        {STARTERS.map((s) => (
                          <BuiButton
                            key={s.label}
                            variant="secondary"
                            size="small"
                            leadingIcon={SparkleIcon}
                            onClick={() => void sendMessage(s.prompt)}
                            className="justify-start text-left text-[12px]"
                          >
                            <span className="truncate">{s.label}</span>
                          </BuiButton>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div
                      className={`mx-auto flex flex-col gap-4 ${
                        expanded ? "max-w-[740px]" : "w-full"
                      }`}
                    >
                      {turns.map((turn, idx) => (
                        <div
                          key={turn.id}
                          ref={(el) => {
                            if (el) turnRefs.current.set(turn.id, el)
                            else turnRefs.current.delete(turn.id)
                          }}
                        >
                          <AgentTurn
                            turn={turn}
                            latest={idx === turns.length - 1}
                            expanded={expanded}
                            onAction={handleAction}
                          />
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <ScrollFade progress={scrollFade.progress} surfaceClassName="from-background-primary-default" />

                {/* Right-edge scroll bookmarks */}
                {turns.length > 1 && (
                  <nav className="cc-bookmarks" aria-label="Scroll bookmarks">
                    {turns.map((t, i) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => jumpToTurn(i)}
                        title={t.question}
                        aria-label={`Jump to message ${i + 1}`}
                        aria-current={i === activeIndex ? "true" : undefined}
                        className={`cc-bookmark${i === activeIndex ? " is-active" : ""}`}
                      />
                    ))}
                  </nav>
                )}

                {/* Floating scroll-to-bottom pill */}
                {!follows && overflows && turns.length > 0 && (
                  <IconButton
                    icon={ArrowDownIcon}
                    size="small"
                    aria-label="Scroll to bottom"
                    title="Scroll to bottom"
                    onClick={() => {
                      const el = scrollRef.current
                      if (el) {
                        el.scrollTop = el.scrollHeight
                        syncActiveFromScroll(el)
                      }
                      setFollows(true)
                      setOverflows(false)
                    }}
                    className="absolute bottom-3 left-1/2 z-10 -translate-x-1/2 rounded-full shadow-lg"
                  />
                )}
              </div>

              {/* Message box */}
              <div className="shrink-0 bg-(--bg) px-2.5 pt-2 pb-2.5">
                <div className={cx("mx-auto", expanded ? "max-w-[740px]" : "w-full")}>
                  <ChatInput
                    ref={textareaRef}
                    value={input}
                    onChange={setInput}
                    onSend={() => {
                      const focus = attachedFiles.map((f) => `- ${f}`).join("\n")
                      setAttachedFiles([])
                      void sendMessage(focus ? `${input}\n\nFocus files:\n${focus}` : input)
                    }}
                    busy={busy}
                    onStop={stopActiveRun}
                    placeholder={`Ask Cody about ${projectName}…`}
                    files={filePaths}
                    commands={CHAT_COMMANDS}
                    attached={attachedFiles}
                    onAttachedChange={setAttachedFiles}
                    currentFile={selectedCityFile}
                    branch={branch}
                    contextPercent={Math.min(
                      99,
                      Math.round(
                        (turns.reduce((acc, t) => acc + t.question.length + t.content.length, input.length) / 4 / 32000) *
                          100,
                      ),
                    )}
                  />
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </ThemeProvider>
  )
}
