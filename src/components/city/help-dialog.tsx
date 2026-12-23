"use client"

import { Dialog, DialogContent, DialogTitle } from "@codecity/ui/components/dialog"
import { useKeyLabel } from "@/lib/use-key-label"

const SHAPES: [shape: string, meaning: string][] = [
  ["Height", "Lines of code"],
  ["Width", "Number of functions"],
  ["Plot of ground", "Folder"],
  ["Colour", "Part of the project"],
  ["Round tower", "UI component"],
  ["Mast with a red light", "High complexity"],
]

const MOUSE: [action: string, keys: string][] = [
  ["Select a building", "Click"],
  ["Move over the city", "Drag"],
  ["Turn around it", "Right drag"],
  ["Zoom", "Scroll"],
]

const KEYS: [action: string, keys: string][] = [
  ["Search", "⌘K or /"],
  ["Chat about the project", "⌘J"],
  ["Explorer", "⌘B or L"],
  ["Settings", "⌘,"],
  ["Move over the city", "W A S D"],
  ["See all of it", "R"],
  ["Next file", "Tab"],
  ["Deselect", "Esc"],
  ["Names on or off", "B"],
  ["Colours", "1 to 5"],
]

function Rows({ title, rows }: { title: string; rows: [name: string, value: string][] }) {
  const keyLabel = useKeyLabel()
  return (
    <section>
      <h3 className="px-4 pb-1 text-[13px] text-(--dim)">{title}</h3>
      <dl className="text-[13px]">
        {rows.map(([name, value]) => (
          <div key={name} className="flex min-h-8 items-center justify-between gap-6 px-4 py-1">
            <dt className="text-(--cream)">{name}</dt>
            <dd className="text-right text-(--muted)">{keyLabel(value)}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

/** What the city's shapes mean, and how to move around it. Opened with "?". */
export function HelpDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent aria-describedby={undefined} className="sm:max-w-[760px]" bar={<DialogTitle className="text-[16px]">Help</DialogTitle>}>
        <div className="scroll-thin grid min-h-0 gap-x-4 gap-y-6 overflow-y-auto px-3 py-5 sm:grid-cols-2">
          <div className="flex flex-col gap-6">
            <Rows title="Buildings" rows={SHAPES} />
            <Rows title="Mouse" rows={MOUSE} />
          </div>
          <Rows title="Keys" rows={KEYS} />
        </div>
      </DialogContent>
    </Dialog>
  )
}
