"use client"

import { useId, useLayoutEffect, useMemo, useRef, useState } from "react"
import type { KeyboardEvent, Ref } from "react"
import { Button } from "@/components/base/buttons/button"
import { CloseButton } from "@/components/base/buttons/close-button"
import { AppIcon } from "@/components/ui/app-icon"
import { ArrowUpIcon, GitBranchIcon, PlusIcon, StopIcon } from "@/components/ui/icons"
import { cx } from "@/utils/cx"
import { activeToken, matchCommands, matchFiles, type ChatCommand } from "./chat-suggestions"
import { FileIcon } from "./file-icons"

const MAX_HEIGHT = 168

const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1)
const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")))

export interface ChatInputProps {
  ref?: Ref<HTMLTextAreaElement>
  value: string
  onChange: (value: string) => void
  onSend: () => void
  busy: boolean
  onStop: () => void
  placeholder: string
  /** Every file path in the project, offered after `@`. */
  files: string[]
  /** Offered after a leading `/`. */
  commands: ChatCommand[]
  attached: string[]
  onAttachedChange: (paths: string[]) => void
  /** File open or selected in the city, offered as a one-click attachment. */
  currentFile?: string | null
  branch?: string
  /** Rough share of the model's context already used, 0 to 100. */
  contextPercent: number
}

