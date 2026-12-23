"use client"

import { useCallback, useEffect, useState, type ReactNode } from "react"
import { open as openExternal } from "@tauri-apps/plugin-shell"
import { Button } from "@/components/base/buttons/button"
import { InputBase } from "@/components/base/input/input"
import { SpinnerGlyph } from "@/components/base/spinner/spinner"
import { ChoiceMenu } from "@/components/ui/choice-menu"
import { ChevronDownIcon } from "@/components/ui/icons"
import {
  clearOpenUiApiKey,
  discoverOpenUiModels,
  getOpenUiStatus,
  isTauri,
  setOpenUiConfig,
  type OpenUiStatus,
} from "@/lib/tauri"
import { findLanguage, LANGUAGES } from "@/lib/languages"
import { useCodyName, useSettings } from "@/lib/settings"
import { PROVIDERS, providerInUse, type AiProvider } from "./ai-providers"
import { LookEditor } from "./look-editor"
import { LiveMascot } from "./mascot-sprite"
import { SpeechSettings } from "./speech-settings"
import { ChoiceRow, ProblemText, SettingGroup, SettingRow } from "./setting-rows"

const KEYS_PAGE = "https://console.thesys.dev/keys"
const OWN_KEYS_PAGE = "https://console.thesys.dev/byok"

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-12 items-center gap-4 px-4 py-1.5">
      <span className="w-16 shrink-0 text-[13px] text-text-primary">{label}</span>
      {children}
    </div>
  )
}

/** Who answers: its name, its face and its colour, which is also the light in its message box. */
function CodyLookSettings() {
  const cody = useSettings((s) => s.cody)
  const setCody = useSettings((s) => s.setCody)
  return (
    <section className="pb-4">
      <div className="flex items-center gap-4 px-4 pt-3 pb-4">
        <LiveMascot agentId="cody" color={cody.color} icon={cody.icon} size={64} />
        <InputBase
          aria-label="Name"
          value={cody.name}
          placeholder="Cody"
          maxLength={24}
          spellCheck={false}
          onChange={(e) => setCody({ name: e.target.value })}
          fieldClassName="max-w-[260px]"
        />
      </div>
      <LookEditor agentId="cody" look={cody} onChange={setCody} />
    </section>
  )
}

/** How the assistant looks and where it gets its answers from. */
export function AiSettings() {
  return (
    <>
      <CodyLookSettings />
      <ModelSettings />
      {isTauri() && <TranslationSettings />}
      <SpeechSettings />
    </>
  )
}

