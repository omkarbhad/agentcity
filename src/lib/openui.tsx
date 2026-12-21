"use client"

import { openuiLibrary } from "@openuidev/react-ui"
import { defineAction, defineComponent, useTriggerAction } from "@openuidev/react-lang"
import { z } from "zod"
import { MermaidDiagram } from "@/components/city/mermaid-diagram"
import { JsonViewer } from "@/components/city/json-viewer"
import { FileIcon } from "@/components/city/file-icons"
import { Chip } from "@/components/base/badges/chip"
import { Button as BuiButton } from "@/components/base/buttons/button"

const OpenFileAction = defineAction({
  name: "OpenFile",
  description: "Open a repository file in Agentcity's editor pane at an optional 1-based line number.",
  params: z.object({
    path: z.string(),
    line: z.number().nullish(),
  }),
})

const FocusBuildingAction = defineAction({
  name: "FocusBuilding",
  description: "Fly the 3D Agentcity camera to focus on a file's building in the city view.",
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
    "A clickable BoardUI card referencing a file in the current repository. Shows file icon, path, language/metrics, and buttons to open the file in the editor or focus its 3D building.",
  props: z.object({
    path: z.string(),
    summary: z.string(),
    language: z.string().nullish(),
    lines: z.number().nullish(),
    complexity: z.number().nullish(),
    line: z.number().nullish(),
  }),
  component: ({ props }) => {
    const triggerAction = useTriggerAction()
    const slashIdx = props.path.lastIndexOf("/")
    const fileName = slashIdx >= 0 ? props.path.slice(slashIdx + 1) : props.path
    const dirName = slashIdx >= 0 ? props.path.slice(0, slashIdx) : ""
    return (
      <div className="min-w-0 rounded-xl border border-separator-border bg-background-secondary-default/70 p-3 text-left">
        <div className="flex min-w-0 items-start gap-2.5">
          <FileIcon name={fileName} className="mt-0.5 !size-4 shrink-0" />
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
              <span className="truncate text-[12.5px] font-semibold text-text-primary">{fileName}</span>
              {dirName ? (
                <span className="truncate font-mono text-[11px] text-text-tertiary">{dirName}</span>
              ) : null}
            </div>
            {(props.language || typeof props.lines === "number" || typeof props.complexity === "number") && (
              <div className="mt-1.5 flex flex-wrap items-center gap-1">
                {props.language ? (
                  <Chip variant="caption" color="neutral" className="py-0 text-[10.5px]">
                    {props.language}
                  </Chip>
                ) : null}
                {typeof props.lines === "number" ? (
                  <Chip variant="caption" color="neutral" className="py-0 text-[10.5px] tabular-nums">
                    {props.lines} LOC
                  </Chip>
                ) : null}
                {typeof props.complexity === "number" ? (
                  <Chip
                    variant="caption"
                    color={props.complexity >= 25 ? "rose" : props.complexity >= 10 ? "yellow" : "neutral"}
                    className="py-0 text-[10.5px] tabular-nums"
                  >
                    CC {props.complexity}
                  </Chip>
                ) : null}
              </div>
            )}
          </div>
        </div>
        <p className="mt-2 break-words text-[12.5px] leading-relaxed text-text-secondary">{props.summary}</p>
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          <BuiButton
            type="button"
            variant="secondary"
            size="xs"
            onClick={() =>
              triggerAction(`Open ${props.path}`, undefined, {
                type: "OpenFile",
                params: { path: props.path, line: props.line ?? undefined },
              })
            }
          >
            {props.line ? `Open :${props.line}` : "Open file"}
          </BuiButton>
          <BuiButton
            type="button"
            variant="quiet"
            size="xs"
            onClick={() =>
              triggerAction(`Focus ${props.path} in 3D city`, undefined, {
                type: "FocusBuilding",
                params: { path: props.path },
              })
            }
          >
            Focus in 3D
          </BuiButton>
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
    title: z.string().nullish(),
  }),
  component: ({ props }) => (
    <div className="min-w-0 overflow-hidden rounded-xl border border-separator-border bg-background-secondary-default/70">
      <MermaidDiagram code={props.code} title={props.title ?? undefined} variant="inline" className="mb-0 border-0 bg-transparent" />
    </div>
  ),
})

const CodeCityJsonView = defineComponent({
  name: "CodeCityJsonView",
  description:
    "Render an interactive collapsible JSON tree and property inspector for structured payloads, configs, or dependency manifests. Pass valid JSON text in `json`.",
  props: z.object({
    json: z.string(),
    title: z.string().nullish(),
  }),
  component: ({ props }) => (
    <div className="min-w-0 overflow-hidden rounded-xl border border-separator-border bg-background-secondary-default/70">
      {props.title ? (
        <div className="border-b border-separator-border px-3 py-2 text-[12px] font-semibold text-text-primary">
          {props.title}
        </div>
      ) : null}
      <div className="h-[320px] min-h-[220px] bg-background-primary-default">
        <JsonViewer source={props.json} editable={false} />
      </div>
    </div>
  ),
})

const CodeCitySecurityList = defineComponent({
  name: "CodeCitySecurityList",
  description:
    "Render a compact BoardUI list of security or code-quality findings with severity badges (critical, high, medium, low, info), file path, optional line number, and click-to-open navigation.",
  props: z.object({
    title: z.string().nullish(),
    findings: z.array(
      z.object({
        severity: z.enum(["critical", "high", "medium", "low", "info"]),
        title: z.string(),
        path: z.string(),
        line: z.number().nullish(),
        detail: z.string().nullish(),
      })
    ),
  }),
  component: ({ props }) => {
    const triggerAction = useTriggerAction()
    const chipColor = (sev: string): "rose" | "yellow" | "blue" | "neutral" => {
      switch (sev) {
        case "critical":
        case "high":
          return "rose"
        case "medium":
          return "yellow"
        case "low":
          return "blue"
        default:
          return "neutral"
      }
    }

    return (
      <div className="min-w-0 overflow-hidden rounded-xl border border-separator-border bg-background-secondary-default/70">
        {props.title ? (
          <div className="flex items-center justify-between gap-2 border-b border-separator-border px-3 py-2">
            <span className="truncate text-[12px] font-semibold text-text-primary">{props.title}</span>
            <Chip variant="caption" color="neutral" className="shrink-0 py-0 text-[10.5px] tabular-nums">
              {props.findings.length}
            </Chip>
          </div>
        ) : null}
        <div className="divide-y divide-separator-border bg-background-primary-default/60">
          {props.findings.map((f, idx) => (
            <button
              key={`${f.path}-${f.line ?? 0}-${idx}`}
              type="button"
              onClick={() =>
                triggerAction(`Open ${f.path}`, undefined, {
                  type: "OpenFile",
                  params: { path: f.path, line: f.line ?? undefined },
                })
              }
              className="flex w-full cursor-pointer items-start gap-2.5 px-3 py-2.5 text-left transition-colors hover:bg-background-primary-hover"
            >
              <Chip
                variant="caption"
                color={chipColor(f.severity)}
                className="mt-0.5 shrink-0 py-0 text-[10px] font-medium uppercase"
              >
                {f.severity}
              </Chip>
              <div className="min-w-0 flex-1">
                <div className="break-words text-[12.5px] font-medium text-text-primary">{f.title}</div>
                <div className="mt-0.5 truncate font-mono text-[11px] text-text-tertiary tabular-nums">
                  {f.path}
                  {typeof f.line === "number" ? `:${f.line}` : ""}
                </div>
                {f.detail ? (
                  <p className="mt-1 break-words text-[12px] leading-relaxed text-text-secondary">{f.detail}</p>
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
