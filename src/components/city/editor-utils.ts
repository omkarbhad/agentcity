// Helpers shared by the editor: language ids, function lookup, GitHub links.

export type FileKind =
  | "markdown"
  | "mdx"
  | "mermaid"
  | "notebook"
  | "json"
  | "jsonl"
  | "table"
  | "sqlite"
  | "archive"
  | "pdf"
  | "epub"
  | "document"
  | "tensor"
  | "model3d"
  | "font"
  | "hex"
  | "diff"
  | "log"
  | "har"
  | "webpage"
  | "svg"
  | "video"
  | "audio"
  | "image"
  | "code"

export function getFileKind(path: string): FileKind {
  const lower = path.toLowerCase()
  if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz")) return "archive"
  const ext = lower.split(".").pop() ?? ""
  switch (ext) {
    case "md":
    case "markdown":
      return "markdown"
    case "mdx":
      return "mdx"
    case "mmd":
    case "mermaid":
      return "mermaid"
    case "ipynb":
      return "notebook"
    case "json":
    case "jsonc":
    case "webmanifest":
      return "json"
    case "jsonl":
    case "ndjson":
      return "jsonl"
    case "csv":
    case "tsv":
    case "psv":
    case "ssv":
      return "table"
    case "db":
    case "sqlite":
    case "sqlite3":
    case "db3":
      return "sqlite"
    case "pdf":
      return "pdf"
    case "epub":
      return "epub"
    case "safetensors":
    case "gguf":
    case "npy":
    case "npz":
    case "parquet":
      return "tensor"
    case "glb":
    case "gltf":
    case "obj":
    case "stl":
    case "ply":
      return "model3d"
    case "ttf":
    case "otf":
    case "woff":
    case "woff2":
      return "font"
    case "diff":
    case "patch":
      return "diff"
    case "log":
      return "log"
    case "har":
      return "har"
    case "wasm":
    case "bin":
    case "dat":
    case "dylib":
    case "so":
    case "o":
    case "exe":
    case "dll":
      return "hex"
    case "docx":
    case "xlsx":
    case "pptx":
    case "odt":
    case "rtf":
      return "document"
    case "zip":
    case "tar":
    case "gz":
    case "jar":
    case "whl":
    case "apk":
      return "archive"
    case "html":
    case "htm":
      return "webpage"
    case "svg":
      return "svg"
    case "mp4":
    case "webm":
    case "mov":
    case "m4v":
    case "ogv":
      return "video"
    case "mp3":
    case "wav":
    case "ogg":
    case "m4a":
    case "flac":
    case "aac":
    case "opus":
      return "audio"
    case "png":
    case "jpg":
    case "jpeg":
    case "gif":
    case "webp":
    case "avif":
    case "ico":
    case "bmp":
      return "image"
    default:
      return "code"
  }
}

export function isMediaKind(kind: FileKind): kind is "video" | "audio" | "image" | "pdf" {
  return kind === "video" || kind === "audio" || kind === "image" || kind === "pdf"
}

export function isStructuredBinaryKind(
  kind: FileKind,
): kind is "sqlite" | "archive" | "document" | "epub" | "tensor" | "model3d" | "font" | "hex" {
  return (
    kind === "sqlite" ||
    kind === "archive" ||
    kind === "document" ||
    kind === "epub" ||
    kind === "tensor" ||
    kind === "model3d" ||
    kind === "font" ||
    kind === "hex"
  )
}

export function hasPreviewMode(kind: FileKind): boolean {
  return (
    kind === "markdown" ||
    kind === "mdx" ||
    kind === "mermaid" ||
    kind === "notebook" ||
    kind === "json" ||
    kind === "jsonl" ||
    kind === "table" ||
    kind === "diff" ||
    kind === "log" ||
    kind === "har" ||
    kind === "webpage" ||
    kind === "svg"
  )
}

export function getLang(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? ""
  const map: Record<string, string> = {
    ts: "typescript", tsx: "typescript", js: "javascript", jsx: "javascript",
    py: "python", rs: "rust", go: "go", java: "java", c: "c", cpp: "cpp",
    h: "c", hpp: "cpp", cu: "cpp", cuh: "cpp", ptx: "asm", ll: "llvm",
    hlsl: "glsl", wgsl: "glsl", css: "css", scss: "css", html: "html", ipynb: "json", json: "json", jsonl: "json", ndjson: "json",
    md: "markdown", mdx: "mdx", mmd: "mermaid", mermaid: "mermaid", yaml: "yaml", yml: "yaml", toml: "toml", sh: "bash",
    zsh: "bash", rb: "ruby", php: "php", swift: "swift", kt: "kotlin",
  }
  return map[ext] ?? "text"
}

export function languageFilenameFor(path: string): string {
  const leaf = path.split("/").pop() ?? path
  if (leaf.toLowerCase().endsWith(".ipynb")) return "notebook.json"
  return leaf
}

// Find the line number where a function is defined
export function findFunctionLine(code: string, functionName: string, lang: string): number | null {
  const lines = code.split("\n")

  // Language-specific patterns, most specific first: every line is tried
  // against a pattern before the next one, so a definition wins over an
  // earlier call site that only matches the looser `name(` pattern.
  const patterns: RegExp[] = []

  if (["typescript", "javascript"].includes(lang)) {
    patterns.push(
      new RegExp(`\\bfunction\\s+${escapeRegex(functionName)}\\b`),
      new RegExp(`\\b${escapeRegex(functionName)}\\s*[:=]\\s*(?:async\\s+)?(?:function|\\()`),
      new RegExp(`\\b(?:const|let|var)\\s+${escapeRegex(functionName)}\\s*=`),
      // Method definitions (`name(args) {`) and, failing that, any call.
      new RegExp(`^\\s*(?:(?:public|private|protected|static|async|get|set)\\s+)*${escapeRegex(functionName)}\\s*\\(.*\\)\\s*(?::[^=]*)?\\{\\s*$`),
      new RegExp(`\\b${escapeRegex(functionName)}\\s*\\(`),
    )
  } else if (lang === "python") {
    patterns.push(new RegExp(`^\\s*(?:async\\s+)?def\\s+${escapeRegex(functionName)}\\b`))
  } else if (lang === "go") {
    patterns.push(new RegExp(`^func\\s+(?:\\(.*?\\)\\s+)?${escapeRegex(functionName)}\\b`))
  } else if (lang === "rust") {
    patterns.push(new RegExp(`\\bfn\\s+${escapeRegex(functionName)}\\b`))
  } else {
    patterns.push(new RegExp(`\\b${escapeRegex(functionName)}\\s*\\(`))
  }

  for (const pat of patterns) {
    for (let i = 0; i < lines.length; i++) {
      if (pat.test(lines[i])) return i
    }
  }

  return null
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

export function cleanErrorMessage(message: string): string {
  return message.replace(/\s+\(-?\d+\)$/, "")
}

export function getGitHubFileUrl(repoUrl: string, filePath: string, line: number | null): string | null {
  if (!/^https?:\/\/(www\.)?github\.com\//.test(repoUrl)) return null
  return `${repoUrl.replace(/\.git$/, "")}/blob/HEAD/${filePath}${line !== null ? `#L${line + 1}` : ""}`
}

