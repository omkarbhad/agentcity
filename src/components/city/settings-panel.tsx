"use client"

import { startTransition, useEffect, useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { open as openFileDialog } from "@tauri-apps/plugin-dialog"
import { Dialog, DialogContent, DialogTitle } from "@codecity/ui/components/dialog"
import { Button } from "@/components/base/buttons/button"
import { AssistantMascot } from "@/components/logo"
import { AppIcon } from "@/components/ui/app-icon"
import { ChoiceMenu } from "@/components/ui/choice-menu"
import { AgentIcon, ChevronDownIcon, CircleAlertIcon, InfoIcon, PaletteIcon, type AppIconType } from "@/components/ui/icons"
import { OPEN_SETTINGS, openSettings, type SettingsTab } from "@/lib/open-settings"
import {
  APPEARANCES,
  FOLDER_DEPTHS,
  ISLAND_LAYOUTS,
  MONO_FONTS,
  TERRAIN_STYLES,
  UI_FONTS,
  useCodyName,
  useSettings,
  type IslandFolderDepth,
} from "@/lib/settings"
import { isTauri, repoFolder, setRepoFolder } from "@/lib/tauri"
import { cx } from "@/utils/cx"
import { AboutSettings } from "./about-settings"
import { AgentsSettings } from "./agents-settings"
import { AiSettings } from "./ai-settings"
import { DiagnosticsSettings } from "./diagnostics-settings"
import { ProblemText, Segments, SettingGroup, SettingRow, SwitchRow } from "./setting-rows"

const TABS: readonly { id: SettingsTab; label: string; icon?: AppIconType }[] = [
  { id: "appearance", label: "Appearance", icon: PaletteIcon },
  { id: "ai", label: "Cody" },
  { id: "agents", label: "Agents", icon: AgentIcon },
  { id: "diagnostics", label: "Diagnostics", icon: CircleAlertIcon },
  { id: "about", label: "About", icon: InfoIcon },
]

const DEPTHS = FOLDER_DEPTHS.map(({ key }) => ({ key, label: key }))

/** Picks a font; every name is written in its own. */
function FontMenu<K extends string>({
  label,
  value,
  fonts,
  onChange,
}: {
  label: string
  value: K
  fonts: { key: K; label: string; family: string }[]
  onChange: (key: K) => void
}) {
  return (
    <ChoiceMenu
      label={label}
      value={value}
      groups={[{ items: fonts.map((f) => ({ key: f.key, label: f.label, style: { fontFamily: f.family } })) }]}
      align="end"
      onChange={onChange}
    >
      <Button variant="secondary" size="small" trailingIcon={ChevronDownIcon} aria-label={label}>
        {fonts.find((f) => f.key === value)?.label}
      </Button>
    </ChoiceMenu>
  )
}

/** Where new copies of GitHub repositories go. */
function RepoFolderRow() {
  const queryClient = useQueryClient()
  const { data: folder } = useQuery({ queryKey: ["repo-folder"], queryFn: repoFolder })
  const [problem, setProblem] = useState<string | null>(null)
  const save = async (pick: () => Promise<string | null | undefined>) => {
    setProblem(null)
    try {
      const path = await pick()
      if (path !== undefined) queryClient.setQueryData(["repo-folder"], await setRepoFolder(path))
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error))
    }
  }
  const choose = async () =>
    (await openFileDialog({ directory: true, title: "Save GitHub repositories in", defaultPath: folder?.path })) ?? undefined

  return (
    <>
      <SettingRow
        title="Save GitHub repositories in"
        description={
          <>
            <span className="block truncate" title={folder?.path}>
              {folder?.isDefault ? "The app's own folder" : folder?.path}
            </span>
            Used for repositories you open from now on
          </>
        }
      >
        {folder?.isDefault === false && (
          <Button variant="quiet" size="small" onClick={() => void save(async () => null)}>
            Reset
          </Button>
        )}
        <Button variant="secondary" size="small" onClick={() => void save(choose)}>
          Choose folder
        </Button>
      </SettingRow>
      {problem && <ProblemText>{problem}</ProblemText>}
    </>
  )
}

