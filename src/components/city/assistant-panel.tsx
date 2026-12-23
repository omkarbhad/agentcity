"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { DropdownMenu } from "radix-ui"
import { ThemeProvider } from "@openuidev/react-ui"
import { BuiltinActionType, type ActionEvent } from "@openuidev/react-lang"
import { listen } from "@tauri-apps/api/event"
import { open as openExternal } from "@tauri-apps/plugin-shell"
import { ArrowDownIcon, HistoryIcon, MoreIcon, NotePencilIcon, Trash2Icon } from "@/components/ui/icons"
import { EmptyState } from "@/components/ui/empty-state"
import { Loader } from "@/components/ui/loader"
import { TopLight } from "@/components/ui/top-light"
import { Button } from "@/components/base/buttons/button"
import { CloseButton } from "@/components/base/buttons/close-button"
import { MENU_DIVIDER, MENU_PANEL, MENU_ROW } from "@/components/base/dropdown/menu-styles"
import { SearchField } from "@/components/base/search-field/search-field"
import { cx } from "@/utils/cx"
import { codecityDark, codecityLight } from "@/lib/openui-theme"
import { openSettings } from "@/lib/open-settings"
import { useCodyName, useResolvedTheme, useSettings } from "@/lib/settings"
import {
  cancelOpenUiChat,
  createOpenUiThread,
  deleteOpenUiThread,
  getOpenUiMessages,
  getOpenUiStatus,
  isTauri,
  listOpenUiThreads,
  startOpenUiChat,
  type OpenUiStatus,
} from "@/lib/tauri"
import { timeAgo } from "@/lib/time-ago"
import { AgentTurn, type AgentTurnData } from "./agent-turn"
import { AssistantTrace } from "./assistant-trace"
import { ChatInput } from "./chat-input"
import { LiveMascot } from "./mascot-sprite"
import type { ChatCommand } from "./chat-suggestions"
import { chatTitle, isToolError, messagesToTurns, transcript } from "./cody-chats"
import { ROW_TOOL, treeRow } from "./tree-row"
import { useCityStore } from "./use-city-store"
import { useKeyLabel } from "@/lib/use-key-label"
import { useEditorStore } from "./use-editor-store"

interface OpenUiChunkEvent {
  kind: "chunk" | "tool_start" | "tool_result" | "error" | "done"
  data?: { choices?: { delta?: { content?: string } }[] }
  id?: string
  name?: string
  arguments?: string
  content?: string
  message?: string
}

interface Chat {
  id: string
  title: string
  updatedAt: number
}

/** Questions to start with; each is also a command in the message box. */
const STARTERS: ChatCommand[] = [
  {
    name: "overview",
    hint: "How the project is built",
    prompt: "Explain the architecture of this project: its main parts, what each one does, and how they work together.",
  },
  {
    name: "hubs",
    hint: "The most complex and most imported files",
    prompt: "Which files are the most complex, and which are imported the most? Explain why they matter.",
  },
  {
    name: "startup",
    hint: "What runs when it starts",
    prompt: "Trace what happens when this application starts, step by step.",
  },
  {
    name: "risks",
    hint: "Files that are hard to maintain",
    prompt: "Read the largest and most connected files, and tell me the few problems most worth fixing.",
  },
]

const COMMANDS: ChatCommand[] = [
  ...STARTERS,
  {
    name: "explain",
    hint: "The attached or selected files",
    prompt: "Explain how the referenced files work, their key symbols, and what depends on them.",
  },
]

/** How far from the end still counts as reading the newest message. */
const NEAR_END_PX = 36

const openModelSettings = () => openSettings("ai")

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err))

