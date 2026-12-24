// On Windows, Next writes out/x/__next.x/__PAGE__.txt, but the app asks for out/x/__next.x.__PAGE__.txt
// and never opens that page (vercel/next.js#85374). On other systems there is nothing to rename.
import { readdirSync, renameSync } from "node:fs"
import { join, sep } from "node:path"

const out = process.argv[2] ?? "out"
for (const file of readdirSync(out, { recursive: true })) {
  const parts = file.split(sep)
  const first = parts.findIndex((part) => part.startsWith("__next."))
  if (first === -1 || first === parts.length - 1 || !file.endsWith(".txt")) continue
  renameSync(join(out, file), join(out, ...parts.slice(0, first), parts.slice(first).join(".")))
}
