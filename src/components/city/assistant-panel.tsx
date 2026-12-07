"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  AgentInterface,
  openAIAdapter,
  openAIMessageFormat,
  type ChatLLM,
  type ChatStorage,
  type Thread,
} from "@openuidev/react-ui"
import { BuiltinActionType, type ActionEvent } from "@openuidev/react-lang"
import { listen } from "@tauri-apps/api/event"
import { open as openExternal } from "@tauri-apps/plugin-shell"
import {
  ArrowUpRightIcon,
  CollapseIcon,
  ExpandIcon,
  KeyIcon,
  RefreshCwIcon,
  SparkleIcon,
  XIcon,
} from "@/components/ui/icons"
import { AppIcon } from "@/components/ui/app-icon"
import { AgentThinking } from "@/components/application/agent-thinking/agent-thinking"
import { Chip } from "@/components/base/badges/chip"
import { StatusDot } from "@/components/base/badges/status-dot"
import { Button as BuiButton } from "@/components/base/buttons/button"
import { library } from "@/lib/openui"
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
  updateOpenUiThread,
  type OpenUiStatus,
} from "@/lib/tauri"
import { useCityStore } from "./use-city-store"
import { useEditorStore } from "./use-editor-store"

interface OpenUiChunkEvent {
  kind: "chunk" | "tool" | "error" | "done"
  data?: unknown
  name?: string
  errorType?: string
  message?: string
}

interface ProviderPreset {
  id: string
  label: string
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
    provider: "direct",
    baseUrl: "http://127.0.0.1:8642/v1",
    model: "hermes-agent",
    keyPlaceholder: "Optional Hermes bearer token",
    needsKey: false,
    hint: "Connects to your local Hermes Gateway (127.0.0.1:8642) and renders interactive OpenUI & BoardUI artifacts for your codebase.",
  },
  {
    id: "demo",
    label: "Built-in Demo",
    provider: "demo",
    needsKey: false,
    hint: "Instant offline mode: queries your real project snapshot in Rust and streams live OpenUI Mermaid diagrams, hotspots, and clickable file cards.",
  },
  {
    id: "qwen-local",
    label: "Qwen Local",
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
    provider: "gateway",
    keyPlaceholder: "Paste THESYS_API_KEY…",
    needsKey: true,
    hint: "Routes through api.thesys.dev with live UI Autofix, 15+ providers, and BYOK on the free tier.",
  },
]

const STARTERS = [
  {
    displayText: "Map core architecture",
    prompt: "Give me an architecture overview of this project with a Mermaid diagram and key entrypoint file cards.",
  },
  {
    displayText: "Find top complexity hubs",
    prompt: "Find the top 6 highest-complexity and highest-fan-in files and render a breakdown chart plus clickable file cards.",
  },
  {
    displayText: "Trace startup flow",
    prompt: "Trace the main application startup flow across files and explain each step visually.",
  },
  {
    displayText: "Highlight audit risks",
    prompt: "Inspect the largest and most coupled modules and summarize potential maintainability or security hotspots.",
  },
]

function extractTitle(firstMessage: { content?: unknown }): string {
  const c = firstMessage?.content
  let raw = ""
  if (typeof c === "string") {
    raw = c
  } else if (Array.isArray(c)) {
    raw = c
      .map((part) => (typeof part === "object" && part && "text" in part ? String((part as { text?: unknown }).text ?? "") : ""))
      .join(" ")
  }
  const clean = raw.replace(/\s+/g, " ").trim()
  if (!clean) return "New thread"
  return clean.length > 52 ? `${clean.slice(0, 51)}…` : clean
}

function toThread(rec: { id: string; title: string; createdAt: string }): Thread {
  const ts = Date.parse(rec.createdAt)
  return {
    id: rec.id,
    title: rec.title,
    createdAt: Number.isNaN(ts) ? Date.now() : ts,
  }
}

