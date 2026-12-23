"use client"

import { useMemo, useState, type ReactNode } from "react"
import {
  ArrowDownIcon,
  ArrowLeftIcon,
  BoxIcon,
  BracesIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CodeXmlIcon,
  FileTextIcon,
  FolderIcon,
  FolderOpenIcon,
  HubIcon,
  InfoIcon,
  SearchIcon,
  TerminalIcon,
  WaypointsIcon,
  type AppIconType,
} from "@/components/ui/icons"
import { AppIcon } from "@/components/ui/app-icon"
import { cx } from "@/utils/cx"
import { FileIcon } from "./file-icons"
import { MarkdownPreview } from "./markdown-preview"
import { useEditorStore } from "./use-editor-store"

export interface AgentToolStep {
  id: string
  name: string
  args?: string
  output?: string
  status: "running" | "done" | "error"
  startedAt?: number
  durationMs?: number
  outputBytes?: number
}

/** What a tool was given or answered. Checked where it is used: it comes from a model or an older chat. */
type Data = Record<string, unknown>

const text = (value: unknown): string => (typeof value === "string" ? value : "")
const num = (value: unknown): number => (typeof value === "number" ? value : 0)
const list = (value: unknown): Data[] =>
  Array.isArray(value) ? value.filter((item): item is Data => typeof item === "object" && item !== null) : []
const names = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item) => typeof item === "string") : [])
const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1)
const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString()} ${count === 1 ? one : many}`

function parse(raw?: string): Data | null {
  if (!raw) return null
  try {
    const value: unknown = JSON.parse(raw)
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Data) : null
  } catch {
    return null
  }
}

// ── Building blocks ─────────────────────────────────────────────────────────

/** Files of the project; a click opens one, at its line when there is one. */
function Files({ items }: { items: { path: string; line?: number; name?: string; note?: string }[] }) {
  return (
    <ul>
      {items.map(({ path, line, name, note }, i) => (
        <li key={`${path}:${line ?? ""}:${i}`}>
          <button
            type="button"
            title={`Open ${path}`}
            onClick={() => useEditorStore.getState().open(path, line ? `#L${line}` : null)}
            className="flex min-h-7 w-full cursor-pointer items-center gap-2 rounded-lg px-2 text-left hover:bg-(--hover)"
          >
            <FileIcon name={baseName(path)} className="!size-3.5 shrink-0" />
            <span className="shrink-0 truncate text-text-primary">{name ?? baseName(path)}</span>
            <span className="min-w-0 flex-1 truncate text-text-tertiary">{name ? path : path.slice(0, -baseName(path).length - 1)}</span>
            {note && <span className="shrink-0 tabular-nums text-text-tertiary">{note}</span>}
          </button>
        </li>
      ))}
    </ul>
  )
}

function Part({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section>
      {title && <h5 className="px-2 pt-1 pb-0.5 text-[11px] font-normal text-text-tertiary">{title}</h5>}
      {children}
    </section>
  )
}

/** A list with its title, left out when it is empty. */
const FilePart = ({ title, items }: { title: string; items: Parameters<typeof Files>[0]["items"] }) =>
  items.length > 0 && (
    <Part title={title}>
      <Files items={items} />
    </Part>
  )

function Tags({ title, items }: { title: string; items: string[] }) {
  if (items.length === 0) return null
  return (
    <Part title={title}>
      <ul className="flex flex-wrap gap-1 px-2 py-1">
        {items.map((item, i) => (
          <li key={`${item}${i}`} className="max-w-full truncate rounded-md bg-(--hover) px-1.5 py-0.5 text-text-secondary">
            {item}
          </li>
        ))}
      </ul>
    </Part>
  )
}

function Figures({ items }: { items: [label: string, value: unknown][] }) {
  return (
    <dl className="flex flex-wrap gap-x-5 gap-y-1 px-2 py-1">
      {items
        .filter(([, value]) => typeof value === "number" || (typeof value === "string" && value))
        .map(([label, value]) => (
          <div key={label}>
            <dt className="text-[11px] text-text-tertiary">{label}</dt>
            <dd className="text-[13px] tabular-nums text-text-primary">{typeof value === "number" ? value.toLocaleString() : text(value)}</dd>
          </div>
        ))}
    </dl>
  )
}

