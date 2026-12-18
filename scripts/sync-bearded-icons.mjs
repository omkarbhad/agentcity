// Downloads Bearded Icons (BeardedBear/bearded-icons) SVGs into
// public/icons/bearded and writes a compact manifest.json matching
// public/icons/material/manifest.json.
// Usage: pnpm icons:bearded
import { execFileSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const out = join(root, "public/icons/bearded")
const TARBALL_URL = "https://codeload.github.com/BeardedBear/bearded-icons/tar.gz/refs/heads/master"

const tmp = mkdtempSync(join(tmpdir(), "bearded-icons-"))
const tarPath = join(tmp, "bearded.tar.gz")

try {
  console.log(`Downloading ${TARBALL_URL}...`)
  execFileSync("curl", ["-fsSL", "-o", tarPath, TARBALL_URL], { stdio: "inherit" })
  execFileSync("tar", ["-xzf", tarPath, "-C", tmp], { stdio: "inherit" })

  const repoDir = join(tmp, "bearded-icons-master")
  const themeJsonPath = join(repoDir, "bearded-icons.json")
  const iconsDir = join(repoDir, "icons")
  if (!existsSync(themeJsonPath) || !existsSync(iconsDir)) {
    throw new Error(`Expected bearded-icons.json and icons/ inside ${repoDir}`)
  }

  const raw = JSON.parse(readFileSync(themeJsonPath, "utf8"))
  const defs = raw.iconDefinitions ?? {}
  const svg = (id) => {
    const def = defs[id]
    return def?.iconPath ? basename(def.iconPath) : undefined
  }
  const mapIds = (obj = {}) =>
    Object.fromEntries(
      Object.entries(obj)
        .map(([k, id]) => [k.toLowerCase(), svg(id)])
        .filter(([, v]) => Boolean(v)),
    )

  const manifest = {
    file: svg(raw.file) ?? "default_file.svg",
    folder: svg(raw.folder) ?? "default_folder.svg",
    folderExpanded: svg(raw.folderExpanded) ?? "default_folder_opened.svg",
    fileNames: mapIds(raw.fileNames),
    fileExtensions: mapIds(raw.fileExtensions),
    languageIds: mapIds(raw.languageIds),
    folderNames: mapIds(raw.folderNames),
    folderNamesExpanded: mapIds(raw.folderNamesExpanded),
  }

  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  cpSync(iconsDir, out, { recursive: true })
  const license = join(repoDir, "LICENSE")
  if (existsSync(license)) cpSync(license, join(out, "LICENSE"))
  writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest))

  console.log(
    `bearded icons: ${Object.keys(manifest.fileExtensions).length} extensions, ${Object.keys(manifest.folderNames).length} folders → ${out}`,
  )
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