async function openSafeUrl(url: string) {
  if (!/^https:\/\//i.test(url)) return
  if (isTauri()) {
    await openExternal(url)
  } else {
    window.open(url, "_blank", "noopener,noreferrer")
  }
}

function guessPresetId(status: OpenUiStatus | null): string {
  if (!status || !status.configured) return "hermes"
  if (status.provider === "demo") return "demo"
  if (status.provider === "gateway") return "gateway"
  const u = status.baseUrl.toLowerCase()
  if (u.includes(":8642")) return "hermes"
  if (u.includes("generativelanguage.googleapis.com")) return "gemini"
  return "qwen-local"
}

export interface AssistantPanelProps {
  projectId?: string
  projectName: string
  expanded: boolean
  onToggleExpand: () => void
  onClose: () => void
  onRunSecurityScan?: () => void
}

export function AssistantPanel({
  projectId,
  projectName,
  expanded,
  onToggleExpand,
  onClose,
  onRunSecurityScan,
}: AssistantPanelProps) {
  const [status, setStatus] = useState<OpenUiStatus | null>(null)
  const [selectedModel, setSelectedModel] = useState("hermes-agent")
  const [configOpen, setConfigOpen] = useState(false)
  const [presetId, setPresetId] = useState("hermes")
  const [baseUrlInput, setBaseUrlInput] = useState("http://127.0.0.1:8642/v1")
  const [modelInput, setModelInput] = useState("hermes-agent")
  const [apiKeyInput, setApiKeyInput] = useState("")
  const [showOptionalToken, setShowOptionalToken] = useState(false)
  const [discoveredModels, setDiscoveredModels] = useState<string[]>([])
  const [discovering, setDiscovering] = useState(false)
  const [saving, setSaving] = useState(false)
  const [configError, setConfigError] = useState<string | null>(null)
  const [activeTool, setActiveTool] = useState<string | null>(null)
  const modelRef = useRef(selectedModel)
  modelRef.current = selectedModel

  const activePreset = useMemo(
    () => PRESETS.find((p) => p.id === presetId) ?? PRESETS[0],
    [presetId]
  )

  const refreshStatus = useCallback(async () => {
    const next = await getOpenUiStatus()
    setStatus(next)
    setPresetId(guessPresetId(next))
    setBaseUrlInput(next.baseUrl)
    setModelInput(next.model)
    setSelectedModel(next.model || next.defaultModel)
  }, [])

  useEffect(() => {
    void refreshStatus()
  }, [refreshStatus])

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
        if (!isLocal && !apiKeyInput.trim() && !status?.hasDirectKey) {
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
  }, [activePreset.provider, apiKeyInput, baseUrlInput, modelInput, refreshStatus, status?.hasDirectKey, status?.hasGatewayKey])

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

  const llm = useMemo<ChatLLM>(() => {
    return {
      streamProtocol: openAIAdapter(),
      async send({ threadId, messages, signal }) {
        if (!projectId) {
          throw new Error("Open a project before starting an Assistant conversation.")
        }
        const apiMessages = openAIMessageFormat.toApi(messages)
        const lastMessage = Array.isArray(apiMessages)
          ? apiMessages[apiMessages.length - 1]
          : undefined
        if (!lastMessage) {
          throw new Error("Cannot send an empty message.")
        }

        const requestId =
          typeof crypto !== "undefined" && "randomUUID" in crypto
            ? crypto.randomUUID()
            : `${Date.now()}-${Math.random().toString(36).slice(2)}`

        const encoder = new TextEncoder()
        let unlisten: (() => void) | null = null
        let closed = false

        const cleanup = () => {
          if (unlisten) {
            unlisten()
            unlisten = null
          }
        }

        const stream = new ReadableStream<Uint8Array>({
          async start(controller) {
            const onAbort = () => {
              if (closed) return
              closed = true
              cleanup()
              void cancelOpenUiChat(requestId)
              try {
                controller.close()
              } catch {
                // already closed
              }
            }

            if (signal.aborted) {
              onAbort()
              return
            }
            signal.addEventListener("abort", onAbort, { once: true })

            try {
              unlisten = await listen<OpenUiChunkEvent>(`openui:chunk:${requestId}`, (event) => {
                if (closed) return
                const payload = event.payload
                if (payload.kind === "tool" && payload.name) {
                  setActiveTool(payload.name)
                } else if (payload.kind === "chunk" && payload.data) {
                  setActiveTool(null)
                  controller.enqueue(
                    encoder.encode(`data: ${JSON.stringify(payload.data)}\n\n`)
                  )
                } else if (payload.kind === "error") {
                  setActiveTool(null)
                  closed = true
                  signal.removeEventListener("abort", onAbort)
                  cleanup()
                  controller.error(
                    new Error(payload.message || "Model request failed.")
                  )
                } else if (payload.kind === "done") {
                  setActiveTool(null)
                  closed = true
                  signal.removeEventListener("abort", onAbort)
                  cleanup()
                  controller.enqueue(encoder.encode("data: [DONE]\n\n"))
                  controller.close()
                }
              })

              await startOpenUiChat({
                requestId,
                projectId,
                threadId,
                model: modelRef.current,
                userMessage: lastMessage,
              })
            } catch (err) {
              if (!closed) {
                closed = true
                signal.removeEventListener("abort", onAbort)
                cleanup()
                controller.error(err instanceof Error ? err : new Error(String(err)))
              }
            }
          },
          cancel() {
            if (!closed) {
              closed = true
              cleanup()
              void cancelOpenUiChat(requestId)
            }
          },
        })

        return new Response(stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        })
      },
    }
  }, [projectId])

  const storage = useMemo<ChatStorage | undefined>(() => {
    if (!projectId) return undefined
    return {
      thread: {
        async listThreads() {
          const rows = await listOpenUiThreads(projectId)
          return { threads: rows.map(toThread) }
        },
        async createThread(firstMessage) {
          const rec = await createOpenUiThread(projectId, extractTitle(firstMessage))
          return toThread(rec)
        },
        async getMessages(threadId) {
          const raw = await getOpenUiMessages(threadId)
          const visible = raw.filter((m) => {
            if (!m || typeof m !== "object") return false
            const role = (m as { role?: string }).role
            if (role === "tool") return false
            if (role === "assistant" && !(m as { content?: unknown }).content) return false
            return true
          })
          return openAIMessageFormat.fromApi(visible as never)
        },
        async updateThread(thread) {
          const rec = await updateOpenUiThread(thread.id, thread.title)
          return toThread(rec)
        },
        async deleteThread(id) {
          await deleteOpenUiThread(id)
        },
      },
    }
  }, [projectId])

  const handleAction = useCallback(
    (event: ActionEvent) => {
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
    [expanded, onToggleExpand, onRunSecurityScan]
  )

  const configured = status?.configured ?? false
  const desktop = isTauri()
  const resolvedTheme = useResolvedTheme()
  const openuiTheme = useMemo(
    () => ({ mode: resolvedTheme, lightTheme: codecityLight, darkTheme: codecityDark }),
    [resolvedTheme]
  )

  const renderProviderForm = (compact: boolean) => (
    <div className={compact ? "space-y-2.5" : "space-y-3"}>
      {/* Provider preset pills */}
      <div className="grid grid-cols-2 gap-1.5">
        {PRESETS.map((p, idx) => {
          const active = presetId === p.id
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => selectPreset(p)}
              className={`h-7 rounded-md border px-2 text-[11.5px] font-medium transition-colors ${
                idx === 0 ? "col-span-2" : ""
              } ${
                active
                  ? "border-primary/60 bg-primary/15 text-(--cream)"
                  : "border-(--border-pixel) bg-(--bg) text-(--muted) hover:border-(--border-light) hover:text-(--cream)"
              }`}
            >
              {p.label}
            </button>
          )
        })}
      </div>

      <p className="text-[11.5px] leading-relaxed text-(--muted)">{activePreset.hint}</p>

      {activePreset.provider === "demo" ? null : activePreset.provider === "direct" ? (
        <>
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <label className="text-[11px] font-medium text-(--cream-dark)">Base URL</label>
              {presetId === "qwen-local" && (
                <div className="flex items-center gap-1.5 text-[10.5px] text-(--muted)">
                  <button type="button" onClick={() => setBaseUrlInput("http://127.0.0.1:8080/v1")} className="hover:text-(--cream)">
                    :8080
                  </button>
                  <span>·</span>
                  <button type="button" onClick={() => setBaseUrlInput("http://127.0.0.1:1234/v1")} className="hover:text-(--cream)">
                    :1234
                  </button>
                  <span>·</span>
                  <button type="button" onClick={() => setBaseUrlInput("http://127.0.0.1:11434/v1")} className="hover:text-(--cream)">
                    :11434
                  </button>
                </div>
              )}
            </div>
            <input
              type="text"
              value={baseUrlInput}
              onChange={(e) => setBaseUrlInput(e.target.value)}
              placeholder="http://127.0.0.1:8080/v1"
              className="h-8 w-full rounded-md border border-(--border-light) bg-(--bg) px-2.5 font-mono text-[11.5px] text-(--cream) outline-none focus:border-primary"
            />
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <label className="text-[11px] font-medium text-(--cream-dark)">Model</label>
              <button
                type="button"
                disabled={discovering}
                onClick={() => void handleDiscover()}
                className="inline-flex items-center gap-1 text-[11px] text-(--muted) hover:text-(--cream) disabled:opacity-50"
              >
                <AppIcon icon={RefreshCwIcon} className={`size-3 ${discovering ? "animate-spin" : ""}`} />
                Detect models
              </button>
            </div>
            {discoveredModels.length > 0 ? (
              <select
                value={modelInput}
                onChange={(e) => setModelInput(e.target.value)}
                className="h-8 w-full rounded-md border border-(--border-light) bg-(--bg) px-2 font-mono text-[11.5px] text-(--cream) outline-none focus:border-primary"
              >
                {discoveredModels.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            ) : (
              <input
                type="text"
                value={modelInput}
                onChange={(e) => setModelInput(e.target.value)}
                placeholder={activePreset.model ?? "qwen2.5-coder"}
                className="h-8 w-full rounded-md border border-(--border-light) bg-(--bg) px-2.5 font-mono text-[11.5px] text-(--cream) outline-none focus:border-primary"
              />
            )}
          </div>

          {activePreset.needsKey || showOptionalToken ? (
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <label className="text-[11px] font-medium text-(--cream-dark)">
                  {activePreset.needsKey ? "API Key" : "Auth token (optional)"}
                </label>
                {activePreset.needsKey && status?.hasDirectKey && (
                  <Chip variant="caption" color="lime" className="py-0 text-[10px]">
                    Saved
                  </Chip>
                )}
              </div>
              <input
                type="password"
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
                placeholder={
                  activePreset.needsKey && status?.hasDirectKey
                    ? "Saved in keychain (paste to replace)…"
                    : activePreset.keyPlaceholder
                }
                className="h-8 w-full rounded-md border border-(--border-light) bg-(--bg) px-2.5 font-mono text-[11.5px] text-(--cream) outline-none focus:border-primary"
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleSaveConfig()
                }}
              />
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setShowOptionalToken(true)}
              className="text-[11px] text-(--muted) underline-offset-2 hover:text-(--cream) hover:underline"
            >
              + Add auth token (optional)
            </button>
          )}
        </>
      ) : (
        <>
          <div className="rounded-md border border-(--border-pixel) bg-(--bg) px-2.5 py-1.5 font-mono text-[11px] text-(--cream-dark)">
            pnpm dlx @openuidev/cli@latest generate-api-key
          </div>
          <input
            type="password"
            value={apiKeyInput}
            onChange={(e) => setApiKeyInput(e.target.value)}
            placeholder={status?.hasGatewayKey ? "Saved in keychain (paste to replace)…" : "Paste THESYS_API_KEY…"}
            className="h-8 w-full rounded-md border border-(--border-light) bg-(--bg) px-2.5 font-mono text-[11.5px] text-(--cream) outline-none focus:border-primary"
            onKeyDown={(e) => {
              if (e.key === "Enter") void handleSaveConfig()
            }}
          />
          <div className="flex items-center justify-between text-[11px]">
            <button
              type="button"
              onClick={() => void openSafeUrl("https://console.thesys.dev/keys")}
              className="inline-flex items-center gap-1 text-(--muted) hover:text-(--cream)"
            >
              Thesys Console <AppIcon icon={ArrowUpRightIcon} className="size-3" />
            </button>
            <button
              type="button"
              onClick={() => void openSafeUrl("https://console.thesys.dev/byok")}
              className="inline-flex items-center gap-1 text-(--muted) hover:text-(--cream)"
            >
              BYOK Setup <AppIcon icon={ArrowUpRightIcon} className="size-3" />
            </button>
          </div>
        </>
      )}

      {configError && <p className="text-[11px] text-(--sev-high)">{configError}</p>}

      <div className="flex items-center gap-1.5">
        <BuiButton
          type="button"
          variant="primary"
          size="small"
          disabled={saving}
          onClick={() => void handleSaveConfig()}
          className="flex-1"
        >
          {saving ? "Saving…" : "Connect & Use"}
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

  return (
    <div
      className={`cc-openui-shell flex h-full min-h-0 flex-col bg-(--bg) text-(--cream) ${
        expanded ? "cc-openui-expanded" : "cc-openui-docked"
      }`}
    >
      {/* Compact native header */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-(--border-pixel) px-3">
        <div className="flex min-w-0 items-center gap-2">
          <AppIcon icon={SparkleIcon} className="size-3.5 text-primary" />
          <span className="truncate text-[12.5px] font-medium text-(--cream)">Assistant</span>
          {configured && !activeTool && <StatusDot color="green" halo />}
          {activeTool && (
            <AgentThinking
              variant="wave"
              tone="primary"
              label={`Running ${activeTool}…`}
              className="scale-90"
            />
          )}
        </div>

        <div className="flex items-center gap-1">
          {configured && status?.provider === "gateway" && status.models.length > 0 && (
            <select
              aria-label="Model"
              value={selectedModel}
              onChange={(e) => setSelectedModel(e.target.value)}
              className="h-6 max-w-[140px] truncate rounded-md border border-(--border-pixel) bg-(--bg-card) px-1.5 text-[11px] text-(--cream-dark) outline-none hover:border-(--border-light)"
            >
              {status.models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          )}
          {configured && (status?.provider === "direct" || status?.provider === "demo") && (
            <button
              type="button"
              onClick={() => setConfigOpen((v) => !v)}
              title={status.provider === "demo" ? "Built-in Demo (click to switch model)" : `${status.baseUrl} · ${status.model}`}
              className="h-6 max-w-[140px] truncate rounded-md border border-(--border-pixel) bg-(--bg-card) px-2 font-mono text-[10.5px] text-(--cream-dark) transition-colors hover:border-(--border-light) hover:text-(--cream)"
            >
              {status.provider === "demo" ? "Demo" : status.model}
            </button>
          )}

          {desktop && (
            <button
              type="button"
              onClick={() => setConfigOpen((v) => !v)}
              title="Model & provider settings"
              aria-label="Model & provider settings"
              aria-pressed={configOpen}
              className="flex size-6 items-center justify-center rounded-md text-(--muted) transition-colors hover:bg-(--bg-raised) hover:text-(--cream) aria-pressed:bg-(--bg-raised) aria-pressed:text-(--cream)"
            >
              <AppIcon icon={KeyIcon} className="size-3.5" />
            </button>
          )}

          <button
            type="button"
            onClick={onToggleExpand}
            title={expanded ? "Dock to side panel" : "Expand full width"}
            aria-label={expanded ? "Dock to side panel" : "Expand full width"}
            className="flex size-6 items-center justify-center rounded-md text-(--muted) transition-colors hover:bg-(--bg-raised) hover:text-(--cream)"
          >
            <AppIcon icon={expanded ? CollapseIcon : ExpandIcon} className="size-3.5" />
          </button>

          <button
            type="button"
            onClick={onClose}
            title="Close Assistant (⌘J)"
            aria-label="Close Assistant"
            className="flex size-6 items-center justify-center rounded-md text-(--muted) transition-colors hover:bg-(--bg-raised) hover:text-(--cream)"
          >
            <AppIcon icon={XIcon} className="size-3.5" />
          </button>
        </div>
      </div>

      {/* Inline provider config drawer */}
      {configOpen && desktop && configured && (
        <div className="shrink-0 border-b border-(--border-pixel) bg-(--bg-card) p-3">
          {renderProviderForm(true)}
        </div>
      )}

      {/* Main content */}
      {!desktop ? (
        <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
          <div className="flex size-10 items-center justify-center rounded-xl border border-(--border-pixel) bg-(--bg-card)">
            <AppIcon icon={SparkleIcon} className="size-5 text-primary" />
          </div>
          <h3 className="mt-3 text-[13.5px] font-medium text-(--cream)">Desktop App Required</h3>
          <p className="mt-1.5 max-w-[260px] text-[12px] leading-relaxed text-(--muted)">
            CodeCity Assistant runs through the native desktop backend so your endpoints and keys stay local.
          </p>
        </div>
      ) : !configured ? (
        <div className="flex flex-1 flex-col items-center justify-center overflow-y-auto p-5">
          <div className="w-full max-w-[340px] rounded-xl border border-(--border-pixel) bg-(--bg-card) p-4">
            <div className="mb-3 flex items-center gap-2">
              <div className="flex size-8 items-center justify-center rounded-lg bg-primary/15 text-primary">
                <AppIcon icon={SparkleIcon} className="size-4" />
              </div>
              <div>
                <h3 className="text-[13.5px] font-medium text-(--cream)">Connect Model</h3>
                <p className="text-[11.5px] text-(--muted)">Hermes Agent, Qwen, Gemini, or OpenUI Gateway</p>
              </div>
            </div>
            {renderProviderForm(false)}
          </div>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-hidden">
          <AgentInterface
            key={`${projectId ?? "none"}-${status?.provider}-${status?.model}`}
            llm={llm}
            storage={storage}
            componentLibrary={library}
            onAction={handleAction}
            theme={openuiTheme}
            agentName={`CodeCity · ${projectName}`}
            starters={STARTERS}
            starterVariant="short"
          >
            <AgentInterface.Welcome
              title={projectName}
              description="Explore architecture, call graphs, complexity hubs, and files with live interactive UI."
            />
          </AgentInterface>
        </div>
      )}
    </div>
  )
}