/** The language and the model of the Translate button above a Markdown file. */
function TranslationSettings() {
  const name = useCodyName()
  const { translateTo, setTranslateTo, translateModel, setTranslateModel } = useSettings()
  const [models, setModels] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  const findModels = async () => {
    setBusy(true)
    setProblem(null)
    try {
      const { provider, router, baseUrl } = await getOpenUiStatus()
      const found = await discoverOpenUiModels(provider === "router" ? { router: router ?? "" } : { baseUrl })
      setModels(found.models)
      if (found.models.length === 0) setProblem("The server answered but named no models.")
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="pt-7">
      <SettingGroup title="Translation">
        <SettingRow title="Translate Markdown into" description="One click on Translate above a file. The file itself stays as it is">
          <ChoiceMenu
            label="Translate Markdown into"
            align="end"
            value={translateTo || "ask"}
            groups={[
              { items: [{ key: "ask", label: "Ask every time" }] },
              { items: LANGUAGES.map(({ code, name: label }) => ({ key: code as string, label })) },
            ]}
            onChange={(code) => setTranslateTo(code === "ask" ? "" : code)}
          >
            <Button variant="secondary" size="small" trailingIcon={ChevronDownIcon}>
              {findLanguage(translateTo)?.name ?? "Ask every time"}
            </Button>
          </ChoiceMenu>
        </SettingRow>
        <SettingRow title="Translate with" description={translateModel ? `Instead of the model of ${name}` : "Choose another one when this model is slow or busy"}>
          {models.length > 0 ? (
            <ChoiceMenu
              label="Translate with"
              align="end"
              value={translateModel || "same"}
              groups={[
                { items: [{ key: "same", label: `Same as ${name}` }] },
                { items: models.map((model) => ({ key: model, label: model })) },
              ]}
              onChange={(model) => setTranslateModel(model === "same" ? "" : model)}
            >
              <Button variant="secondary" size="small" trailingIcon={ChevronDownIcon}>
                {translateModel || `Same as ${name}`}
              </Button>
            </ChoiceMenu>
          ) : (
            <>
              <span className="max-w-[220px] truncate text-[13px] text-text-tertiary">{translateModel || `Same as ${name}`}</span>
              <Button variant="secondary" size="small" disabled={busy} onClick={() => void findModels()}>
                {busy && <SpinnerGlyph size="xs" />}
                Find models
              </Button>
            </>
          )}
        </SettingRow>
        {problem && <ProblemText>{problem}</ProblemText>}
      </SettingGroup>
    </div>
  )
}

function ModelSettings() {
  const name = useCodyName()
  const desktop = isTauri()
  const [status, setStatus] = useState<OpenUiStatus | null>(null)
  const [provider, setProvider] = useState(PROVIDERS[0])
  const [baseUrl, setBaseUrl] = useState(PROVIDERS[0].baseUrl ?? "")
  const [model, setModel] = useState(PROVIDERS[0].model ?? "")
  const [router, setRouter] = useState("")
  const [apiKey, setApiKey] = useState("")
  const [models, setModels] = useState<string[]>([])
  const [busy, setBusy] = useState<"models" | "save" | null>(null)
  const routed = provider.provider === "router"
  const takesModel = routed || provider.provider === "direct"
  const [saved, setSaved] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  const show = useCallback((s: OpenUiStatus) => {
    setStatus(s)
    setProvider(providerInUse(s))
    if (s.baseUrl) setBaseUrl(s.baseUrl)
    if (s.model) setModel(s.model)
    if (s.router) setRouter(s.router)
  }, [])

  useEffect(() => {
    if (desktop) getOpenUiStatus().then(show, () => {})
  }, [desktop, show])

  if (!desktop) {
    return <p className="px-4 text-[13px] text-text-tertiary">{name} runs in the desktop app, where your addresses and keys stay on this computer.</p>
  }

  const choose = (next: AiProvider) => {
    setProvider(next)
    setProblem(null)
    setModels([])
    setApiKey("")
    if (next.baseUrl) setBaseUrl(next.baseUrl)
    if (next.provider === "router") setModel(status?.provider === "router" ? status.model : "")
    else if (next.model) setModel(next.model)
  }

  const chooseRouter = (next: string) => {
    setRouter(next)
    setProblem(null)
    setModels([])
    setApiKey("")
    setModel(status?.provider === "router" && next === status.router ? status.model : "")
  }

  const run = async (what: "models" | "save", work: () => Promise<void>) => {
    setBusy(what)
    setProblem(null)
    try {
      await work()
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  const findModels = () =>
    run("models", async () => {
      const found = (await discoverOpenUiModels(routed ? { router } : { baseUrl: baseUrl.trim() }, apiKey.trim() || undefined)).models
      setModels(found)
      if (found.length === 0) setProblem("The server answered but named no models. Type the name yourself.")
      // A provider lists hundreds, in no useful order: the choice is the user's.
      else if (!routed && !found.includes(model.trim())) setModel(found[0])
    })

  const reload = async () => {
    const now = await getOpenUiStatus()
    show(now)
    window.dispatchEvent(new CustomEvent("codecity:ai-config-changed"))
    return now
  }

  const save = () =>
    run("save", async () => {
      if (routed && !(router && model.trim())) {
        setProblem("Choose a provider and a model.")
        return
      }
      if (provider.provider === "direct" && !(baseUrl.trim() && model.trim())) {
        setProblem("Enter the address of the server and the name of a model.")
        return
      }
      await setOpenUiConfig({
        provider: provider.provider,
        baseUrl: provider.provider === "direct" ? baseUrl.trim() : undefined,
        model: takesModel ? model.trim() : undefined,
        router: routed ? router : undefined,
        apiKey: apiKey.trim() || undefined,
      })
      setApiKey("")
      // A model of the old provider is unknown to the new one
      if (provider.provider !== status?.provider || (routed ? router !== status.router : baseUrl.trim() !== status.baseUrl)) {
        useSettings.getState().setTranslateModel("")
        useSettings.getState().setSpeech({ provider: { model: "", voice: "" } })
      }
      if ((await reload()).configured) {
        setSaved(true)
        window.setTimeout(() => setSaved(false), 1800)
      } else {
        setProblem(`Saved, but this provider needs a key before ${name} can use it.`)
      }
    })

  const unchanged =
    !!status?.configured &&
    !apiKey.trim() &&
    provider.id === providerInUse(status).id &&
    (!takesModel || model.trim() === status.model) &&
    (provider.provider !== "direct" || baseUrl.trim() === status.baseUrl) &&
    (!routed || router === status.router)
  const hasKey = routed
    ? status?.hasRouterKey && router === status.router
    : provider.provider === "gateway"
      ? status?.hasGatewayKey
      : status?.hasDirectKey
  const routers = status?.routers ?? []
  const routerLabel = routers.find((r) => r.id === router)?.label
  const note = routerLabel ? `Your messages and the code ${name} reads to answer go to ${routerLabel}.` : undefined

  return (
    <div className="space-y-7">
      <SettingGroup title={`${name} answers with`}>
        <div role="radiogroup" aria-label="Provider">
          {PROVIDERS.map((p) => (
            <ChoiceRow
              key={p.id}
              title={p.label}
              description={p.description}
              selected={p.id === provider.id}
              onSelect={() => choose(p)}
            />
          ))}
        </div>
      </SettingGroup>

      {provider.provider !== "demo" && (
        <SettingGroup title="Connection" note={routed ? note : provider.note}>
          {routed && (
            <Field label="Provider">
              <ChoiceMenu
                label="Provider"
                value={router}
                groups={[...new Set(routers.map((r) => r.group))].map((group) => ({
                  label: group,
                  items: routers.filter((r) => r.group === group).map((r) => ({ key: r.id, label: r.label })),
                }))}
                onChange={chooseRouter}
              >
                <Button variant="secondary" size="small" trailingIcon={ChevronDownIcon}>
                  {routerLabel ?? "Choose"}
                </Button>
              </ChoiceMenu>
            </Field>
          )}
          {provider.provider === "direct" && (
            <Field label="Address">
              <InputBase
                size="small"
                aria-label="Address"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="http://127.0.0.1:8080/v1"
                spellCheck={false}
              />
            </Field>
          )}
          {takesModel && (
            <Field label="Model">
              <InputBase
                size="small"
                aria-label="Model"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder={routed ? "Find models, or type a name" : provider.model}
                spellCheck={false}
              />
              {models.length > 0 ? (
                <ChoiceMenu
                  label="Models on this server"
                  value={model}
                  groups={[{ items: models.map((m) => ({ key: m, label: m })) }]}
                  align="end"
                  onChange={setModel}
                >
                  <Button variant="secondary" size="small" trailingIcon={ChevronDownIcon}>
                    Choose
                  </Button>
                </ChoiceMenu>
              ) : (
                <Button variant="secondary" size="small" disabled={busy !== null || !(routed ? router : baseUrl.trim())} onClick={() => void findModels()}>
                  {busy === "models" && <SpinnerGlyph size="xs" />}
                  Find models
                </Button>
              )}
            </Field>
          )}
          <Field label="Key">
            <InputBase
              size="small"
              type="password"
              aria-label="Key"
              autoComplete="off"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void save()
              }}
              placeholder={hasKey ? "Saved in your keychain. Paste to replace it" : routed ? "Paste a key, or leave empty to use one you saved before" : "Only if the server asks for one"}
            />
            {provider.provider === "gateway" && (
              <>
                <Button variant="secondary" size="small" onClick={() => void openExternal(KEYS_PAGE)}>
                  Get a key
                </Button>
                <Button variant="quiet" size="small" onClick={() => void openExternal(OWN_KEYS_PAGE)}>
                  Use my own keys
                </Button>
              </>
            )}
            {hasKey && (
              <Button
                variant="danger"
                size="small"
                disabled={busy !== null}
                onClick={() =>
                  void run("save", async () => {
                    await clearOpenUiApiKey(routed ? router : undefined)
                    await reload()
                  })
                }
              >
                Remove
              </Button>
            )}
          </Field>
        </SettingGroup>
      )}

      <div className="flex items-center justify-between gap-4 pr-4">
        {problem ? <ProblemText>{problem}</ProblemText> : <span />}
        <Button disabled={busy !== null || unchanged} onClick={() => void save()}>
          {busy === "save" && <SpinnerGlyph size="xs" />}
          {saved ? "Saved" : "Save"}
        </Button>
      </div>
    </div>
  )
}
