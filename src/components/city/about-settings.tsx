"use client"

import { useQuery } from "@tanstack/react-query"
import { getVersion } from "@tauri-apps/api/app"
import { Button } from "@/components/base/buttons/button"
import { useAppUpdate } from "@/lib/app-updater"
import { useSettings } from "@/lib/settings"
import { isTauri } from "@/lib/tauri"
import { ProblemText, SettingGroup, SettingRow, SwitchRow } from "./setting-rows"

/** Which version this is, and whether there is a newer one. */
export function AboutSettings() {
  const { data: current } = useQuery({ queryKey: ["app-version"], queryFn: getVersion, enabled: isTauri(), staleTime: Infinity })
  const { phase, version, progress, problem, check, download, restart } = useAppUpdate()
  const checkForUpdates = useSettings((s) => s.checkForUpdates)
  const setCheckForUpdates = useSettings((s) => s.setCheckForUpdates)

  const found = {
    idle: undefined,
    checking: "Looking for a newer version",
    current: "This is the newest version",
    available: `Version ${version} is out`,
    downloading: `Downloading version ${version}, ${progress}%`,
    ready: `Version ${version} is ready to install`,
  }[phase]

  return (
    <SettingGroup title="Version">
      <SettingRow title={current ? `Agentcity ${current}` : "Agentcity"} description={found}>
        {phase === "available" || phase === "downloading" ? (
          <Button variant="primary" size="small" disabled={phase === "downloading"} onClick={() => void download()}>
            Download
          </Button>
        ) : phase === "ready" ? (
          <Button variant="primary" size="small" onClick={() => void restart()}>
            Restart to update
          </Button>
        ) : (
          <Button variant="secondary" size="small" disabled={phase === "checking"} onClick={() => void check()}>
            Check for updates
          </Button>
        )}
      </SettingRow>
      {problem && <ProblemText>{problem}</ProblemText>}
      <SwitchRow
        title="Look for updates by itself"
        description="Asks GitHub when the app starts and every six hours. Nothing is installed until you say so"
        isSelected={checkForUpdates}
        onChange={setCheckForUpdates}
      />
    </SettingGroup>
  )
}
