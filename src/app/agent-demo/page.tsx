"use client"

import { useState } from "react"
import { AssistantPanel } from "@/components/city/assistant-panel"
import { LogoMark } from "@/components/logo"
import { ThemeToggle } from "@/components/window-frame"
import { Button as BuiButton } from "@/components/base/buttons/button"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/base/segmented-control/segmented-control"

export default function AgentDemoPage() {
  const [expanded, setExpanded] = useState(false)
  const [unconfigured, setUnconfigured] = useState(false)
  const [closed, setClosed] = useState(false)

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-background-secondary-default text-text-primary">
      {/* Demo harness top bar */}
      <header className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-separator-border bg-background-secondary-default px-3">
        <div className="flex items-center gap-2">
          <LogoMark className="size-5 rounded-[5px]" />
          <span className="text-[13px] font-semibold text-text-primary">Agentcity UI Demo</span>
        </div>

        <div className="flex items-center gap-2">
          <SegmentedControl
            aria-label="Layout mode"
            variant="solid"
            selectedKeys={new Set([expanded ? "expanded" : "docked"])}
            onSelectionChange={(keys) => {
              const v = [...keys][0]
              if (v === "expanded" || v === "docked") setExpanded(v === "expanded")
            }}
          >
            <SegmentedControlItem id="docked" className="h-6 px-2.5 text-[11.5px]">
              Docked (420px)
            </SegmentedControlItem>
            <SegmentedControlItem id="expanded" className="h-6 px-2.5 text-[11.5px]">
              Expanded (Full)
            </SegmentedControlItem>
          </SegmentedControl>

          <SegmentedControl
            aria-label="Config state"
            variant="solid"
            selectedKeys={new Set([unconfigured ? "setup" : "ready"])}
            onSelectionChange={(keys) => {
              const v = [...keys][0]
              if (v === "setup" || v === "ready") setUnconfigured(v === "setup")
            }}
          >
            <SegmentedControlItem id="ready" className="h-6 px-2.5 text-[11.5px]">
              Configured
            </SegmentedControlItem>
            <SegmentedControlItem id="setup" className="h-6 px-2.5 text-[11.5px]">
              Setup Flow
            </SegmentedControlItem>
          </SegmentedControl>

          {closed && (
            <BuiButton variant="primary" size="xs" onClick={() => setClosed(false)}>
              Reopen Assistant
            </BuiButton>
          )}
          <ThemeToggle />
        </div>
      </header>

      {/* Bento workspace stage */}
      <div className="flex min-h-0 flex-1 gap-2 p-2">
        {!expanded && (
          <main className="flex min-w-0 flex-1 flex-col items-center justify-center rounded-[18px] border border-separator-border bg-background-primary-default p-8 text-center">
            <LogoMark className="size-10 rounded-[10px]" />
            <h1 className="mt-3 text-[16px] font-semibold text-text-primary">3D City Stage (Demo Backdrop)</h1>
            <p className="mt-1 max-w-[340px] text-[12.5px] text-text-secondary">
              Test the docked Assistant on the right, or toggle Expanded / Setup Flow / Dark mode above.
            </p>
          </main>
        )}

        {!closed && (
          <aside
            style={expanded ? undefined : { width: 420 }}
            className={`flex min-h-0 flex-col overflow-hidden rounded-[18px] border border-separator-border bg-background-primary-default ${
              expanded ? "min-w-0 flex-1" : "shrink-0"
            }`}
          >
            <AssistantPanel
              key={`${unconfigured ? "setup" : "ready"}`}
              projectId="demo-project"
              projectName="omkarbhad/agentcity"
              expanded={expanded}
              onToggleExpand={() => setExpanded((v) => !v)}
              onClose={() => setClosed(true)}
              demoMode
              demoUnconfigured={unconfigured}
            />
          </aside>
        )}
      </div>
    </div>
  )
}
