"use client"

import { useCallback, useEffect, useState } from "react"
import { Chip } from "@/components/base/badges/chip"
import { StatusDot } from "@/components/base/badges/status-dot"
import { Button } from "@/components/base/buttons/button"
import { Input } from "@/components/base/input/input"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/base/segmented-control/segmented-control"
import { SpinnerGlyph } from "@/components/base/spinner/spinner"
import { SwitchCard } from "@/components/base/switch/switch-card"
import { AssistantMascot } from "@/components/logo"
import { AppIcon } from "@/components/ui/app-icon"
import {
  CheckIcon,
  FolderTreeIcon,
  PaletteIcon,
  RefreshCwIcon,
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
  getOpenUiStatus,
  isTauri,
  setOpenUiConfig,
  type OpenUiStatus,
} from "@/lib/tauri"
import { DISTRICT_PALETTE as P } from "@/lib/theme"
import { cx } from "@/utils/cx"
import { FileIcon } from "./file-icons"

export type SettingsTab = "appearance" | "explorer" | "ai"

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

export function SettingsPanel({ initialTab = "appearance" }: { initialTab?: SettingsTab }) {
  const [tab, setTab] = useState<SettingsTab>(initialTab)
  const appearance = useSettings((s) => s.appearance)
  const setAppearance = useSettings((s) => s.setAppearance)
  const terrainStyle = useSettings((s) => s.terrainStyle)
  const setTerrainStyle = useSettings((s) => s.setTerrainStyle)
  const islandLayout = useSettings((s) => s.islandLayout)
  const setIslandLayout = useSettings((s) => s.setIslandLayout)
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

  useEffect(() => {
    setTab(initialTab)
  }, [initialTab])

  const navItems: { id: SettingsTab; label: string; icon: "palette" | "explorer" | "cody" }[] = [
    { id: "appearance", label: "Appearance", icon: "palette" },
    { id: "explorer", label: "Explorer", icon: "explorer" },
    { id: "ai", label: "Cody AI", icon: "cody" },
  ]

  return (
    <div className="flex h-[520px] max-h-[76vh] min-h-0 overflow-hidden">
      {/* BoardUI Settings left navigation rail */}
      <nav
        aria-label="Settings sections"
        className="flex w-[168px] shrink-0 flex-col gap-0.5 border-r border-separator-border bg-background-secondary-default/40 p-2"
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
              {item.icon === "cody" ? (
                <AssistantMascot className="size-4" />
              ) : (
                <AppIcon
                  icon={item.icon === "palette" ? PaletteIcon : FolderTreeIcon}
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
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 scroll-thin">
        {tab === "appearance" && (
          <div className="space-y-5">
            <section>
              <SectionHeader title="Theme" description="Switch between system, light, or dark appearance." />
              <SegmentedControl
                aria-label="Appearance"
                variant="solid"
                selectedKeys={new Set([appearance])}
                onSelectionChange={(keys) => {
                  const first = [...keys][0]
                  if (typeof first === "string") setAppearance(first as Appearance)
                }}
                className="w-full"
              >
                {APPEARANCES.map((a) => (
                  <SegmentedControlItem key={a.key} id={a.key} className="flex-1 justify-center">
                    {a.label}
                  </SegmentedControlItem>
                ))}
              </SegmentedControl>
            </section>

            <section>
              <SectionHeader
                title="City terrain"
                description="Choose how the 3D city sits in the world — infinite ground or an island."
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
                      onClick={() => setTerrainStyle(t.key)}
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
                      if (typeof first === "string") setIslandLayout(first as IslandLayout)
                    }}
                    className="w-full"
                  >
                    {ISLAND_LAYOUTS.map((l) => (
                      <SegmentedControlItem key={l.key} id={l.key} className="flex-1 justify-center">
                        {l.label}
                      </SegmentedControlItem>
                    ))}
                  </SegmentedControl>
                  <SwitchCard
                    title="Trees & parks"
                    description="Show pocket parks, street trees, and coastal pines"
                    isSelected={showTrees}
                    onChange={setShowTrees}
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
          <div className="space-y-5">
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
          </div>
        )}

        {tab === "ai" && <CodyAiSettings />}
      </div>
    </div>
  )
}
