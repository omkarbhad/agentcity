export type FileCommand =
  | "selectAll" | "clear"
  | "copy" | "cut" | "paste" | "moveHere" | "duplicate"
  | "rename" | "trash" | "newFolder" | "open" | "up" | "undo"

export const onMac = () => typeof navigator !== "undefined" && /mac/i.test(navigator.platform)

type Keys = Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">

/** The command a key stands for in the file manager of this system, or null. */
export function fileCommand(e: Keys, mac = onMac()): FileCommand | null {
  const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
  if (!mod) {
    if (e.metaKey || e.ctrlKey || e.altKey) return null
    if (e.key === "F2") return "rename"
    if (e.key === "Escape") return "clear"
    if (e.key === "Delete") return mac ? null : "trash"
    return null
  }
  // With ⌥ the key itself is another character, so the place of the key counts.
  if (e.altKey) return e.code === "KeyV" && !e.shiftKey ? "moveHere" : null
  const key = e.key.toLowerCase()
  if (e.shiftKey) return key === "n" ? "newFolder" : null
  switch (key) {
    case "a": return "selectAll"
    case "c": return "copy"
    case "x": return "cut"
    case "v": return "paste"
    case "d": return "duplicate"
    case "z": return "undo"
    case "o": case "arrowdown": return "open"
    case "arrowup": return "up"
    case "backspace": return mac ? "trash" : null
    default: return null
  }
}

/** How the menus show the key of a command. */
export function shortcutLabel(command: FileCommand, mac = onMac()): string {
  const keys: Partial<Record<FileCommand, [string, string]>> = {
    selectAll: ["⌘A", "Ctrl+A"],
    copy: ["⌘C", "Ctrl+C"],
    cut: ["⌘X", "Ctrl+X"],
    paste: ["⌘V", "Ctrl+V"],
    moveHere: ["⌥⌘V", "Ctrl+Alt+V"],
    duplicate: ["⌘D", "Ctrl+D"],
    rename: ["F2", "F2"],
    trash: ["⌘⌫", "Del"],
    newFolder: ["⇧⌘N", "Ctrl+Shift+N"],
    open: ["⌘O", "Ctrl+O"],
    undo: ["⌘Z", "Ctrl+Z"],
  }
  return keys[command]?.[mac ? 0 : 1] ?? ""
}
