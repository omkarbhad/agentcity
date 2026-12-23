import { useEffect, useState } from "react"
import type { AgentProfile, AgentSession } from "@/lib/tauri"
import { Button } from "@/components/base/buttons/button"
import { PinIcon } from "@/components/ui/icons"
import { duration, timeAgo } from "@/lib/time-ago"
import { agentStatus } from "@/lib/visualization/agent-status"
import { cx } from "@/utils/cx"
import { LiveMascot, MascotSprite } from "./mascot-sprite"
import { resolveAgentMeta } from "./use-agent-activity"

/** How long something has been going on, counting along. */
function Elapsed({ sinceMs }: { sinceMs: number }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  return <>{duration((now - sinceMs) / 1000)}</>
}

const TONE: Partial<Record<ReturnType<typeof agentStatus>["action"], string>> = {
  ask: "text-(--sev-med)",
  error: "text-(--sev-high)",
}

/** An agent and what it is doing right now. The pin shows on hover. */
export function AgentSessionHead({
  session,
  profiles,
  isChild,
  isPinned,
  onPin,
}: {
  session: AgentSession
  profiles: AgentProfile[]
  isChild?: boolean
  isPinned: boolean
  onPin: () => void
}) {
  const { active, agent, idleSeconds } = session
  const { name, color, icon } = resolveAgentMeta(agent, profiles)
  const { action, text, sinceMs } = agentStatus(session)
  const label = isPinned ? "Show all sessions" : "Show only this session"
  return (
    <div className="group/session flex items-center gap-2.5 px-2.5 py-1.5">
      {active ? (
        <LiveMascot agentId={agent} color={color} icon={icon} size={26} action={action} />
      ) : (
        <MascotSprite agentId={agent} color={color} icon={icon} size={26} className="opacity-60" />
      )}
      <div className="min-w-0 flex-1">
        <div className="flex h-5 items-center gap-2">
          <span className="min-w-0 truncate text-[13px] font-medium text-text-primary">{isChild ? `${name} sub-agent` : name}</span>
          <span className="shrink-0 text-[12px] tabular-nums text-text-tertiary">
            {active && sinceMs !== null ? <Elapsed sinceMs={sinceMs} /> : timeAgo(idleSeconds)}
          </span>
          <Button
            variant="quiet"
            size="xs"
            iconOnly
            leadingIcon={PinIcon}
            aria-label={label}
            aria-pressed={isPinned}
            title={label}
            onClick={onPin}
            className={cx("ml-auto", !isPinned && "opacity-0 group-hover/session:opacity-100 focus-visible:opacity-100")}
          />
        </div>
        {text && (
          <p title={text} className={cx("truncate text-[12px]", active ? (TONE[action] ?? "text-text-secondary") : "text-text-tertiary")}>
            {text}
          </p>
        )}
      </div>
    </div>
  )
}
