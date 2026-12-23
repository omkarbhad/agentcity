export type SettingsTab = "appearance" | "ai" | "agents" | "diagnostics" | "about"

export const OPEN_SETTINGS = "codecity:open-settings"

/** Opens the settings window from anywhere (settings-panel.tsx). */
export function openSettings(tab: SettingsTab = "appearance") {
  window.dispatchEvent(new CustomEvent<SettingsTab>(OPEN_SETTINGS, { detail: tab }))
}
