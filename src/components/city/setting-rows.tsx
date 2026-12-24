"use client"

import { useRef, useState, type ReactNode } from "react"
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control"
import { Button } from "@/components/base/buttons/button"
import { Switch } from "@/components/base/switch/switch"
import { AppIcon } from "@/components/ui/app-icon"
import { CheckIcon, CopyIcon } from "@/components/ui/icons"
import { cx } from "@/utils/cx"

/** Settings that belong together: a quiet heading, then plain rows. */
export function SettingGroup({
  title,
  note,
  action,
  children,
}: {
  title: string
  note?: ReactNode
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <section>
      <div className="mb-1 flex min-h-7 items-center justify-between gap-4 px-4">
        <h3 className="text-[13px] text-text-tertiary">{title}</h3>
        {action}
      </div>
      {children}
      {note && <p className="mt-1 px-4 text-[12px] leading-relaxed text-text-tertiary">{note}</p>}
    </section>
  )
}

const ROW = "flex min-h-12 w-full items-center gap-4 rounded-[14px] px-4 py-2"

function RowText({ title, description }: { title: ReactNode; description?: ReactNode }) {
  return (
    <span className="min-w-0 flex-1 max-sm:basis-36">
      <span className="block text-[13px] text-text-primary">{title}</span>
      {description && <span className="mt-0.5 block text-[12px] leading-snug text-text-tertiary">{description}</span>}
    </span>
  )
}

/** A name on the left and its control on the right. */
export function SettingRow({
  title,
  description,
  leading,
  children,
}: {
  title: ReactNode
  description?: ReactNode
  leading?: ReactNode
  children?: ReactNode
}) {
  return (
    <div className={cx(ROW, "max-sm:flex-wrap max-sm:gap-y-2")}>
      {leading}
      <RowText title={title} description={description} />
      {children}
    </div>
  )
}

/** An on/off setting. The whole row toggles. */
export function SwitchRow({
  title,
  description,
  isSelected,
  isDisabled,
  onChange,
}: {
  title: string
  description?: string
  isSelected: boolean
  isDisabled?: boolean
  onChange: (on: boolean) => void
}) {
  return (
    <Switch isSelected={isSelected} isDisabled={isDisabled} onChange={onChange} className={cx(ROW, "transition-colors hover:bg-(--hover)")}>
      <RowText title={title} description={description} />
    </Switch>
  )
}

/** One of a list of choices, checked when it is the one in use. */
export function ChoiceRow({
  title,
  description,
  selected,
  onSelect,
}: {
  title: string
  description?: string
  selected: boolean
  onSelect: () => void
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      className={cx(
        ROW,
        "cursor-pointer text-left transition-colors hover:bg-(--hover)",
      )}
    >
      <RowText title={title} description={description} />
      <AppIcon icon={CheckIcon} className={cx("size-4 shrink-0 text-(--cream)", !selected && "invisible")} />
    </button>
  )
}

/** One choice out of two to five, side by side. */
export function Segments<K extends string>({
  label,
  value,
  options,
  onChange,
  className,
}: {
  label: string
  value: K
  options: readonly { key: K; label: string }[]
  onChange: (key: K) => void
  className?: string
}) {
  return (
    <SegmentedControl
      aria-label={label}
      selectedKeys={new Set([value])}
      onSelectionChange={(keys) => {
        const chosen = options.find((o) => keys.has(o.key))
        if (chosen) onChange(chosen.key)
      }}
      className={cx("shrink-0", className)}
    >
      {options.map((o) => (
        <SegmentedControlItem key={o.key} id={o.key} className={cx(className?.includes("w-full") && "flex-1 px-1 text-[13px]")}>
          {o.label}
        </SegmentedControlItem>
      ))}
    </SegmentedControl>
  )
}

/** Copies `text`; the icon turns into a check for a moment. */
export function CopyButton({ text, label, disabled }: { text: string; label: string; disabled?: boolean }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef(0)
  return (
    <Button
      variant="quiet"
      size="xs"
      iconOnly
      leadingIcon={copied ? CheckIcon : CopyIcon}
      aria-label={copied ? "Copied" : label}
      title={copied ? "Copied" : label}
      disabled={disabled}
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true)
          window.clearTimeout(timer.current)
          timer.current = window.setTimeout(() => setCopied(false), 1600)
        })
      }}
    />
  )
}

/** Text to paste somewhere else, with its copy button in the corner. `secret` is copied but not shown. */
export function CodeBlock({ code, secret, label }: { code: string; secret?: string; label: string }) {
  return (
    <div className="glass-well relative rounded-xl">
      <pre className="scroll-thin overflow-x-auto py-2.5 pr-11 pl-3 font-mono text-[12px] leading-relaxed text-text-primary">
        {secret ? code.replaceAll(secret, "••••••••") : code}
      </pre>
      <span className="absolute top-2 right-2">
        <CopyButton text={code} label={label} />
      </span>
    </div>
  )
}

/** Something that went wrong, said where it happened. */
export function ProblemText({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="px-4 text-[12px] leading-relaxed text-(--sev-high)">
      {children}
    </p>
  )
}
