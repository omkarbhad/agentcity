"use client"

import { useEffect, useState } from "react"
import { Button } from "@/components/base/buttons/button"
import { SpinnerGlyph } from "@/components/base/spinner/spinner"
import { Switch } from "@/components/base/switch/switch"
import { PencilIcon, PlusIcon, Trash2Icon } from "@/components/ui/icons"
import { getAgentHookSnippet, isTauri, type AgentHookSnippet, type AgentProfile, type DiscoveredAgent } from "@/lib/tauri"
import { sessionsText, SOURCES } from "./agent-profile"
import { AgentDialog } from "./agent-dialog"
import { MascotSprite } from "./mascot-sprite"
import { CodeBlock, CopyButton, ProblemText, Segments, SettingGroup, SettingRow, SwitchRow } from "./setting-rows"
import { useCityStore } from "./use-city-store"
import { resolveAgentMeta, useAgentProfiles, useDiscoveredAgents, useIngestServer } from "./use-agent-activity"

const SENDERS = [
  { key: "claude", label: "Claude Code" },
  { key: "codex", label: "Codex" },
  { key: "cursor", label: "Cursor" },
  { key: "gemini-cli", label: "Gemini CLI" },
  { key: "otlp", label: "OTLP" },
  { key: "curl", label: "curl" },
] as const

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err))

/** What to paste into an agent so it reports each step as it happens. */
function SenderSetup({ token }: { token: string }) {
  const [sender, setSender] = useState<(typeof SENDERS)[number]["key"]>("claude")
  const [snippet, setSnippet] = useState<AgentHookSnippet | null>(null)
  const [problem, setProblem] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    setProblem(null)
    getAgentHookSnippet(sender).then(
      (found) => live && setSnippet(found),
      (err) => live && setProblem(messageOf(err)),
    )
    return () => {
      live = false
    }
  }, [sender, token])

  return (
    <div className="space-y-3 p-4">
      <Segments label="Agent to set up" value={sender} options={SENDERS} onChange={setSender} className="w-full" />
      {problem ? (
        <ProblemText>{problem}</ProblemText>
      ) : (
        snippet && (
          <>
            <p className="px-1 text-[12px] text-text-tertiary">
              {snippet.targetPath ? `Add this to ${snippet.targetPath}` : "Run this in the shell the agent starts from"}
            </p>
            <CodeBlock code={snippet.snippet} secret={token} label="Copy the setup" />
          </>
        )
      )}
    </div>
  )
}

function EditButton({ name, onClick }: { name: string; onClick: () => void }) {
  return (
    <Button
      variant="quiet"
      size="small"
      iconOnly
      leadingIcon={PencilIcon}
      aria-label={`Change ${name}`}
      title="Name, face and colour"
      onClick={onClick}
    />
  )
}