/** Lines of a file, coloured like the rest of the chat's code. */
function Source({ slice }: { slice: Data }) {
  const path = text(slice.path) || text(slice.requestedPath)
  const failed = slice.error
  if (failed) return <Failure data={typeof failed === "object" ? (failed as Data) : slice} />
  const code = text(slice.content).replace(/^\d+: ?/gm, "")
  const extension = /\.(\w+)$/.exec(path)?.[1] ?? ""
  return (
    <Part>
      <Files items={[{ path, line: num(slice.startLine) || undefined, note: `lines ${num(slice.startLine)} to ${num(slice.endLine)} of ${num(slice.totalLines)}` }]} />
      <div className="max-h-72 overflow-auto scroll-thin">
        <MarkdownPreview source={`~~~~~~${extension}\n${code}\n~~~~~~`} compact />
      </div>
    </Part>
  )
}

function Failure({ data }: { data: Data }) {
  return (
    <>
      <p className="px-2 py-1 text-text-secondary">{text(data.error)}</p>
      <FilePart title="Did it mean" items={names(data.didYouMean).map((path) => ({ path }))} />
      <Tags title="Folders there are" items={names(data.availableDistricts)} />
    </>
  )
}

function Matches({ matches, pattern, ignoreCase }: { matches: Data[]; pattern: string; ignoreCase: boolean }) {
  const byFile = new Map<string, Data[]>()
  for (const match of matches) byFile.set(text(match.path), [...(byFile.get(text(match.path)) ?? []), match])
  let regex: RegExp | null = null
  try {
    regex = new RegExp(pattern, ignoreCase ? "i" : "")
  } catch {
    // Rust understands patterns that JavaScript does not; the line is shown without the highlight
  }
  return [...byFile].map(([path, found]) => (
    <Part key={path}>
      <Files items={[{ path, note: `${found.length}` }]} />
      <ul className="pb-1 font-mono text-[11px]">
        {found.map((match, i) => {
          const line = text(match.text)
          const hit = regex?.exec(line)
          const end = hit ? hit.index + hit[0].length : 0
          return (
            <li key={i}>
              <button
                type="button"
                title={`Open ${path} at line ${num(match.line)}`}
                onClick={() => useEditorStore.getState().open(path, `#L${num(match.line)}`)}
                className="flex min-h-6 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 text-left hover:bg-(--hover)"
              >
                <span className="w-7 shrink-0 text-right tabular-nums text-text-tertiary">{num(match.line)}</span>
                <span className="min-w-0 truncate text-text-secondary">
                  {hit && hit[0] ? (
                    <>
                      {line.slice(0, hit.index)}
                      <mark className="rounded-[3px] bg-(--selected) text-text-primary">{hit[0]}</mark>
                      {line.slice(end)}
                    </>
                  ) : (
                    line
                  )}
                </span>
              </button>
            </li>
          )
        })}
      </ul>
    </Part>
  ))
}

const linked = (file: Data) => ({ path: text(file.path), note: `${num(file.inDegree).toLocaleString()} import it` })

// ── The tools ───────────────────────────────────────────────────────────────

interface Tool {
  icon: AppIconType
  running: string
  done: string
  /** What came out, in a few words. */
  sum?: (out: Data) => string
  show?: (out: Data, args: Data) => ReactNode
}

const HUB_ORDER: Record<string, { key: string; say: (count: string) => string }> = {
  in_degree: { key: "inDegree", say: (n) => `${n} import it` },
  out_degree: { key: "outDegree", say: (n) => `imports ${n}` },
  complexity: { key: "complexity", say: (n) => `complexity ${n}` },
  lines: { key: "lines", say: (n) => `${n} lines` },
}