/** Message box for the assistant: `@` attaches files, `/` fills in a prepared question. */
export function ChatInput({
  ref,
  value,
  onChange,
  onSend,
  busy,
  onStop,
  placeholder,
  files,
  commands,
  attached,
  onAttachedChange,
  currentFile,
  branch,
  contextPercent,
}: ChatInputProps) {
  const listId = useId()
  const boxRef = useRef<HTMLTextAreaElement>(null)
  const [caret, setCaret] = useState(0)
  const [choice, setChoice] = useState(0)
  const [closedFor, setClosedFor] = useState<string | null>(null)

  useLayoutEffect(() => {
    const box = boxRef.current
    if (!box) return
    box.style.height = "auto"
    box.style.height = `${Math.min(box.scrollHeight, MAX_HEIGHT)}px`
  }, [value])

  const token = activeToken(value, caret)
  const kind = token?.kind
  const query = token?.query ?? ""
  const options = useMemo(() => {
    if (kind === "file") {
      return matchFiles(files, query, attached).map((path) => ({
        key: path,
        label: fileName(path),
        hint: folderOf(path),
        file: path,
        prompt: "",
      }))
    }
    if (kind === "command") {
      return matchCommands(commands, query).map((c) => ({
        key: c.name,
        label: `/${c.name}`,
        hint: c.hint,
        file: "",
        prompt: c.prompt,
      }))
    }
    return []
  }, [kind, query, files, commands, attached])

  const listOpen = token !== null && options.length > 0 && closedFor !== value
  const selected = Math.min(choice, options.length - 1)
  const canSend = value.trim().length > 0 && !busy

  function attach(path: string) {
    if (!attached.includes(path)) onAttachedChange([...attached, path])
  }

  function pick(option: (typeof options)[number]) {
    if (!token) return
    if (option.file) {
      attach(option.file)
      onChange(value.slice(0, token.start) + value.slice(caret))
      setCaret(token.start)
    } else {
      onChange(option.prompt)
      setCaret(option.prompt.length)
    }
    setChoice(0)
    boxRef.current?.focus()
  }

  function handleKeys(e: KeyboardEvent<HTMLTextAreaElement>) {
    // Enter that confirms an IME composition must not send the message.
    if (e.nativeEvent.isComposing) return
    if (listOpen) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault()
        const step = e.key === "ArrowDown" ? 1 : -1
        setChoice((selected + step + options.length) % options.length)
        return
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault()
        pick(options[selected])
        return
      }
      if (e.key === "Escape") {
        e.preventDefault()
        e.stopPropagation()
        setClosedFor(value)
        return
      }
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault()
      if (canSend) onSend()
    }
  }

  return (
    <form
      className="relative"
      onSubmit={(e) => {
        e.preventDefault()
        if (canSend) onSend()
      }}
    >
      {listOpen && (
        <ul
          id={listId}
          role="listbox"
          aria-label={kind === "file" ? "Project files" : "Commands"}
          className="absolute inset-x-0 bottom-full z-20 mb-1.5 max-h-60 overflow-y-auto rounded-lg border border-border-button-default bg-background-primary-default p-1 shadow-lg scroll-thin"
        >
          {options.map((option, i) => (
            <li
              key={option.key}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === selected}
              // Keep focus in the text box while clicking an option.
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setChoice(i)}
              onClick={() => pick(option)}
              className={cx(
                "flex h-7 cursor-pointer items-center gap-2 rounded-md px-2 text-[12px]",
                i === selected && "bg-background-secondary-default",
              )}
            >
              {option.file && <FileIcon name={option.label} className="size-4 shrink-0" />}
              <span className="shrink-0 text-text-primary">{option.label}</span>
              <span className="min-w-0 truncate text-text-tertiary">{option.hint}</span>
            </li>
          ))}
        </ul>
      )}

      <div className="rounded-lg border border-border-button-default bg-background-secondary-default transition-colors focus-within:border-border-button-active">
        {attached.length > 0 && (
          <ul aria-label="Attached files" className="flex flex-wrap gap-1 px-2.5 pt-2">
            {attached.map((path) => (
              <li
                key={path}
                title={path}
                className="flex h-6 max-w-full items-center gap-1 rounded-md border border-separator-border bg-background-primary-default pr-1 pl-1.5 text-[11.5px] text-text-secondary"
              >
                <FileIcon name={fileName(path)} className="size-3.5 shrink-0" />
                <span className="truncate">{fileName(path)}</span>
                <CloseButton
                  size="2xs"
                  aria-label={`Remove ${fileName(path)}`}
                  onClick={() => onAttachedChange(attached.filter((p) => p !== path))}
                />
              </li>
            ))}
          </ul>
        )}

        <textarea
          ref={(node) => {
            boxRef.current = node
            if (typeof ref === "function") ref(node)
            else if (ref) ref.current = node
          }}
          rows={1}
          value={value}
          placeholder={placeholder}
          aria-label="Message Cody"
          aria-controls={listOpen ? listId : undefined}
          aria-activedescendant={listOpen ? `${listId}-${selected}` : undefined}
          onChange={(e) => {
            onChange(e.target.value)
            setCaret(e.target.selectionStart)
            setChoice(0)
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onKeyDown={handleKeys}
          className="block w-full resize-none bg-transparent px-3 pt-2.5 pb-1 text-[13px] leading-[1.5] text-text-primary outline-none placeholder:text-text-tertiary scroll-thin"
        />

        <div className="flex items-center gap-1.5 px-2 pb-2 text-[11.5px] text-text-tertiary">
          {currentFile && !attached.includes(currentFile) && (
            <button
              type="button"
              title={`Attach ${currentFile}`}
              onClick={() => attach(currentFile)}
              className="flex h-6 min-w-0 items-center gap-1 rounded-md px-1.5 text-text-secondary outline-none hover:bg-background-tertiary-default focus-visible:ring-2 focus-visible:ring-border-focus-ring"
            >
              <AppIcon icon={PlusIcon} className="size-3 shrink-0" />
              <span className="truncate">{fileName(currentFile)}</span>
            </button>
          )}
          {branch && (
            <span title={`Branch ${branch}`} className="flex min-w-0 items-center gap-1 px-1">
              <AppIcon icon={GitBranchIcon} className="size-3 shrink-0" />
              <span className="truncate">{branch}</span>
            </span>
          )}
          <span className="ml-auto shrink-0 px-1 tabular-nums" title="Rough share of the model's context in use">
            {contextPercent}% used
          </span>
          {busy ? (
            <Button
              variant="secondary"
              size="xs"
              iconOnly
              leadingIcon={StopIcon}
              onClick={onStop}
              title="Stop"
              aria-label="Stop"
              className="size-7 shrink-0 rounded-md"
            />
          ) : (
            <Button
              type="submit"
              size="xs"
              iconOnly
              leadingIcon={ArrowUpIcon}
              disabled={!canSend}
              title="Send"
              aria-label="Send"
              className="size-7 shrink-0 rounded-md"
            />
          )}
        </div>
      </div>
    </form>
  )
}
