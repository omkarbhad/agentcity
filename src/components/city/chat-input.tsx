"use client"

import { useId, useLayoutEffect, useMemo, useRef, useState } from "react"
import type { KeyboardEvent, Ref } from "react"
import { Button } from "@/components/base/buttons/button"
import { CloseButton } from "@/components/base/buttons/close-button"
import { GlassLight } from "@/components/ui/glass-light"
import { ArrowUpIcon, PlusIcon, StopIcon } from "@/components/ui/icons"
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
  /** The file open or selected in the city, offered first. */
  currentFile?: string | null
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
      return matchFiles(files, query, attached, currentFile).map((path) => ({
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
  }, [kind, query, files, commands, attached, currentFile])

  const listOpen = token !== null && options.length > 0 && closedFor !== value
  const selected = Math.min(choice, options.length - 1)
  const canSend = value.trim().length > 0 && !busy

  /** Types the `@` that opens the list of files. */
  function askForFile() {
    const before = value.slice(0, caret)
    const typed = /(^|\s)$/.test(before) ? `${before}@` : `${before} @`
    onChange(typed + value.slice(caret))
    setCaret(typed.length)
    setChoice(0)
    setClosedFor(null)
    boxRef.current?.focus()
  }

  function pick(option: (typeof options)[number]) {
    if (!token) return
    if (option.file) {
      onAttachedChange([...attached, option.file])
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
          className="glass-float absolute inset-x-0 bottom-full z-20 mb-1.5 max-h-60 overflow-y-auto rounded-[18px] p-1.5 scroll-thin"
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
                "flex h-8 cursor-pointer items-center gap-2 rounded-xl px-2.5 text-[13px]",
                i === selected && "bg-(--hover)",
              )}
            >
              {option.file && <FileIcon name={option.label} className="size-4 shrink-0" />}
              <span className="shrink-0 text-text-primary">{option.label}</span>
              <span className="min-w-0 truncate text-text-tertiary">{option.hint}</span>
            </li>
          ))}
        </ul>
      )}

      <div
        className={cx(
          "relative isolate rounded-3xl transition-[box-shadow,background-color] duration-300",
          busy ? "glass-light-host" : "glass-well",
        )}
      >
        <GlassLight off={!busy} />
        {attached.length > 0 && (
          <ul aria-label="Attached files" className="flex flex-wrap gap-1 px-3 pt-2.5">
            {attached.map((path) => (
              <li
                key={path}
                title={path}
                className="flex h-6 max-w-full items-center gap-1 rounded-full bg-(--selected) pr-1 pl-2 text-[12px]"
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

        <div className="flex items-end gap-1 p-2">
          <Button
            variant="quiet"
            size="small"
            iconOnly
            leadingIcon={PlusIcon}
            onClick={askForFile}
            title="Attach a file"
            aria-label="Attach a file"
            className="text-inherit"
          />
          <textarea
            ref={(node) => {
              boxRef.current = node
              if (typeof ref === "function") ref(node)
              else if (ref) ref.current = node
            }}
            rows={1}
            value={value}
            placeholder={placeholder}
            aria-label={placeholder}
            aria-controls={listOpen ? listId : undefined}
            aria-activedescendant={listOpen ? `${listId}-${selected}` : undefined}
            onChange={(e) => {
              onChange(e.target.value)
              setCaret(e.target.selectionStart)
              setChoice(0)
            }}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
            onKeyDown={handleKeys}
            className={cx(
              "block min-w-0 flex-1 resize-none self-center bg-transparent px-1 text-[14px] leading-[1.5] scroll-thin",
              busy ? "placeholder:text-current placeholder:opacity-75" : "placeholder:text-text-tertiary",
            )}
          />
          {busy ? (
            <Button variant="quiet" size="small" iconOnly leadingIcon={StopIcon} onClick={onStop} title="Stop" aria-label="Stop" className="text-inherit" />
          ) : (
            <Button type="submit" size="small" iconOnly leadingIcon={ArrowUpIcon} disabled={!canSend} title="Send" aria-label="Send" />
          )}
        </div>
      </div>
    </form>
  )
}