/** Every tool Cody has (src-tauri/src/openui.rs), and how its answer looks in the chat. */
export const TOOLS: Record<string, Tool> = {
  overview: {
    icon: BoxIcon,
    running: "Reading project overview",
    done: "Read project overview",
    sum: (out) => plural(num(out.totalFiles), "file"),
    show: (out) => (
      <>
        <Figures items={[["Files", out.totalFiles], ["Lines", out.totalLines], ["Functions", out.totalFunctions]]} />
        <Tags title="Districts" items={list(out.districts).map((d) => `${text(d.name)} ${num(d.files)}`)} />
        <FilePart title="Hubs" items={list(out.hubs).map(linked)} />
        <FilePart title="Entry points" items={list(out.entryPoints).map((e) => ({ path: text(e.path), note: `reaches ${num(e.reachable)}` }))} />
      </>
    ),
  },
  hubs: {
    icon: HubIcon,
    running: "Finding hub files",
    done: "Found hub files",
    sum: (out) => plural(list(out.files).length, "file"),
    show: (out) => {
      const { key, say } = HUB_ORDER[text(out.sortBy)] ?? HUB_ORDER.in_degree
      return <Files items={list(out.files).map((f) => ({ path: text(f.path), note: say(num(f[key]).toLocaleString()) }))} />
    },
  },
  get_district: {
    icon: FolderOpenIcon,
    running: "Reading folder",
    done: "Read folder",
    sum: (out) => plural(num(out.totalFiles), "file"),
    show: (out) => (
      <>
        <Figures items={[["Files", out.totalFiles], ["Lines", out.totalLines]]} />
        <Tags title="Folders" items={list(out.subfolders).map((f) => `${text(f.name)} ${num(f.files)}`)} />
        <FilePart title="Hubs" items={list(out.topHubs).map(linked)} />
        <FilePart title="Most complex" items={list(out.topComplexity).map((f) => ({ path: text(f.path), note: `${num(f.complexity)}` }))} />
        <Tags title="Uses" items={list(out.dependsOnDistricts).map((d) => `${text(d.district)} ${num(d.edges)}`)} />
        <Tags title="Used by" items={list(out.usedByDistricts).map((d) => `${text(d.district)} ${num(d.edges)}`)} />
      </>
    ),
  },
  find_symbol: {
    icon: BracesIcon,
    running: "Finding symbol",
    done: "Found symbol",
    sum: (out) => plural(num(out.totalMatches), "match", "matches"),
    show: (out) => (
      <Files items={list(out.matches).map((m) => ({ path: text(m.path), line: num(m.line) || undefined, name: text(m.symbol), note: text(m.kind) }))} />
    ),
  },
  search: {
    icon: SearchIcon,
    running: "Searching codebase",
    done: "Searched codebase",
    sum: (out) => plural(num(out.totalMatches), "file"),
    show: (out) => <Files items={list(out.matches).map((m) => ({ path: text(m.path), note: names(m.symbols).slice(0, 2).join(", ") }))} />,
  },
  grep: {
    icon: SearchIcon,
    running: "Searching file contents",
    done: "Searched file contents",
    sum: (out) => `${plural(list(out.matches).length, "match", "matches")}${out.truncated ? " or more" : ""}`,
    show: (out, args) => <Matches matches={list(out.matches)} pattern={text(out.pattern)} ignoreCase={args.ignore_case !== false} />,
  },
  list_files: {
    icon: FolderIcon,
    running: "Listing files",
    done: "Listed files",
    sum: (out) => plural(list(out.folders).length + list(out.files).length, "item"),
    show: (out) => {
      const dir = text(out.dir)
      return (
        <>
          <Tags title="Folders" items={list(out.folders).map((f) => (num(f.files) > 0 ? `${text(f.name)} ${num(f.files)}` : text(f.name)))} />
          <FilePart
            title="Files"
            items={list(out.files).map((f) => ({
              path: dir ? `${dir}/${text(f.name)}` : text(f.name),
              name: text(f.name),
              note: f.lines === undefined ? undefined : plural(num(f.lines), "line"),
            }))}
          />
        </>
      )
    },
  },
  read_files: {
    icon: FileTextIcon,
    running: "Reading files",
    done: "Read files",
    sum: (out) => plural(list(out.files).length, "file"),
    show: (out) => list(out.files).map((slice, i) => <Source key={i} slice={slice} />),
  },
  get_source: {
    icon: CodeXmlIcon,
    running: "Reading source",
    done: "Read source",
    sum: (out) => plural(num(out.endLine) - num(out.startLine) + 1, "line"),
    show: (out) => <Source slice={out} />,
  },
  explain: {
    icon: InfoIcon,
    running: "Explaining file",
    done: "Explained file",
    sum: (out) => plural(num(out.lines), "line"),
    show: (out) => (
      <>
        <Files items={[{ path: text(out.path) }]} />
        <Figures items={[["Language", out.language], ["Lines", out.lines], ["Complexity", out.complexity], ["Imported by", out.inDegree], ["Imports", out.outDegree]]} />
        <FilePart
          title="Functions"
          items={list(out.functions).map((f) => ({ path: text(out.path), name: text(f.name), line: num(f.startLine) || undefined, note: plural(num(f.lines), "line") }))}
        />
        <Tags title="Classes and types" items={[...names(out.classes), ...names(out.types)]} />
        <FilePart title="Imports" items={names(out.imports).map((path) => ({ path }))} />
        <FilePart title="Imported by" items={names(out.importedBy).map((path) => ({ path }))} />
        <Tags title="Packages" items={names(out.externalImports)} />
      </>
    ),
  },
  find_callers: {
    icon: ArrowLeftIcon,
    running: "Finding callers",
    done: "Found callers",
    sum: (out) => plural(num(out.callerCount), "file"),
    show: (out) => <Files items={names(out.callers).map((path) => ({ path }))} />,
  },
  find_callees: {
    icon: ArrowDownIcon,
    running: "Finding imports",
    done: "Found imports",
    sum: (out) => plural(names(out.internalImports).length, "file"),
    show: (out) => (
      <>
        <Files items={names(out.internalImports).map((path) => ({ path }))} />
        <Tags title="Packages" items={names(out.externalImports)} />
      </>
    ),
  },
  find_path: {
    icon: WaypointsIcon,
    running: "Tracing dependency path",
    done: "Traced dependency path",
    sum: (out) => (out.found ? plural(num(out.hops), "step") : "no path"),
    show: (out) =>
      out.found ? (
        <Files items={names(out.path).map((path, i) => ({ path, note: i === 0 ? "start" : `step ${i}` }))} />
      ) : (
        <p className="px-2 py-1 text-text-secondary">No chain of imports leads from one file to the other.</p>
      ),
  },
}

