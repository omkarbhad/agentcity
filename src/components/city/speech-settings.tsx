"use client"

import { useEffect, useState, type ReactNode } from "react"
import { Button } from "@/components/base/buttons/button"
import { InputBase } from "@/components/base/input/input"
import { SpinnerGlyph } from "@/components/base/spinner/spinner"
import { ChoiceMenu } from "@/components/ui/choice-menu"
import { ChevronDownIcon, CircleStopIcon, SpeakerIcon } from "@/components/ui/icons"
import { useCodyName, useSettings } from "@/lib/settings"
import type { SpeechSettings as Speech } from "@/lib/speech"
import { discoverOpenUiModels, getOpenUiStatus, isTauri } from "@/lib/tauri"
import { cleanErrorMessage } from "./editor-utils"
import { ProblemText, SettingGroup, SettingRow } from "./setting-rows"
import { useReader } from "./speak-button"

const RATES = [0.75, 1, 1.25, 1.5, 2]
const SAMPLE = "This is how your files sound when they are read aloud."
/** The names speech models go by, in a list that also has models for text and pictures. */
const SPEAKS = /tts|speech|voice|orpheus|kokoro/i
const LISTENS = /whisper|transcri|speech-to-text/i

/** The voices of the operating system. Some browsers name them only after a moment. */
function useSystemVoices(): SpeechSynthesisVoice[] {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([])
  useEffect(() => {
    if (!("speechSynthesis" in window)) return
    const read = () => setVoices(window.speechSynthesis.getVoices())
    read()
    window.speechSynthesis.addEventListener?.("voiceschanged", read)
    return () => window.speechSynthesis.removeEventListener?.("voiceschanged", read)
  }, [])
  return voices
}

/** The voices by language, the language of the computer first. */
function voiceGroups(voices: SpeechSynthesisVoice[]) {
  const names = new Intl.DisplayNames(undefined, { type: "language" })
  const own = navigator.language.split("-")[0]
  const groups = new Map<string, { key: string; label: string }[]>()
  for (const voice of voices) {
    // Some names repeat the language: "Eddy (English (United States))"
    const lang = voice.lang.replace("_", "-")
    const items = groups.get(lang) ?? []
    items.push({ key: voice.voiceURI, label: voice.name.replace(/ \([^()]*\([^()]*\)\)$/, "") })
    groups.set(lang, items)
  }
  return [...groups]
    .map(([lang, items]) => ({ own: lang.split("-")[0] === own, label: names.of(lang) ?? lang, items }))
    .sort((a, b) => Number(b.own) - Number(a.own) || a.label.localeCompare(b.label))
}

function MenuButton({ children, ...props }: { children: ReactNode } & React.ComponentProps<typeof Button>) {
  return (
    <Button variant="secondary" size="small" trailingIcon={ChevronDownIcon} {...props}>
      <span className="max-w-[220px] truncate">{children}</span>
    </Button>
  )
}

/** The model and the voice of a provider or a server. */
function ModelRows({ speech, setSpeech }: { speech: Speech & { source: "provider" | "server" }; setSpeech: (change: Partial<Speech>) => void }) {
  const [models, setModels] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [gemini, setGemini] = useState(false)
  const { source } = speech
  const { model, voice } = speech[source]
  const change = (part: { model?: string; voice?: string }) =>
    setSpeech(source === "server" ? { server: { ...speech.server, ...part } } : { provider: { ...speech.provider, ...part } })

  useEffect(() => {
    if (source === "provider") {
      getOpenUiStatus().then((s) => setGemini(s.provider === "router" ? s.router === "gemini" : s.baseUrl.includes("generativelanguage")), () => {})
    }
  }, [source])

  const findModels = async () => {
    setBusy(true)
    setProblem(null)
    try {
      const { provider, router, baseUrl } = await getOpenUiStatus()
      const found = await discoverOpenUiModels(
        source === "server" ? { baseUrl: speech.server.url.trim() } : provider === "router" ? { router: router ?? "" } : { baseUrl },
      )
      const speaking = found.models.filter((name) => SPEAKS.test(name) && !LISTENS.test(name))
      setModels(speaking)
      if (speaking.length === 0) setProblem("The server answered but named no speech models. Type the name yourself.")
    } catch (err) {
      setProblem(cleanErrorMessage(err instanceof Error ? err.message : String(err)))
    } finally {
      setBusy(false)
    }
  }

  const auto = source === "provider" && gemini
  return (
    <>
      {source === "server" && (
        <SettingRow title="Address">
          <InputBase
            size="small"
            aria-label="Address of the speech server"
            value={speech.server.url}
            placeholder="http://127.0.0.1:8880/v1"
            spellCheck={false}
            onChange={(e) => {
              setModels([])
              setSpeech({ server: { ...speech.server, url: e.target.value } })
            }}
            fieldClassName="max-w-[300px]"
          />
        </SettingRow>
      )}
      <SettingRow title="Speech model">
        <InputBase
          size="small"
          aria-label="Speech model"
          value={model}
          placeholder={auto ? "gemini-3.8-flash-tts" : "Find models, or type a name"}
          spellCheck={false}
          onChange={(e) => change({ model: e.target.value })}
          fieldClassName="max-w-[260px]"
        />
        {models.length > 0 ? (
          <ChoiceMenu label="Speech models" align="end" value={model} groups={[{ items: models.map((m) => ({ key: m, label: m })) }]} onChange={(m) => change({ model: m })}>
            <MenuButton>Choose</MenuButton>
          </ChoiceMenu>
        ) : (
          <Button variant="secondary" size="small" disabled={busy || (source === "server" && !speech.server.url.trim())} onClick={() => void findModels()}>
            {busy && <SpinnerGlyph size="xs" />}
            Find models
          </Button>
        )}
      </SettingRow>
      {problem && <ProblemText>{problem}</ProblemText>}
      <SettingRow title="Voice" description="A name the model knows">
        <InputBase
          size="small"
          aria-label="Voice of the model"
          value={voice}
          placeholder={auto ? "Kore" : "alloy"}
          spellCheck={false}
          onChange={(e) => change({ voice: e.target.value })}
          fieldClassName="max-w-[180px]"
        />
      </SettingRow>
    </>
  )
}

