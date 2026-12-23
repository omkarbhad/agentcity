/**
 * Short names for folders on a map: the last part of the path, or the last two
 * where that alone could mean more than one of them ("core/src", "ui/src").
 */
export function shortFolderNames(folders: Iterable<string>): Map<string, string> {
  const list = [...folders]
  const tail = (folder: string, parts: number) => folder.split("/").slice(-parts).join("/")
  const seen = new Map<string, number>()
  for (const folder of list) seen.set(tail(folder, 1), (seen.get(tail(folder, 1)) ?? 0) + 1)
  return new Map(list.map((folder) => [folder, tail(folder, seen.get(tail(folder, 1)) === 1 ? 1 : 2)]))
}