const describeTool = (name: string): Tool => TOOLS[name] ?? { icon: TerminalIcon, running: `Running ${name}`, done: `Ran ${name}` }

/** The file, folder or words a tool was asked about. */
function subjectOf(raw?: string): string | undefined {
  const args = parse(raw)
  if (!args) return undefined
  const short = (value: string) => (value.length > 48 ? `${value.slice(0, 47)}…` : value)
  if (text(args.from) && text(args.to)) return `${baseName(text(args.from))} to ${baseName(text(args.to))}`
  const paths = Array.isArray(args.paths) ? args.paths.map((item) => text(item) || text((item as Data | null)?.path)).filter(Boolean) : []
  if (paths.length > 0) return paths.length > 1 ? `${baseName(paths[0])} +${paths.length - 1}` : baseName(paths[0])
  if (text(args.path)) return baseName(text(args.path))
  const first = [args.name, args.query, args.pattern, args.dir, ...Object.values(args)].find((value) => typeof value === "string" && value)
  return first ? short(first as string) : undefined
}

/** What a step is doing, for the line above the answer. */
export function runningLabel(step: AgentToolStep): string {
  return [describeTool(step.name).running, subjectOf(step.args)].filter(Boolean).join(" ")
}

function pretty(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2)
  } catch {
    return raw
  }
}

function Raw({ title, value }: { title: string; value: string }) {
  return (
    <Part title={title}>
      <pre className="max-h-48 overflow-auto px-2 pb-1.5 font-mono text-[11px] leading-relaxed text-text-secondary scroll-thin">{pretty(value)}</pre>
    </Part>
  )
}

/** The answer of a tool, drawn for what it is. A tool the chat does not know shows what went in and out. */
export function ToolResult({ step }: { step: AgentToolStep }) {
  const out = useMemo(() => parse(step.output), [step.output])
  const show = TOOLS[step.name]?.show
  if (out && text(out.error)) return <Failure data={out} />
  if (out && show) return show(out, parse(step.args) ?? {})
  return (
    <>
      {step.args && step.args !== "{}" && <Raw title="Asked with" value={step.args} />}
      {step.output && <Raw title="Answer" value={step.output} />}
    </>
  )
}

const formatMs = (ms?: number) => (ms === undefined ? null : ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`)

/** One tool call: what it did and what came out, with the whole answer on demand. */
export function ToolStepRow({ step }: { step: AgentToolStep }) {
  const [open, setOpen] = useState(false)
  const tool = describeTool(step.name)
  const subject = subjectOf(step.args)
  const running = step.status === "running"
  const failed = step.status === "error"
  const sum = useMemo(() => {
    const out = parse(step.output)
    return out && !failed ? tool.sum?.(out) : undefined
  }, [step.output, failed, tool])

  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        disabled={!step.output}
        title={formatMs(step.durationMs) ? `Took ${formatMs(step.durationMs)}` : undefined}
        onClick={() => setOpen((v) => !v)}
        className={cx("cc-step", running && "is-live")}
      >
        <AppIcon icon={tool.icon} />
        <span className="cc-step-verb">{running ? tool.running : tool.done}</span>
        {subject && <span className="cc-step-code">{subject}</span>}
        <span className="ml-auto flex shrink-0 items-center gap-1 text-[11px] tabular-nums text-text-tertiary">
          {failed ? <span className="cc-step-failed">failed</span> : sum}
          {step.output && <AppIcon icon={open ? ChevronDownIcon : ChevronRightIcon} />}
        </span>
      </button>
      {open && (
        <div className="cc-step-result scroll-thin">
          <ToolResult step={step} />
        </div>
      )}
    </li>
  )
}