/** The voice of the Read aloud button above a file. */
export function SpeechSettings() {
  const name = useCodyName()
  const { speech, setSpeech } = useSettings()
  const voices = useSystemVoices()
  const { state, problem, start, stop } = useReader()
  const desktop = isTauri()
  const source = desktop ? speech.source : "computer"
  const sources = [
    { key: "computer" as const, label: "This computer", hint: "Free, and works offline" },
    { key: "provider" as const, label: `The provider of ${name}`, hint: "A speech model, with the key you saved" },
    { key: "server" as const, label: "A speech server", hint: "Such as Kokoro on this computer" },
  ]
  const groups = voiceGroups(voices)
  // The settings changed: what is heard is no longer what they say
  useEffect(() => stop, [speech, stop])

  return (
    <div className="pt-7">
      <SettingGroup
        title="Read aloud"
        note={source === "provider" ? `When you press Read aloud, the text of that file goes to the provider of ${name}, which may charge for it.` : undefined}
      >
        {desktop && (
          <SettingRow title="Read files with">
            <ChoiceMenu label="Read files with" align="end" value={source} groups={[{ items: sources }]} onChange={(next) => setSpeech({ source: next })}>
              <MenuButton>{sources.find(({ key }) => key === source)?.label}</MenuButton>
            </ChoiceMenu>
          </SettingRow>
        )}
        {source === "computer" ? (
          <SettingRow title="Voice" description={voices.length === 0 ? "This computer has no voices to choose from" : undefined}>
            <ChoiceMenu
              label="Voice"
              align="end"
              value={speech.systemVoice || "auto"}
              groups={[{ items: [{ key: "auto", label: "Automatic" }] }, ...groups]}
              onChange={(voice) => setSpeech({ systemVoice: voice === "auto" ? "" : voice })}
            >
              <MenuButton disabled={voices.length === 0}>{voices.find((v) => v.voiceURI === speech.systemVoice)?.name ?? "Automatic"}</MenuButton>
            </ChoiceMenu>
          </SettingRow>
        ) : (
          <ModelRows key={source} speech={{ ...speech, source }} setSpeech={setSpeech} />
        )}
        <SettingRow title="Speed">
          <ChoiceMenu
            label="Speed"
            align="end"
            value={String(speech.rate)}
            groups={[{ items: RATES.map((rate) => ({ key: String(rate), label: `${rate}×` })) }]}
            onChange={(rate) => setSpeech({ rate: Number(rate) })}
          >
            <MenuButton>{speech.rate}×</MenuButton>
          </ChoiceMenu>
        </SettingRow>
        <SettingRow title="Hear it" description="One sentence with these settings">
          <Button
            variant="secondary"
            size="small"
            leadingIcon={state === "loading" ? undefined : state === "speaking" ? CircleStopIcon : SpeakerIcon}
            onClick={() => (state === "idle" ? start(SAMPLE, speech) : stop())}
          >
            {state === "loading" && <SpinnerGlyph size="xs" />}
            {state === "idle" ? "Listen" : "Stop"}
          </Button>
        </SettingRow>
        {problem && <ProblemText>{problem}</ProblemText>}
      </SettingGroup>
    </div>
  )
}
