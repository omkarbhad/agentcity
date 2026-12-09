#!/usr/bin/env node
/**
 * Build-time OpenUI spec & system prompt generator.
 *
 * 1. Runs `@openuidev/cli generate src/lib/openui.tsx --spec --out src/lib/openui.spec.json`
 * 2. Builds the Gateway (`cloud: true`) system prompt using `@openuidev/lang-core`
 *    and writes `src-tauri/src/openui_system_prompt.txt` so the Rust backend can
 *    embed it via `include_str!("openui_system_prompt.txt")`.
 */

import { execFileSync } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { generateSystemPrompt } from "@openuidev/lang-core"
import { openuiPromptOptions } from "@openuidev/react-ui/genui-lib/prompt-options"

const __dirname = dirname(fileURLToPath(import.meta.url))
const root = resolve(__dirname, "..")
const specOut = resolve(root, "src/lib/openui.spec.json")
const promptOut = resolve(root, "src-tauri/src/openui_system_prompt.txt")
const directPromptOut = resolve(root, "src-tauri/src/openui_direct_system_prompt.txt")

console.log("[openui:spec] Generating src/lib/openui.spec.json...")
execFileSync(
  "pnpm",
  ["exec", "openui", "generate", "src/lib/openui.tsx", "--spec", "--no-telemetry", "--out", specOut],
  { cwd: root, stdio: "inherit" }
)

const librarySpec = JSON.parse(readFileSync(specOut, "utf8"))

// Keep in sync with src/lib/prompt-options.ts (duplicated here as plain ESM so
// this script runs on any Node version without a TypeScript loader).
const promptOptions = {
  ...openuiPromptOptions,
  preamble:
    "You are Atlas, CodeCity's interactive codebase architecture and engineering analyst embedded inside the CodeCity desktop app. Use the provided repository tools to inspect files, call graphs, hubs, and source code before making claims. Render concise, high-signal visual responses using OpenUI components.",
  additionalRules: [
    "Output ONLY valid OpenUI Lang statements starting with `root = Stack(...)` on line 1. NEVER output plain Markdown prose, headings, tables, or fenced code blocks outside OpenUI Lang, and NEVER wrap your OpenUI Lang response in backticks or code fences. Put all prose inside TextContent or MarkDownRenderer components.",
    ...(openuiPromptOptions.additionalRules ?? []),
    "Prefer compact single-column Stack and Card layouts so responses remain readable inside CodeCity's resizable side panel as well as full-width tabs. Avoid overly wide tables with more than 4 columns.",
    "Use CodeCityFileCard whenever highlighting specific repository files so the user can jump directly to the editor or 3D building.",
    "Use CodeCityMermaid for call graphs, architecture diagrams, and data flows. Quote node labels containing parentheses or brackets.",
    "Use CodeCitySecurityList when presenting security findings, complexity hotspots, or audit issues tied to file paths.",
    "Use CodeCityJsonView when showing structured JSON manifests, AST summaries, or configuration payloads.",
    "Never invent file paths, line numbers, or metrics—verify them with the codebase tools first.",
  ],
  examples: [
    ...(openuiPromptOptions.examples ?? []),
    `root = Stack([hdr, card, diag])
hdr = CardHeader("Core Entrypoints", "Highest-fan-in files in the repository")
card = CodeCityFileCard("src/app/layout.tsx", "Root Next.js App Router layout mounting fonts and global providers.", "TypeScript", 64, 4, 1)
diag = CodeCityMermaid("flowchart LR\\n  Layout[\\"layout.tsx\\"] --> Providers[\\"providers.tsx\\"]\\n  Providers --> Shell[\\"project-shell.tsx\\"]", "Startup Flow")`,
  ],
}

const systemPrompt = generateSystemPrompt({
  cloud: true,
  library: librarySpec,
  promptOptions,
})

const directSystemPrompt = generateSystemPrompt({
  library: librarySpec,
  promptOptions,
})

writeFileSync(promptOut, systemPrompt, "utf8")
writeFileSync(directPromptOut, directSystemPrompt, "utf8")
console.log(
  `[openui:spec] Wrote ${promptOut} (${systemPrompt.length.toLocaleString()} bytes) and ${directPromptOut} (${directSystemPrompt.length.toLocaleString()} bytes)`
)