async function openWebPage(url: string) {
  if (!/^https:\/\//i.test(url)) return
  if (isTauri()) await openExternal(url)
  else window.open(url, "_blank", "noopener,noreferrer")
}

export function ChatList({ chats, activeId, onOpen, onDelete }: {
  chats: Chat[]
  activeId: string | null
  onOpen: (id: string) => void
  onDelete: (id: string) => void
}) {
  const [query, setQuery] = useState("")
  const q = query.trim().toLowerCase()
  const shown = chats.filter((chat) => chat.title.toLowerCase().includes(q))

  if (chats.length === 0) return <EmptyState title="No chats yet" description="Every question you ask starts or continues a chat." />

  return (
    <>
      <div className="shrink-0 px-3 pb-2">
        <SearchField size="small" value={query} onChange={setQuery} placeholder="Search chats" />
      </div>
      <ul aria-label="Chats" className="scroll-thin min-h-0 flex-1 overflow-y-auto px-1 pb-2">
        {shown.map((chat) => (
          <li key={chat.id} className="group relative">
            <button
              type="button"
              aria-current={chat.id === activeId || undefined}
              title={chat.title}
              onClick={() => onOpen(chat.id)}
              className={cx(treeRow(chat.id === activeId), "mx-0 h-8 w-full text-left")}
            >
              <span className="min-w-0 flex-1 truncate">{chat.title}</span>
              <span className="shrink-0 text-[12px] tabular-nums text-text-tertiary transition-opacity group-focus-within:opacity-0 group-hover:opacity-0">
                {timeAgo((Date.now() - chat.updatedAt) / 1000)}
              </span>
            </button>
            <Button
              variant="quiet"
              size="xs"
              iconOnly
              leadingIcon={Trash2Icon}
              title="Delete"
              aria-label={`Delete ${chat.title}`}
              onClick={() => onDelete(chat.id)}
              className={cx(ROW_TOOL, "absolute top-1 right-1 hover:text-text-destructive")}
            />
          </li>
        ))}
        {shown.length === 0 && <li className="px-2 py-1.5 text-[13px] text-text-tertiary">No chat matches “{query.trim()}”.</li>}
      </ul>
    </>
  )
}

/** A new chat: a few questions to start with. */
export function CodyStart({ projectName, onAsk }: { projectName: string; onAsk: (prompt: string) => void }) {
  const { color, icon } = useSettings((s) => s.cody)
  return (
    <div className="mx-auto flex min-h-full max-w-[380px] flex-col justify-center py-6">
      <LiveMascot agentId="cody" color={color} icon={icon} size={56} className="ml-2" />
      <h3 className="mt-3 mb-2 px-3 text-[15px] font-medium break-words text-text-primary">Ask about {projectName}</h3>
      {STARTERS.map((starter) => (
        <button
          key={starter.name}
          type="button"
          onClick={() => onAsk(starter.prompt)}
          className={cx(treeRow(), "mx-0 h-9 w-full rounded-full px-3 text-left")}
        >
          <span className="min-w-0 flex-1 truncate">{starter.hint}</span>
          <span className="shrink-0 text-[12px] text-text-tertiary">/{starter.name}</span>
        </button>
      ))}
    </div>
  )
}

export interface AssistantPanelProps {
  projectId?: string
  projectName: string
  /** Relative file paths in the project, offered after `@` in the message box. */
  filePaths?: string[]
  expanded: boolean
  onToggleExpand: () => void
  onClose: () => void
}

export function AssistantPanel({
  projectId,
  projectName,
  filePaths = [],
  expanded,
  onToggleExpand,
  onClose,
}: AssistantPanelProps) {
  const keyLabel = useKeyLabel()
  const resolvedTheme = useResolvedTheme()
  const name = useCodyName()
  const desktop = isTauri()
  const [status, setStatus] = useState<OpenUiStatus | null>(null)
  const model = status?.model || status?.defaultModel || ""

  const [view, setView] = useState<"chat" | "chats" | "timings">("chat")
  const [chats, setChats] = useState<Chat[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [turns, setTurns] = useState<AgentTurnData[]>([])
  const [input, setInput] = useState("")
  const [attachedFiles, setAttachedFiles] = useState<string[]>([])
  const selectedCityFile = useCityStore((s) => s.selectedFile)
  const busy = turns.some((t) => t.status === "running")

  // Reading: whether new text keeps the end in view, whether there is more below, the turn at the top.
  const [follows, setFollows] = useState(true)
  const [moreBelow, setMoreBelow] = useState(false)
  const [topTurn, setTopTurn] = useState(0)

  const cancelRun = useRef<(() => void) | null>(null)
  const wantedChat = useRef<string | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const lastTop = useRef(0)
  const turnRefs = useRef(new Map<string, HTMLElement>())
  const inputRef = useRef<HTMLTextAreaElement>(null)

  // The model can be changed in Settings while the panel is open.
  useEffect(() => {
    const refresh = () => void getOpenUiStatus().then(setStatus, () => {})
    refresh()
    window.addEventListener("codecity:ai-config-changed", refresh)
    return () => window.removeEventListener("codecity:ai-config-changed", refresh)
  }, [])

  const loadChats = useCallback(async () => {
    if (!projectId || !isTauri()) return
    const rows = await listOpenUiThreads(projectId).catch(() => null)
    if (rows) setChats(rows.map((r) => ({ id: r.id, title: r.title, updatedAt: Date.parse(r.updatedAt) || Date.now() })))
  }, [projectId])

  useEffect(() => {
    if (status?.configured) void loadChats()
  }, [status?.configured, loadChats])

  useEffect(() => () => cancelRun.current?.(), [])

  useEffect(() => {
    if (view === "chat") return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return
      e.preventDefault()
      e.stopPropagation()
      setView("chat")
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [view])

  const measure = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    setMoreBelow(el.scrollHeight - el.scrollTop - el.clientHeight > NEAR_END_PX)
    const above = turns.filter((t) => (turnRefs.current.get(t.id)?.offsetTop ?? Infinity) <= el.scrollTop + 32)
    setTopTurn(Math.max(0, above.length - 1))
  }, [turns])

  // Runs at once, and again when the chat grows by itself: a diagram is drawn after its text
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const settle = () => {
      if (follows) el.scrollTop = el.scrollHeight
      measure()
    }
    settle()
    const grows = new ResizeObserver(settle)
    grows.observe(el)
    if (el.firstElementChild) grows.observe(el.firstElementChild)
    return () => grows.disconnect()
  }, [follows, measure, view])

  const showChat = (id: string | null, next: AgentTurnData[]) => {
    cancelRun.current?.()
    wantedChat.current = id
    setActiveId(id)
    setTurns(next)
    setFollows(true)
    if (!expanded) setView("chat")
  }

  const startNewChat = () => {
    showChat(null, [])
    requestAnimationFrame(() => inputRef.current?.focus())
  }

  const openChat = async (id: string) => {
    showChat(id, [])
    const messages = await getOpenUiMessages(id).catch(() => [])
    if (wantedChat.current === id) setTurns(messagesToTurns(messages))
  }

  const deleteChat = async (id: string) => {
    await deleteOpenUiThread(id).catch(() => {})
    await loadChats()
    if (activeId === id) showChat(null, [])
  }

  const sendMessage = useCallback(
    async (promptText: string) => {
      const question = promptText.trim()
      if (!question || busy) return
      setInput("")
      setFollows(true)
      setView((v) => (v === "timings" ? "chat" : v))

      const requestId = crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`
      const patch = (update: (t: AgentTurnData) => Partial<AgentTurnData>) =>
        setTurns((prev) => prev.map((t) => (t.id === requestId ? { ...t, ...update(t) } : t)))
      setTurns((prev) => [
        ...prev,
        { id: requestId, question, content: "", status: "running", startedAt: Date.now(), tools: [] },
      ])

      let unlisten: (() => void) | undefined
      let ended = false
      const end = (state: "done" | "stopped" | "error", error?: string) => {
        if (ended) return
        ended = true
        unlisten?.()
        cancelRun.current = null
        patch((t) => ({ status: state, error, elapsedMs: Date.now() - t.startedAt }))
      }
      cancelRun.current = () => {
        end("stopped")
        void cancelOpenUiChat(requestId)
      }

      try {
        if (!projectId) throw new Error("Open a project before you ask about it.")
        let threadId = activeId
        if (!threadId) {
          threadId = (await createOpenUiThread(projectId, chatTitle(question))).id
          if (ended) return
          setActiveId(threadId)
          void loadChats()
        }

        unlisten = await listen<OpenUiChunkEvent>(`openui:chunk:${requestId}`, ({ payload }) => {
          if (ended) return
          if (payload.kind === "tool_start" && payload.id) {
            const { id, name = "tool", arguments: args } = payload
            patch((t) => ({ tools: [...t.tools, { id, name, args, status: "running", startedAt: Date.now() }] }))
          } else if (payload.kind === "tool_result" && payload.id) {
            const output = payload.content ?? ""
            patch((t) => ({
              tools: t.tools.map((step) =>
                step.id === payload.id
                  ? {
                      ...step,
                      status: isToolError(output) ? "error" : "done",
                      output,
                      outputBytes: output.length,
                      durationMs: step.startedAt ? Math.max(1, Date.now() - step.startedAt) : undefined,
                    }
                  : step,
              ),
            }))
          } else if (payload.kind === "chunk") {
            const delta = payload.data?.choices?.[0]?.delta?.content
            if (delta) patch((t) => ({ content: t.content + delta }))
          } else if (payload.kind === "error") {
            end("error", payload.message || "The model did not answer.")
          } else if (payload.kind === "done") {
            end("done")
          }
        })
        if (ended) return unlisten()

        await startOpenUiChat({ requestId, projectId, threadId, model, userMessage: { role: "user", content: question }, assistantName: name })
      } catch (err) {
        end("error", errorText(err))
      }
    },
    [activeId, busy, loadChats, model, projectId],
  )

  /** What the buttons inside an answer do. */
  const handleAction = useCallback(
    (event: ActionEvent) => {
      const param = (name: string) => {
        const value = event.params?.[name]
        return typeof value === "string" ? value : ""
      }
      if (event.type === BuiltinActionType.ContinueConversation) {
        void sendMessage(param("message") || event.humanFriendlyMessage || "")
      } else if (event.type === BuiltinActionType.OpenUrl) {
        void openWebPage(param("url"))
      } else if (param("path") && (event.type === "OpenFile" || event.type === "FocusBuilding")) {
        const line = event.params?.line
        if (event.type === "OpenFile") {
          useEditorStore.getState().open(param("path"), typeof line === "number" ? `#L${line}` : null)
        } else {
          useEditorStore.getState().activate(null)
          useCityStore.getState().selectFile(param("path"))
        }
        if (expanded) onToggleExpand()
      }
    },
    [expanded, onToggleExpand, sendMessage],
  )

  const toggleView = (next: "chats" | "timings") => setView((v) => (v === next ? "chat" : next))

  const chatList = (
    <ChatList chats={chats} activeId={activeId} onOpen={(id) => void openChat(id)} onDelete={(id) => void deleteChat(id)} />
  )

  const conversation = (
    <div className="relative flex min-w-0 flex-1 flex-col">
      <div className="relative min-h-0 flex-1">
        <div
          ref={scrollRef}
          onScroll={(e) => {
            const el = e.currentTarget
            const left = el.scrollHeight - el.scrollTop - el.clientHeight
            const moved = el.scrollTop - lastTop.current
            lastTop.current = el.scrollTop
            // The smallest step up lets go of the end; only a way down to it takes hold again
            setFollows((now) => left <= 1 || (moved > 0 ? now || left <= NEAR_END_PX : now && moved === 0))
            measure()
          }}
          role="log"
          aria-label={`Chat with ${name}`}
          className={cx("h-full overflow-y-auto px-4 py-3", turns.length > 1 ? "no-scrollbar" : "scroll-thin", !follows && moreBelow && "cc-chat-has-more")}
        >
          {turns.length === 0 ? (
            !activeId && <CodyStart projectName={projectName} onAsk={(prompt) => void sendMessage(prompt)} />
          ) : (
            <div className={cx("mx-auto flex flex-col gap-5", expanded && "max-w-[740px]")}>
              {turns.map((turn, i) => (
                <div
                  key={turn.id}
                  ref={(el) => {
                    if (el) turnRefs.current.set(turn.id, el)
                    else turnRefs.current.delete(turn.id)
                  }}
                >
                  <AgentTurn turn={turn} latest={i === turns.length - 1} expanded={expanded} onAction={handleAction} />
                </div>
              ))}
            </div>
          )}
        </div>

        {turns.length > 1 && (
          <nav className="cc-bookmarks" aria-label="Questions in this chat">
            {turns.map((t, i) => (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setFollows(false)
                  scrollRef.current?.scrollTo({ top: (turnRefs.current.get(t.id)?.offsetTop ?? 0) - 8 })
                }}
                title={t.question}
                aria-label={`Go to question ${i + 1}`}
                aria-current={i === topTurn || undefined}
                className={cx("cc-bookmark", i === topTurn && "is-active")}
              />
            ))}
          </nav>
        )}

        {!follows && moreBelow && (
          <Button
            variant="quiet"
            size="small"
            iconOnly
            leadingIcon={ArrowDownIcon}
            aria-label="Go to the newest message"
            title="Go to the newest message"
            onClick={() => setFollows(true)}
            className="glass-float absolute bottom-3 left-1/2 z-10 -translate-x-1/2"
          />
        )}
      </div>

      <div className={cx("mx-auto w-full shrink-0 px-3 pt-1 pb-3", expanded && "max-w-[764px]")}>
        <ChatInput
          ref={inputRef}
          value={input}
          onChange={setInput}
          onSend={() => {
            const files = attachedFiles.map((f) => `- ${f}`).join("\n")
            setAttachedFiles([])
            void sendMessage(files ? `${input}\n\nFocus files:\n${files}` : input)
          }}
          busy={busy}
          onStop={() => cancelRun.current?.()}
          placeholder={`Ask ${name}`}
          files={filePaths}
          commands={COMMANDS}
          attached={attachedFiles}
          onAttachedChange={setAttachedFiles}
          currentFile={selectedCityFile}
        />
      </div>
    </div>
  )

  return (
    <ThemeProvider mode={resolvedTheme} lightTheme={codecityLight} darkTheme={codecityDark}>
      <div className="cc-agent-panel relative isolate flex h-full min-h-0 flex-col text-text-primary">
        <TopLight on={busy || (Boolean(status?.configured) && view === "chat" && turns.length === 0 && !activeId)} moving={busy} />
        <header className="flex h-12 shrink-0 items-center gap-1 pr-2.5 pl-4">
          <h2 className="shrink-0 text-[14px] font-medium">{name}</h2>
          {model && (
            <button
              type="button"
              title="Change the model"
              onClick={openModelSettings}
              className="h-7 min-w-0 truncate rounded-full px-1.5 text-[14px] text-text-tertiary hover:text-text-primary"
            >
              {model}
            </button>
          )}
          <span className="flex-1" />
          {status?.configured && (
            <>
              <Button variant="quiet" size="small" iconOnly leadingIcon={NotePencilIcon} onClick={startNewChat} title="New chat" aria-label="New chat" />
              <Button
                variant="quiet"
                size="small"
                iconOnly
                leadingIcon={HistoryIcon}
                onClick={() => toggleView("chats")}
                aria-pressed={view === "chats"}
                title="Chats"
                aria-label="Chats"
              />
            </>
          )}
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <Button variant="quiet" size="small" iconOnly leadingIcon={MoreIcon} title="More" aria-label="More" />
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content align="end" sideOffset={6} className={MENU_PANEL}>
                <DropdownMenu.Item className={MENU_ROW} onSelect={onToggleExpand}>
                  {expanded ? "Move to the side" : "Use the whole window"}
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  className={MENU_ROW}
                  disabled={turns.length === 0}
                  onSelect={() => void navigator.clipboard?.writeText(transcript(turns, name)).catch(() => {})}
                >
                  Copy chat
                </DropdownMenu.Item>
                {desktop && (
                  <>
                    <DropdownMenu.Item className={MENU_ROW} onSelect={() => toggleView("timings")}>
                      {view === "timings" ? "Hide timings" : "Show timings"}
                    </DropdownMenu.Item>
                    <DropdownMenu.Separator className={MENU_DIVIDER} />
                    <DropdownMenu.Item className={MENU_ROW} onSelect={openModelSettings}>
                      Model settings
                    </DropdownMenu.Item>
                  </>
                )}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
          <CloseButton size="sm" onClick={onClose} title={keyLabel("Close (⌘J)")} aria-label="Close the chat" />
        </header>

        {!desktop ? (
          <EmptyState title={`${name} works in the desktop app`} description="Your addresses and keys stay on this computer there." />
        ) : !status ? (
          <div className="flex flex-1 items-center justify-center">
            <Loader size="sm" variant="inline" text="Starting" />
          </div>
        ) : !status.configured ? (
          <EmptyState
            title={`Choose a model for ${name}`}
            description="It answers questions about this project. It can use a model on this computer, your own API key, or sample answers without a model."
            action={<Button onClick={openModelSettings}>Choose a model</Button>}
          />
        ) : view === "timings" ? (
          <AssistantTrace onClose={() => setView("chat")} />
        ) : view === "chats" && !expanded ? (
          <div className="flex min-h-0 flex-1 flex-col">{chatList}</div>
        ) : (
          <div className="flex min-h-0 flex-1">
            {view === "chats" && <aside className="flex w-[240px] shrink-0 flex-col">{chatList}</aside>}
            {conversation}
          </div>
        )}
      </div>
    </ThemeProvider>
  )
}
