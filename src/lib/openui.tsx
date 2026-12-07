"use client"

import { openuiLibrary } from "@openuidev/react-ui"
import { defineAction, defineComponent, useTriggerAction } from "@openuidev/react-lang"
import { z } from "zod"
import { MermaidDiagram } from "@/components/city/mermaid-diagram"
import { JsonViewer } from "@/components/city/json-viewer"
import { FileIcon } from "@/components/city/file-icons"

const OpenFileAction = defineAction({
  name: "OpenFile",
  description: "Open a repository file in CodeCity's editor pane at an optional 1-based line number.",
  params: z.object({
    path: z.string(),
    line: z.number().optional(),
  }),
})

const FocusBuildingAction = defineAction({
  name: "FocusBuilding",
  description: "Fly the 3D CodeCity camera to focus on a file's building in the city view.",
  params: z.object({
    path: z.string(),
  }),
})

const RunSecurityScanAction = defineAction({
  name: "RunSecurityScan",
  description: "Trigger or open the security scan panel for the active project.",
  params: z.object({}),
})

const CodeCityFileCard = defineComponent({
  name: "CodeCityFileCard",
  description:
    "A clickable card referencing a file in the current repository. Shows file icon, path, language/metrics, and buttons to open the file in the editor or focus its 3D building.",
  props: z.object({
    path: z.string(),
    summary: z.string(),
    language: z.string().optional(),
    lines: z.number().optional(),
    complexity: z.number().optional(),
    line: z.number().optional(),
  }),
  component: ({ props }) => {
    const triggerAction = useTriggerAction()
    const fileName = props.path.split("/").pop() ?? props.path
    return (
      <div className="rounded-lg border border-(--border-pixel) bg-(--bg-card) p-3 text-left">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <FileIcon name={fileName} className="size-4 shrink-0" />
            <div className="min-w-0">
              <div className="truncate font-mono text-[12px] font-medium text-(--fg-1)">
                {props.path}
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-(--fg-4)">
                {props.language ? <span>{props.language}</span> : null}
                {typeof props.lines === "number" ? <span>{props.lines} LOC</span> : null}
                {typeof props.complexity === "number" ? (
                  <span>CC {props.complexity}</span>
                ) : null}
              </div>
            </div>
          </div>
        </div>
        <p className="mt-2 text-[12.5px] leading-relaxed text-(--fg-2)">{props.summary}</p>
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() =>
              triggerAction(`Open ${props.path}`, undefined, {
                type: "OpenFile",
                params: { path: props.path, line: props.line },
              })
            }
            className="rounded-md border border-(--border-light) bg-(--bg-raised) px-2.5 py-1 text-[11px] font-medium text-(--fg-1) transition-colors hover:bg-(--bg-on)"
          >
            {props.line ? `Open :${props.line}` : "Open file"}
          </button>
          <button
            type="button"
            onClick={() =>
              triggerAction(`Focus ${props.path} in 3D city`, undefined, {
                type: "FocusBuilding",
                params: { path: props.path },
              })
            }
            className="rounded-md border border-(--border-pixel) bg-transparent px-2.5 py-1 text-[11px] font-medium text-(--fg-3) transition-colors hover:border-(--border-light) hover:text-(--fg-1)"
          >
            Focus in 3D
          </button>
        </div>
      </div>
    )
  },
})

const CodeCityMermaid = defineComponent({
  name: "CodeCityMermaid",
  description:
    "Render an interactive pan-and-zoom Mermaid diagram (flowchart, sequenceDiagram, classDiagram, stateDiagram-v2, erDiagram) for architecture, call graphs, or data flows.",
  props: z.object({
    code: z.string(),
    title: z.string().optional(),
  }),
  component: ({ props }) => (
    <div className="overflow-hidden rounded-lg border border-(--border-pixel) bg-(--bg-card)">
      {props.title ? (
        <div className="border-b border-(--border-pixel) px-3 py-1.5 text-[11.5px] font-medium text-(--fg-2)">
          {props.title}
        </div>
      ) : null}
      <div className="p-2">
        <MermaidDiagram code={props.code} variant="inline" />
      </div>
    </div>
  ),
})

