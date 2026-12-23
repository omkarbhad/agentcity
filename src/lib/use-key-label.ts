import { useSyncExternalStore } from "react"
import { onMac } from "./file-shortcuts"

/** "⌘K" as the keyboard of this system has it: "Ctrl+K" on Windows and Linux. */
export function keyLabel(text: string, mac = onMac()): string {
  return mac ? text : text.replace(/⌘(?=[^\s/])/g, "Ctrl+").replace(/⌘/g, "Ctrl")
}

const never = () => () => {}

/** `keyLabel` for text that is part of the built page: the page is built once, for every system. */
export function useKeyLabel(): (text: string) => string {
  const mac = useSyncExternalStore(never, onMac, () => true)
  return (text) => keyLabel(text, mac)
}
