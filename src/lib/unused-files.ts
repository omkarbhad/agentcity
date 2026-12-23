import type { FileData } from "@/lib/types/city"

/** Languages whose imports lead to a file; in others a file without importers proves nothing. */
const FOLLOWED = /\.([cm]?[jt]sx?|vue|svelte|astro|py)$/i

/** Started by a tool, a framework or a person instead of an import. */
const ENTRY_FOLDER = /(^|\/)(tests?|__tests__|__mocks__|e2e|specs?|scripts?|bin|tools|pages|routes|public|migrations|\.[^/]+)\//i
const ENTRY_NAME =
  /^(\.|index\.|main\.|cli\.|app\.|server\.|page\.|layout\.|route\.|loading\.|error\.|not-found\.|middleware\.|manage\.|setup|conftest|test_|__(init|main)__)|\.(test|spec|e2e|stories|story|config|setup|d)\.|_test\.|worker/i

/** Code that no other file imports, so it may be dead. Files that start on their own do not count. */
export function isUnused({ path, importedBy }: Pick<FileData, "path" | "importedBy">): boolean {
  if (importedBy.length > 0 || !FOLLOWED.test(path)) return false
  return !ENTRY_FOLDER.test(path) && !ENTRY_NAME.test(path.slice(path.lastIndexOf("/") + 1))
}
