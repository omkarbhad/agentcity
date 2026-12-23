export interface ChatCommand {
  name: string
  hint: string
  prompt: string
}

const MAX_FILES = 8

/** The `@file` or leading `/command` being typed at the caret, if any. */
export function activeToken(
  text: string,
  caret: number,
): { kind: "file" | "command"; query: string; start: number } | null {
  const before = text.slice(0, caret)
  const command = /^\/(\S*)$/.exec(before)
  if (command) return { kind: "command", query: command[1], start: 0 }
  const file = /(?:^|\s)@(\S*)$/.exec(before)
  if (file) return { kind: "file", query: file[1], start: caret - file[1].length - 1 }
  return null
}

/** Files for a query: the open one, names that start with it, then any path that contains it. */
export function matchFiles(files: string[], query: string, exclude: string[] = [], open?: string | null): string[] {
  const q = query.toLowerCase()
  const starts = open && !exclude.includes(open) && open.toLowerCase().includes(q) ? [open] : []
  const contains: string[] = []
  for (const path of files) {
    if (path === open || exclude.includes(path)) continue
    const lower = path.toLowerCase()
    if (lower.startsWith(q, lower.lastIndexOf("/") + 1)) {
      starts.push(path)
      if (starts.length === MAX_FILES) break
    } else if (contains.length < MAX_FILES && lower.includes(q)) {
      contains.push(path)
    }
  }
  return [...starts, ...contains].slice(0, MAX_FILES)
}

export function matchCommands(commands: ChatCommand[], query: string): ChatCommand[] {
  return commands.filter((c) => c.name.startsWith(query.toLowerCase()))
}
