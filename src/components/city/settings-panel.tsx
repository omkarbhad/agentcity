"use client"

import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/base/segmented-control/segmented-control"
import { SwitchCard } from "@/components/base/switch/switch-card"
import {
  APPEARANCES,
  FILE_ICON_THEMES,
  MONO_FONTS,
  UI_FONTS,
  useSettings,
  type Appearance,
} from "@/lib/settings"
import { FileIcon } from "./file-icons"
import { DISTRICT_PALETTE as P } from "@/lib/theme"

// Sample names shown beside each icon set.
const SAMPLES: { name: string; folder?: boolean; color?: string }[] = [
  { name: "src", folder: true },
  { name: "index.tsx", color: P[0] },
  { name: "main.rs", color: P[4] },
  { name: "app.py", color: P[1] },
  { name: "package.json", color: P[3] },
  { name: "README.md", color: P[2] },
  { name: "Dockerfile", color: P[5] },
]

function SectionLabel({ children }: { children: string }) {
  return (
    <p className="mb-2 text-[11px] font-semibold text-(--cream)">{children}</p>
  )
}

export function SettingsPanel() {
  const appearance = useSettings((s) => s.appearance)
  const setAppearance = useSettings((s) => s.setAppearance)
  const uiFont = useSettings((s) => s.uiFont)
  const setUiFont = useSettings((s) => s.setUiFont)
  const monoFont = useSettings((s) => s.monoFont)
  const setMonoFont = useSettings((s) => s.setMonoFont)
  const fileIconTheme = useSettings((s) => s.fileIconTheme)
  const setFileIconTheme = useSettings((s) => s.setFileIconTheme)
  const indentGuides = useSettings((s) => s.indentGuides)
  const setIndentGuides = useSettings((s) => s.setIndentGuides)

  return (
    <div className="flex-1 overflow-y-auto px-3 pt-2 pb-5 scroll-thin">
      <section className="mb-5">
        <SectionLabel>Appearance</SectionLabel>
        <SegmentedControl
          aria-label="Appearance"
          variant="solid"
          selectedKeys={new Set([appearance])}
          onSelectionChange={(keys) => {
            const first = [...keys][0]
            if (typeof first === "string") setAppearance(first as Appearance)
          }}
          className="w-full"
        >
          {APPEARANCES.map((a) => (
            <SegmentedControlItem key={a.key} id={a.key} className="flex-1 justify-center">
              {a.label}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      </section>

      <section className="mb-5">
        <SectionLabel>UI font</SectionLabel>
        <div role="radiogroup" aria-label="UI font" className="grid grid-cols-1 gap-1.5">
          {UI_FONTS.map((f) => {
            const active = uiFont === f.key
            return (
              <button
                key={f.key}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => setUiFont(f.key)}
                style={{ fontFamily: f.family }}
                className={`flex items-center justify-between gap-2 rounded-[10px] border px-3 py-2 text-left transition-colors ${
                  active
                    ? "border-primary/60 bg-(--bg-card)"
                    : "border-(--border-pixel) bg-(--bg-card)/45 hover:border-(--border-light) hover:bg-(--bg-card)"
                }`}
              >
                <span className="text-[12.5px] font-medium text-(--cream)">{f.label}</span>
                <span className="truncate text-[11px] text-(--muted)">{f.preview}</span>
              </button>
            )
          })}
        </div>
      </section>

      <section className="mb-5">
        <SectionLabel>Code & mono font</SectionLabel>
        <div role="radiogroup" aria-label="Code and mono font" className="grid grid-cols-1 gap-1.5">
          {MONO_FONTS.map((f) => {
            const active = monoFont === f.key
            return (
              <button
                key={f.key}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => setMonoFont(f.key)}
                className={`flex items-center justify-between gap-2 rounded-[10px] border px-3 py-2 text-left transition-colors ${
                  active
                    ? "border-primary/60 bg-(--bg-card)"
                    : "border-(--border-pixel) bg-(--bg-card)/45 hover:border-(--border-light) hover:bg-(--bg-card)"
                }`}
              >
                <span className="shrink-0 text-[12.5px] font-medium text-(--cream)">{f.label}</span>
                <span
                  style={{ fontFamily: f.family }}
                  className="truncate text-[11px] text-(--muted)"
                >
                  {f.preview}
                </span>
              </button>
            )
          })}
        </div>
      </section>

      <section>
        <SectionLabel>File icons</SectionLabel>
        <div role="radiogroup" aria-label="File icons" className="flex flex-col gap-1.5">
          {FILE_ICON_THEMES.map((t) => {
            const active = fileIconTheme === t.key
            return (
              <button
                key={t.key}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => setFileIconTheme(t.key)}
                className={`flex flex-col gap-2 rounded-[12px] border px-3 py-2.5 text-left transition-[border-color,background-color,transform] duration-100 active:translate-y-px ${
                  active
                    ? "border-primary/60 bg-(--bg-card)"
                    : "border-(--border-pixel) bg-(--bg-card)/45 hover:border-(--border-light) hover:bg-(--bg-card)"
                }`}
              >
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-[12.5px] font-semibold text-(--cream)">
                    {t.label}
                  </span>
                  <span className="truncate text-[11px] text-(--muted)">{t.description}</span>
                </span>
                <span className="flex items-center gap-2" aria-hidden="true">
                  {SAMPLES.map((s) => (
                    <FileIcon key={s.name} name={s.name} folder={s.folder} color={s.color} theme={t.key} />
                  ))}
                </span>
              </button>
            )
          })}
        </div>
      </section>

      <section className="mt-5">
        <SectionLabel>File tree</SectionLabel>
        <SwitchCard
          title="Indent guides"
          description="Show vertical nesting lines in Explorer"
          isSelected={indentGuides}
          onChange={setIndentGuides}
        />
      </section>
    </div>
  )
}
