"use client"

import { useMemo } from "react"
import { openuiLibrary } from "@openuidev/react-ui"
import { defineAction, defineComponent, useTriggerAction, type ComponentRenderer } from "@openuidev/react-lang"
import { z } from "zod"
import { MermaidDiagram } from "@/components/city/mermaid-diagram"
import { JsonViewer } from "@/components/city/json-viewer"
import { FileIcon } from "@/components/city/file-icons"
import { Button as BuiButton } from "@/components/base/buttons/button"
import { SHOWS_SOURCE, safeProps } from "@/lib/answer-safety"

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

/** A part of an answer: one pane, no panes inside it. */
const PANE = "glass-pane min-w-0 overflow-hidden rounded-[18px]"

const CodeCityFileCard = defineComponent({
  name: "CodeCityFileCard",
  description:
    "A clickable card referencing a file in the current repository. Shows file icon, path, language/metrics, and buttons to open the file in the editor or focus its 3D building.",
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
    const facts = [
      props.language,
      typeof props.lines === "number" && `${props.lines.toLocaleString()} lines`,
      typeof props.complexity === "number" && `complexity ${props.complexity}`,
    ].filter(Boolean)
    return (
      <div className={`${PANE} px-3.5 py-3 text-left`}>
        <div className="flex min-w-0 items-center gap-2">
          <FileIcon name={fileName} className="!size-4 shrink-0" />
          <span className="shrink-0 text-[13px] font-medium text-text-primary">{fileName}</span>
          <span title={props.path} className="min-w-0 truncate text-[12px] text-text-tertiary">
            {dirName}
          </span>
        </div>
        <p className="mt-1.5 text-[13px] leading-normal break-words text-text-secondary">{props.summary}</p>
        {facts.length > 0 && <p className="mt-1 text-[12px] tabular-nums text-text-tertiary">{facts.join(", ")}</p>}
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
            {props.line ? `Open at line ${props.line}` : "Open file"}
          </BuiButton>
          <BuiButton
            type="button"
            variant="quiet"
            size="xs"
            onClick={() =>
              triggerAction(`Show ${props.path} in the city`, undefined, {
                type: "FocusBuilding",
                params: { path: props.path },
              })
            }
          >
            Show in the city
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
    <MermaidDiagram code={props.code} title={props.title ?? undefined} variant="inline" className="mb-0" />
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
    <div className={PANE}>
      {props.title && <h3 className="px-3.5 pt-3 pb-1 text-[13px] font-medium text-text-primary">{props.title}</h3>}
      <div className="h-[320px]">
        <JsonViewer source={props.json} />
      </div>
    </div>
  ),
})

const SEVERITY = {
  critical: { label: "Critical", color: "text-(--sev-high)" },
  high: { label: "High", color: "text-(--sev-high)" },
  medium: { label: "Medium", color: "text-(--sev-med)" },
  low: { label: "Low", color: "text-(--sev-low)" },
  info: { label: "Info", color: "text-text-tertiary" },
}

const CodeCitySecurityList = defineComponent({
  name: "CodeCitySecurityList",
  description:
    "Render a compact list of security or code-quality findings with their severity (critical, high, medium, low, info), file path, optional line number, and click-to-open navigation.",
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
    return (
      <div className={PANE}>
        {props.title && <h3 className="px-3.5 pt-3 pb-1 text-[13px] font-medium text-text-primary">{props.title}</h3>}
        <ul className="p-1.5">
          {props.findings.map((f, idx) => (
            <li key={`${f.path}-${f.line ?? 0}-${idx}`}>
              <button
                type="button"
                onClick={() =>
                  triggerAction(`Open ${f.path}`, undefined, {
                    type: "OpenFile",
                    params: { path: f.path, line: f.line ?? undefined },
                  })
                }
                className="w-full cursor-pointer rounded-xl px-2 py-1.5 text-left hover:bg-(--hover)"
              >
                <span className="flex items-baseline gap-3 text-[13px]">
                  <span className="min-w-0 flex-1 break-words text-text-primary">{f.title}</span>
                  <span className={`shrink-0 text-[12px] ${SEVERITY[f.severity].color}`}>{SEVERITY[f.severity].label}</span>
                </span>
                <span title={f.path} className="block truncate text-[12px] tabular-nums text-text-tertiary">
                  {f.path}
                  {typeof f.line === "number" ? `:${f.line}` : ""}
                </span>
                {f.detail && <span className="mt-0.5 block text-[12px] leading-normal break-words text-text-secondary">{f.detail}</span>}
              </button>
            </li>
          ))}
        </ul>
      </div>
    )
  },
})

const components = openuiLibrary.extend({
  components: {
    add: [
      CodeCityFileCard,
      CodeCityMermaid,
      CodeCityJsonView,
      CodeCitySecurityList,
    ],
  },
  actions: {
    add: [OpenFileAction, FocusBuildingAction],
  },
})

/** A component that never gets the address of a picture from an answer. */
function withSafeProps(Component: ComponentRenderer): ComponentRenderer {
  return function SafeComponent({ props, ...rest }) {
    const safe = useMemo(() => safeProps(props), [props])
    return <Component {...rest} props={safe} />
  }
}

export const library = {
  ...components,
  components: Object.fromEntries(
    Object.entries(components.components).map(([name, defined]) => [
      name,
      SHOWS_SOURCE.has(name) ? defined : { ...defined, component: withSafeProps(defined.component) },
    ]),
  ),
}
