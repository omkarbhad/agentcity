import { readFileSync } from "node:fs"
import { expect, it } from "vitest"

it("finds every request of the window in the backend file it is sent to", () => {
  const router = readFileSync("src-tauri/src/rpc.rs", "utf8")
  const files = new Map<string, string>()
  for (const [, names, file] of router.matchAll(/((?:"\w+"(?: \| )?)+) => (\w+)::dispatch/g)) {
    const code = readFileSync(`src-tauri/src/rpc/${file}.rs`, "utf8")
    for (const [, name] of names.matchAll(/"(\w+)"/g)) files.set(name, code)
  }
  const requests = [...readFileSync("src/lib/tauri.ts", "utf8").matchAll(/rpc(?:<[^(]*>)?\(\s*"([\w.]+)"/g)].map((match) => match[1])

  expect(requests.length).toBeGreaterThan(80)
  expect(requests.filter((request) => !files.get(request.split(".")[0])?.includes(`"${request}"`))).toEqual([])
})
