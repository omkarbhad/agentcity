"use client"

import { useState } from "react"
import { open as openFileDialog } from "@tauri-apps/plugin-dialog"
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@codecity/ui/components/dialog"
import { Button } from "@/components/base/buttons/button"
import { Input } from "@/components/base/input/input"
import { SpinnerGlyph } from "@/components/base/spinner/spinner"
import { testAgentProfile, type AgentProfile, type IngestServerStatus, type TestProfileResult } from "@/lib/tauri"
import {
  fieldsOf,
  missingField,
  newProfileId,
  POINTERS,
  profileConfig,
  readsFiles,
  SOURCES,
  type SourceFields,
  type SourceKind,
} from "./agent-profile"
import { LookEditor } from "./look-editor"
import { MascotSprite } from "./mascot-sprite"
import { CodeBlock, Segments } from "./setting-rows"
import { AGENTS, resolveAgentMeta } from "./use-agent-activity"

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err))

interface AgentDialogProps {
  /** The agent to change, or null for a new one. */
  profile: AgentProfile | null
  repoUrl: string
  receiver: IngestServerStatus | null
  onSave: (profile: AgentProfile) => Promise<AgentProfile>
  onClose: () => void
}

/** An agent's name, face and colour, and for one the app does not know, where it leaves its trail. */
export function AgentDialog({ profile, repoUrl, receiver, onSave, onClose }: AgentDialogProps) {
  const builtin = profile?.builtin ? AGENTS[profile.id] : undefined
  const [name, setName] = useState(profile?.name ?? "")
  const id = profile?.id ?? newProfileId(name)
  const [ownColor] = useState(() => builtin?.color ?? resolveAgentMeta(id).color)
  const [look, setLook] = useState({ color: profile?.color || ownColor, icon: profile?.icon || "robot" })
  const [kind, setKind] = useState<SourceKind>(profile && profile.sourceKind !== "builtin" ? profile.sourceKind : "jsonl")
  const [fields, setFields] = useState<SourceFields>(() => fieldsOf(profile?.config ?? {}))
  const [sample, setSample] = useState("")
  const [test, setTest] = useState<TestProfileResult | null>(null)
  const [busy, setBusy] = useState<"test" | "save" | null>(null)
  const [problem, setProblem] = useState<string | null>(null)

  const source = SOURCES.find((s) => s.key === kind)!
  const address = `http://127.0.0.1:${receiver?.port ?? 4319}`
  const token = receiver?.token ?? ""
  // A pattern matches many files, so testing it needs one of them
  const isPattern = fields.path.includes("*")

  const set = (key: keyof SourceFields) => (text: string) => setFields((f) => ({ ...f, [key]: text }))

  const draft = (): AgentProfile => ({
    id,
    name: name.trim() || "Agent",
    ...look,
    builtin: false,
    enabled: profile?.enabled ?? true,
    sourceKind: kind,
    config: profileConfig(kind, fields),
  })

  const run = async (what: "test" | "save", work: () => Promise<void>) => {
    setBusy(what)
    setProblem(null)
    try {
      await work()
    } catch (err) {
      setProblem(messageOf(err))
    } finally {
      setBusy(null)
    }
  }

  const browse = async (done: (path: string) => void) => {
    const chosen = await openFileDialog({
      title: kind === "sqlite" ? "Choose a database" : "Choose a log file",
      filters: kind === "sqlite" ? [{ name: "SQLite databases", extensions: ["db", "sqlite", "sqlite3", "vscdb"] }] : undefined,
    }).catch((err) => setProblem(messageOf(err)))
    if (typeof chosen === "string") done(chosen)
  }

  const runTest = () =>
    run("test", async () => {
      setTest(null)
      const path = (isPattern ? sample : fields.path).trim()
      if (!path) throw new Error("Choose a file to test with.")
      const result = await testAgentProfile(draft(), path, repoUrl)
      if (result.error) throw new Error(result.error)
      setTest(result)
    })

  const save = () =>
    run("save", async () => {
      if (profile && builtin) {
        await onSave({ ...profile, ...look, name: name.trim() || builtin.name })
      } else {
        const missing = missingField(kind, name, fields)
        if (missing) throw new Error(missing)
        await onSave(draft())
      }
      onClose()
    })

  const fileField = (label: string, value: string, onChange: (path: string) => void, placeholder: string) => (
    <div className="flex items-end gap-2">
      <Input label={label} value={value} onChange={onChange} placeholder={placeholder} className="min-w-0 flex-1" />
      <Button variant="secondary" onClick={() => void browse(onChange)}>
        Browse
      </Button>
    </div>
  )

  const trail = (
    <div className="space-y-5 px-4 pt-3">
      <div className="space-y-2">
        <Segments
          label="Source"
          value={kind}
          options={SOURCES}
          onChange={(next) => {
            setKind(next)
            setTest(null)
            setProblem(null)
          }}
          className="w-full"
        />
        <p className="px-1 text-[12px] leading-relaxed text-text-tertiary">
          {source.hint}
          {(kind === "hook" || kind === "otlp") && !receiver?.running && " Turn on “Accept events” in Settings first."}
        </p>
      </div>

      {readsFiles(kind) &&
        fileField(
          kind === "sqlite" ? "Database" : "File",
          fields.path,
          set("path"),
          kind === "sqlite" ? "~/.my-agent/state.db" : kind === "regex" ? "~/.my-agent/logs/*.log" : "~/.my-agent/sessions/*.jsonl",
        )}

      {kind === "jsonl" && (
        <div className="grid grid-cols-2 gap-3">
          {POINTERS.map((p) => (
            <Input key={p.key} label={p.label} value={fields[p.key]} onChange={set(p.key)} spellCheck="false" inputClassName="font-mono text-[12px]" />
          ))}
          <p className="self-end pb-2 text-[12px] leading-snug text-text-tertiary">Where each value sits in the JSON, as in /tool/input/path.</p>
        </div>
      )}

      {kind === "regex" && (
        <Input
          label="Pattern"
          value={fields.pattern}
          onChange={set("pattern")}
          spellCheck="false"
          inputClassName="font-mono text-[12px]"
          hint="Names the parts ts, action, path and, if there is one, session."
        />
      )}

      {kind === "sqlite" && (
        <label className="block space-y-1">
          <span className="block text-body-medium text-text-primary">Query</span>
          <textarea
            rows={4}
            value={fields.query}
            onChange={(e) => set("query")(e.target.value)}
            spellCheck={false}
            className="glass-well block w-full resize-y rounded-[10px] px-3 py-2 font-mono text-[12px] leading-relaxed text-text-primary focus:bg-(--glass-well-focus)"
          />
          <span className="block text-[12px] text-text-tertiary">
            Name the columns ts_ms, session_id, kind, file_path, tool_name and summary.
          </span>
        </label>
      )}

      {kind === "hook" && (
        <CodeBlock code={`agentcity-cli hook --agent ${id} --url ${address} --token ${token}`} secret={token} label="Copy the command" />
      )}
      {kind === "otlp" && (
        <CodeBlock
          code={[
            `export OTEL_EXPORTER_OTLP_ENDPOINT="${address}"`,
            `export OTEL_EXPORTER_OTLP_PROTOCOL="http/json"`,
            `export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer ${token}"`,
            `export OTEL_RESOURCE_ATTRIBUTES="gen_ai.system=${id}"`,
          ].join("\n")}
          secret={token}
          label="Copy the variables"
        />
      )}
      {kind === "dropfolder" && (
        <CodeBlock code={`${receiver?.dropFolderPath || "~/.agentcity/trails"}/${id}/<session>.jsonl`} label="Copy the path" />
      )}

      {readsFiles(kind) && (
        <div className="space-y-3 border-t border-separator-border pt-4">
          {isPattern && fileField("File to test with", sample, setSample, "One of the files the pattern matches")}
          <div className="flex items-center gap-3">
            <Button variant="secondary" size="small" disabled={busy !== null} onClick={() => void runTest()}>
              {busy === "test" && <SpinnerGlyph size="xs" />}
              Test
            </Button>
            {test && (
              <span role="status" className="text-[12px] tabular-nums text-text-tertiary">
                {test.matchedEvents.length === 1 ? "1 step found" : `${test.matchedEvents.length} steps found`}
                {test.skippedLines > 0 && `, ${test.skippedLines} lines skipped`}
              </span>
            )}
          </div>
          {test && test.matchedEvents.length > 0 && (
            <ul className="max-h-36 overflow-y-auto scroll-thin">
              {test.matchedEvents.slice(0, 12).map((e, i) => (
                <li key={i} className="flex gap-3 py-1 text-[12px]">
                  <span className="w-16 shrink-0 text-text-tertiary">{e.kind}</span>
                  <span className="min-w-0 flex-1 truncate text-text-primary">{e.filePath ?? e.summary ?? e.toolName}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )

  return (
    <Dialog open onOpenChange={(open) => !open && busy !== "save" && onClose()}>
      <DialogContent
        aria-describedby={undefined}
        className="sm:max-w-[700px]"
        bar={
          <>
            <DialogTitle className="sr-only">{profile ? profile.name : "Add an agent"}</DialogTitle>
            <MascotSprite agentId={id} {...look} size={28} />
            <input
              aria-label="Name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={builtin?.name ?? "Name of the agent"}
              autoFocus={!profile}
              maxLength={40}
              spellCheck={false}
              className="min-w-0 flex-1 bg-transparent text-[16px] text-text-primary outline-none placeholder:text-text-tertiary"
            />
          </>
        }
      >
        <div className="min-h-0 overflow-y-auto p-3 scroll-thin">
          <LookEditor agentId={id} look={look} ownColor={ownColor} onChange={(change) => setLook((own) => ({ ...own, ...change }))} />
          {!builtin && trail}
        </div>
        <div className="flex shrink-0 items-center gap-4 px-5 pt-2 pb-5">
          <p role="alert" className="min-w-0 flex-1 px-2 text-[12px] text-(--sev-high)">
            {problem}
          </p>
          <Button disabled={busy !== null} onClick={() => void save()}>
            {busy === "save" && <SpinnerGlyph size="xs" />}
            {profile ? "Save" : "Add agent"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