const CodeCityJsonView = defineComponent({
  name: "CodeCityJsonView",
  description:
    "Render an interactive collapsible JSON tree and property inspector for structured payloads, configs, or dependency manifests. Pass valid JSON text in `json`.",
  props: z.object({
    json: z.string(),
    title: z.string().optional(),
  }),
  component: ({ props }) => (
    <div className="overflow-hidden rounded-lg border border-(--border-pixel) bg-(--bg-card)">
      {props.title ? (
        <div className="border-b border-(--border-pixel) px-3 py-1.5 text-[11.5px] font-medium text-(--fg-2)">
          {props.title}
        </div>
      ) : null}
      <div className="h-[320px] min-h-[240px]">
        <JsonViewer source={props.json} editable={false} />
      </div>
    </div>
  ),
})

const CodeCitySecurityList = defineComponent({
  name: "CodeCitySecurityList",
  description:
    "Render a compact list of security or code-quality findings with severity badges (critical, high, medium, low, info), file path, optional line number, and click-to-open navigation.",
  props: z.object({
    title: z.string().optional(),
    findings: z.array(
      z.object({
        severity: z.enum(["critical", "high", "medium", "low", "info"]),
        title: z.string(),
        path: z.string(),
        line: z.number().optional(),
        detail: z.string().optional(),
      })
    ),
  }),
  component: ({ props }) => {
    const triggerAction = useTriggerAction()
    const badgeClass = (sev: string) => {
      switch (sev) {
        case "critical":
        case "high":
          return "bg-(--sev-high)/15 text-(--sev-high) border-(--sev-high)/30"
        case "medium":
          return "bg-(--sev-med)/15 text-(--sev-med) border-(--sev-med)/30"
        case "low":
          return "bg-(--sev-low)/15 text-(--sev-low) border-(--sev-low)/30"
        default:
          return "bg-(--bg-raised) text-(--fg-3) border-(--border-light)"
      }
    }

    return (
      <div className="overflow-hidden rounded-lg border border-(--border-pixel) bg-(--bg-card)">
        {props.title ? (
          <div className="border-b border-(--border-pixel) px-3 py-2 text-[12px] font-medium text-(--fg-1)">
            {props.title}
          </div>
        ) : null}
        <div className="divide-y divide-(--border-pixel)">
          {props.findings.map((f, idx) => (
            <button
              key={`${f.path}-${f.line ?? 0}-${idx}`}
              type="button"
              onClick={() =>
                triggerAction(`Open ${f.path}`, undefined, {
                  type: "OpenFile",
                  params: { path: f.path, line: f.line },
                })
              }
              className="flex w-full items-start gap-2.5 px-3 py-2.5 text-left transition-colors hover:bg-(--bg-raised)/60"
            >
              <span
                className={`mt-0.5 shrink-0 rounded border px-1.5 py-0.5 font-mono text-[10px] uppercase ${badgeClass(f.severity)}`}
              >
                {f.severity}
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-[12.5px] font-medium text-(--fg-1)">{f.title}</div>
                <div className="mt-0.5 truncate font-mono text-[11px] text-(--fg-4)">
                  {f.path}
                  {typeof f.line === "number" ? `:${f.line}` : ""}
                </div>
                {f.detail ? (
                  <p className="mt-1 text-[12px] leading-relaxed text-(--fg-3)">{f.detail}</p>
                ) : null}
              </div>
            </button>
          ))}
        </div>
      </div>
    )
  },
})

export const library = openuiLibrary.extend({
  components: {
    add: [
      CodeCityFileCard,
      CodeCityMermaid,
      CodeCityJsonView,
      CodeCitySecurityList,
    ],
  },
  actions: {
    add: [OpenFileAction, FocusBuildingAction, RunSecurityScanAction],
  },
})
