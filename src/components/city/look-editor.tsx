import type { ReactNode } from "react"
import { CHARACTERS, MASCOT_COLORS } from "@/lib/visualization/mascot-characters"
import { mascotFor } from "@/lib/visualization/mascots"
import { cx } from "@/utils/cx"
import { MascotSprite } from "./mascot-sprite"

interface Look {
  color: string
  icon: string
}

function Choices({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-4 px-4 py-2">
      <span className="w-16 shrink-0 text-[13px] text-text-primary">{label}</span>
      <div role="radiogroup" aria-label={label} className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
        {children}
      </div>
    </div>
  )
}

function Choice({ label, selected, onSelect, children }: { label: string; selected: boolean; onSelect: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      aria-label={label}
      title={label}
      onClick={onSelect}
      className={cx("flex h-12 min-w-14 cursor-pointer items-center justify-center rounded-[14px] px-2 transition-colors", selected ? "bg-(--selected)" : "hover:bg-(--hover)")}
    >
      {children}
    </button>
  )
}

const pool = (shades: readonly string[]) => `radial-gradient(130% 160% at 10% 12%, ${shades.join(", ")})`

/** A row of colours, one of them in use. */
export function ColorChoices({ colors = MASCOT_COLORS, value, onChange }: { colors?: readonly { label: string; value: string; shades: readonly string[] }[]; value?: string; onChange: (color: string) => void }) {
  return (
    <Choices label="Colour">
      {colors.map((color) => (
        <Choice key={color.label} label={color.label} selected={color.value === value} onSelect={() => onChange(color.value)}>
          <span className="h-6 w-10 rounded-full" style={{ backgroundImage: pool(color.shades) }} />
        </Choice>
      ))}
    </Choices>
  )
}

/** Picks the face and the colour of Cody or an agent. `ownColor` is the one an agent has by itself. */
export function LookEditor({ agentId, look, ownColor, onChange }: { agentId: string; look: Look; ownColor?: string; onChange: (change: Partial<Look>) => void }) {
  const isCharacter = CHARACTERS.some(({ id }) => id === look.icon)
  const picked = MASCOT_COLORS.find(({ value }) => value === look.color)
  const faces = [...(ownColor ? [{ id: "robot", label: "Its own" }] : []), ...CHARACTERS]
  const colors = [
    ...(ownColor ? [{ label: "Its own", value: ownColor, shades: mascotFor(agentId, { color: ownColor, icon: look.icon }).layers[0].colors }] : []),
    ...MASCOT_COLORS,
  ]
  return (
    <>
      <Choices label="Face">
        {faces.map(({ id, label }) => (
          <Choice key={id} label={label} selected={isCharacter ? look.icon === id : id === "robot"} onSelect={() => onChange({ icon: id })}>
            <MascotSprite agentId={agentId} color={look.color} icon={id} size={30} />
          </Choice>
        ))}
      </Choices>
      <ColorChoices colors={colors} value={picked ? picked.value : ownColor} onChange={(color) => onChange({ color })} />
    </>
  )
}