function AppearanceSettings() {
  const s = useSettings()
  const terrain = TERRAIN_STYLES.find((t) => t.key === s.terrainStyle)
  const islands = ISLAND_LAYOUTS.find((l) => l.key === s.islandLayout)

  return (
    <div className="space-y-7">
      <SettingGroup title="Window">
        <SettingRow title="Theme">
          <Segments
            label="Theme"
            value={s.appearance}
            options={APPEARANCES}
            onChange={(appearance) => startTransition(() => s.setAppearance(appearance))}
          />
        </SettingRow>
        <SettingRow title="Text">
          <FontMenu label="Text font" value={s.uiFont} fonts={UI_FONTS} onChange={s.setUiFont} />
        </SettingRow>
        <SettingRow title="Code">
          <FontMenu label="Code font" value={s.monoFont} fonts={MONO_FONTS} onChange={s.setMonoFont} />
        </SettingRow>
      </SettingGroup>

      <SettingGroup title="City">
        <SettingRow title="Ground" description={terrain?.hint}>
          <Segments
            label="Ground"
            value={s.terrainStyle}
            options={TERRAIN_STYLES}
            onChange={(style) => startTransition(() => s.setTerrainStyle(style))}
          />
        </SettingRow>
        {s.terrainStyle !== "plain" && (
          <SettingRow title="Islands" description={islands?.hint}>
            <Segments
              label="Islands"
              value={s.islandLayout}
              options={ISLAND_LAYOUTS}
              onChange={(layout) => startTransition(() => s.setIslandLayout(layout))}
            />
          </SettingRow>
        )}
        {s.terrainStyle !== "plain" && s.islandLayout === "archipelago" && (
          <SettingRow
            title="Folder depth"
            description={FOLDER_DEPTHS[s.islandFolderDepth - 1].hint}
          >
            <Segments
              label="Folder depth"
              value={`${s.islandFolderDepth}`}
              options={DEPTHS}
              onChange={(depth) => startTransition(() => s.setIslandFolderDepth(Number(depth) as IslandFolderDepth))}
            />
          </SettingRow>
        )}
      </SettingGroup>

      <SettingGroup title="Files">
        {isTauri() && <RepoFolderRow />}
        <SwitchRow
          title="Lines in the file tree"
          description="Show which folder a file belongs to"
          isSelected={s.indentGuides}
          onChange={s.setIndentGuides}
        />
        <SwitchRow
          title="Colour plain text in Markdown"
          description="Headings, labels, numbers and quotes in text blocks without a language"
          isSelected={s.textHighlight}
          onChange={s.setTextHighlight}
        />
      </SettingGroup>
    </div>
  )
}

/** The rows of one tab. */
export function SettingsPanel({ tab }: { tab: SettingsTab }) {
  return (
    <>
      {tab === "appearance" && <AppearanceSettings />}
      {tab === "agents" && <AgentsSettings />}
      {tab === "ai" && <AiSettings />}
      {tab === "diagnostics" && <DiagnosticsSettings />}
      {tab === "about" && <AboutSettings />}
    </>
  )
}

/** The settings window of the whole app: mounted once, opened by `openSettings` or ⌘, on any page. */
export function SettingsDialog({ initialTab }: { initialTab?: SettingsTab }) {
  const [open, setOpen] = useState(initialTab !== undefined)
  const [tab, setTab] = useState<SettingsTab>(initialTab ?? "appearance")
  const codyName = useCodyName()

  useEffect(() => {
    const show = (event: Event) => {
      setTab((event as CustomEvent<SettingsTab>).detail)
      setOpen(true)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "," || !(event.metaKey || event.ctrlKey)) return
      event.preventDefault()
      openSettings()
    }
    window.addEventListener(OPEN_SETTINGS, show)
    window.addEventListener("keydown", onKeyDown)
    return () => {
      window.removeEventListener(OPEN_SETTINGS, show)
      window.removeEventListener("keydown", onKeyDown)
    }
  }, [])

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        aria-describedby={undefined}
        className="sm:max-w-[700px]"
        bar={
          <>
            <DialogTitle className="sr-only">Settings</DialogTitle>
            <nav aria-label="Settings" className="-ml-3 flex min-w-0 items-center gap-0.5">
              {TABS.map(({ id, label, icon }) => {
                const active = tab === id
                return (
                  <button
                    key={id}
                    type="button"
                    aria-current={active ? "page" : undefined}
                    onClick={() => setTab(id)}
                    className={cx(
                      "flex h-9 min-w-0 cursor-pointer items-center gap-2 rounded-full px-3.5 text-[14px] transition-colors",
                      active ? "bg-(--selected) text-text-primary" : "text-text-secondary hover:bg-(--hover) hover:text-text-primary",
                    )}
                  >
                    {icon ? <AppIcon icon={icon} className="size-4 shrink-0" /> : <AssistantMascot />}
                    <span className="truncate">{id === "ai" ? codyName : label}</span>
                  </button>
                )
              })}
            </nav>
          </>
        }
      >
        <div key={tab} className="h-[min(66vh,600px)] overflow-y-auto p-3 pb-6 scroll-thin">
          <SettingsPanel tab={tab} />
        </div>
      </DialogContent>
    </Dialog>
  )
}