/** Which coding agents the city shows, and how they report to it. */
export function AgentsSettings() {
  const desktop = isTauri()
  const repoUrl = useCityStore((s) => s.repoUrl)
  const agentMode = useCityStore((s) => s.agentMode)
  const setAgentMode = useCityStore((s) => s.setAgentMode)
  const showTrails = useCityStore((s) => s.showAgentTrails)
  const setShowTrails = useCityStore((s) => s.setShowAgentTrails)
  const includeReads = useCityStore((s) => s.agentTrailIncludeReads)
  const setIncludeReads = useCityStore((s) => s.setAgentTrailIncludeReads)

  const { agents, isFetching: looking, refetch: lookAgain } = useDiscoveredAgents(repoUrl || undefined)
  const { profiles, upsertProfile, deleteProfile, isSaving, isDeleting } = useAgentProfiles()
  const { status: receiver, configure, isUpdating, error: receiverError } = useIngestServer()

  const [problem, setProblem] = useState<string | null>(null)
  /** The agent whose window is open; null is a new one. */
  const [editing, setEditing] = useState<AgentProfile | null | undefined>()

  const attempt = (work: Promise<unknown>) => {
    setProblem(null)
    work.catch((err) => setProblem(messageOf(err)))
  }

  const profileOf = ({ id, name, enabled }: DiscoveredAgent): AgentProfile =>
    profiles.find((p) => p.id === id) ?? {
      id,
      name,
      color: resolveAgentMeta(id).color,
      icon: "robot",
      builtin: true,
      enabled,
      sourceKind: "builtin",
      config: {},
    }

  const found = agents.filter((a) => a.detected)
  const missing = agents.filter((a) => !a.detected).map((a) => a.name)
  const added = profiles.filter((p) => !p.builtin)
  const address = `http://127.0.0.1:${receiver?.port ?? 4319}`

  return (
    <div className="space-y-7">
      <SettingGroup title="In the city">
        <SwitchRow
          title="Show agents"
          description="Read the session logs of coding agents on this computer. Nothing is sent anywhere"
          isSelected={agentMode}
          onChange={setAgentMode}
        />
        <SwitchRow
          title="Draw their paths"
          description="A line through the files an agent touched, numbered in a replay"
          isSelected={showTrails}
          onChange={setShowTrails}
        />
        <SwitchRow
          title="Include reads and searches"
          description="Otherwise only edits are drawn and replayed"
          isSelected={includeReads}
          onChange={setIncludeReads}
        />
      </SettingGroup>

      {desktop && (
        <>
          {problem && <ProblemText>{problem}</ProblemText>}

          <SettingGroup
            title="Agents on this computer"
            note={missing.length > 0 ? `Not found: ${missing.join(", ")}.` : undefined}
            action={
              <Button variant="quiet" size="xs" disabled={looking} onClick={() => void lookAgain()}>
                {looking && <SpinnerGlyph size="xs" />}
                Look again
              </Button>
            }
          >
            {found.length === 0 && <SettingRow title={looking ? "Looking…" : "No coding agent found"} />}
            {found.map((agent) => {
              const profile = profileOf(agent)
              return (
                <SettingRow
                  key={agent.id}
                  leading={<MascotSprite agentId={agent.id} color={profile.color} icon={profile.icon} size={26} />}
                  title={<span title={agent.detectedPaths.join("\n")}>{profile.name}</span>}
                  description={sessionsText(agent, Boolean(repoUrl))}
                >
                  <EditButton name={profile.name} onClick={() => setEditing(profile)} />
                  <Switch
                    aria-label={`Show ${profile.name}`}
                    isSelected={agent.enabled}
                    isDisabled={isSaving}
                    onChange={(enabled) => attempt(upsertProfile({ ...profile, enabled }))}
                  />
                </SettingRow>
              )
            })}
          </SettingGroup>

          <SettingGroup
            title="Agents you added"
            action={
              <Button
                variant="quiet"
                size="xs"
                leadingIcon={PlusIcon}
                onClick={() => setEditing(null)}
              >
                Add
              </Button>
            }
          >
            {added.length === 0 && (
              <SettingRow title="None yet" description="Any program that writes a log or a database, or can send events, can walk through the city" />
            )}
            {added.map((profile) => (
              <SettingRow
                key={profile.id}
                leading={<MascotSprite agentId={profile.id} color={profile.color} icon={profile.icon} size={26} />}
                title={profile.name}
                description={
                  <span className="block truncate">
                    {[SOURCES.find((s) => s.key === profile.sourceKind)?.label, profile.config.path].filter(Boolean).join(", ")}
                  </span>
                }
              >
                <span className="flex items-center gap-1">
                  <EditButton name={profile.name} onClick={() => setEditing(profile)} />
                  <Button
                    variant="quiet"
                    size="small"
                    iconOnly
                    leadingIcon={Trash2Icon}
                    aria-label={`Remove ${profile.name}`}
                    title="Remove"
                    disabled={isDeleting}
                    onClick={() => attempt(deleteProfile(profile.id))}
                  />
                </span>
                <Switch
                  aria-label={`Show ${profile.name}`}
                  isSelected={profile.enabled}
                  isDisabled={isSaving}
                  onChange={(enabled) => attempt(upsertProfile({ ...profile, enabled }))}
                />
              </SettingRow>
            ))}
          </SettingGroup>

          <SettingGroup title="Live events" note="Only programs on this computer can connect, and they need the token.">
            <SwitchRow
              title="Accept events"
              description="Agents report each step the moment it happens, through a hook or OpenTelemetry"
              isSelected={Boolean(receiver?.enabled)}
              isDisabled={isUpdating}
              onChange={(on) => attempt(configure(on, receiver?.port))}
            />
            {receiver?.running && (
              <>
                <SettingRow title="Hooks" description={`${address}/v1/agent-events`}>
                  <CopyButton text={`${address}/v1/agent-events`} label="Copy the address for hooks" />
                </SettingRow>
                <SettingRow title="OpenTelemetry" description={`${address}/v1/traces`}>
                  <CopyButton text={`${address}/v1/traces`} label="Copy the address for traces" />
                </SettingRow>
                <SettingRow title="Token" description="••••••••••••••••••••••••">
                  <CopyButton text={receiver.token} label="Copy the token" />
                </SettingRow>
                <SenderSetup token={receiver.token} />
              </>
            )}
            {receiver && (
              <SettingRow
                title="Folder"
                description={`${receiver.dropFolderPath}/<agent>/<session>.jsonl, for agents that write files instead`}
              >
                <CopyButton text={receiver.dropFolderPath} label="Copy the folder" />
              </SettingRow>
            )}
          </SettingGroup>
          {receiverError && <ProblemText>{messageOf(receiverError)}</ProblemText>}

          {editing !== undefined && (
            <AgentDialog profile={editing} repoUrl={repoUrl} receiver={receiver} onSave={upsertProfile} onClose={() => setEditing(undefined)} />
          )}
        </>
      )}
    </div>
  )
}
