"use client"

import type { CSSProperties, ReactNode } from "react"
import { DropdownMenu } from "radix-ui"
import { MENU_LABEL, MENU_PANEL, MENU_ROW } from "@/components/base/dropdown/menu-styles"
import { Kbd } from "@/components/base/kbd/kbd"
import { AppIcon } from "@/components/ui/app-icon"
import { CheckIcon, type AppIconType } from "@/components/ui/icons"
import { cx } from "@/utils/cx"

export interface Choice<K extends string> {
  key: K
  label: string
  /** A second line that says what the choice does. */
  hint?: string
  shortcut?: string
  icon?: AppIconType
  /** The colours the choice paints with, drawn as a strip. */
  colors?: string[]
  style?: CSSProperties
}

/** A menu that picks one of its items. Groups without items are left out. */
export function ChoiceMenu<K extends string>({
  label,
  value,
  groups,
  align = "start",
  onChange,
  children,
}: {
  /** Names the menu for screen readers. */
  label: string
  value: K
  groups: { label?: string; items: Choice<K>[] }[]
  align?: "start" | "center" | "end"
  onChange: (key: K) => void
  /** The button that opens it. */
  children: ReactNode
}) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>{children}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align={align}
          sideOffset={6}
          className={cx(MENU_PANEL, "max-h-[min(420px,var(--radix-dropdown-menu-content-available-height))] max-w-[320px]")}
        >
          <DropdownMenu.RadioGroup aria-label={label} value={value} onValueChange={(key) => onChange(key as K)}>
            {groups
              .filter((group) => group.items.length > 0)
              .map((group, i) => (
                <DropdownMenu.Group key={group.label ?? i}>
                  {group.label && <DropdownMenu.Label className={MENU_LABEL}>{group.label}</DropdownMenu.Label>}
                  {group.items.map((item) => (
                    <DropdownMenu.RadioItem
                      key={item.key}
                      value={item.key}
                      className={cx(MENU_ROW, "text-(--cream)", item.hint && "py-1.5")}
                      style={item.style}
                    >
                      {item.icon && <AppIcon icon={item.icon} className="size-4 shrink-0 text-(--dim)" />}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{item.label}</span>
                        {item.hint && <span className="block text-[12px] text-(--dim)">{item.hint}</span>}
                        {item.colors && (
                          <span className="mt-1.5 flex h-1.5 max-w-[120px] overflow-hidden rounded-full" aria-hidden="true">
                            {item.colors.map((color) => (
                              <span key={color} className="flex-1" style={{ backgroundColor: color }} />
                            ))}
                          </span>
                        )}
                      </span>
                      <span className="flex size-4 shrink-0 items-center justify-center">
                        <DropdownMenu.ItemIndicator>
                          <AppIcon icon={CheckIcon} className="size-3.5" />
                        </DropdownMenu.ItemIndicator>
                      </span>
                      {item.shortcut && <Kbd className="shrink-0">{item.shortcut}</Kbd>}
                    </DropdownMenu.RadioItem>
                  ))}
                </DropdownMenu.Group>
              ))}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
