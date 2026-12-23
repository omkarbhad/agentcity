import type { ReactNode } from "react"

/** Nothing to show here, or something in the way: a title, one line of help and at most one action. */
export function EmptyState({
  title,
  description,
  action,
  tone = "default",
}: {
  title: string
  description?: ReactNode
  action?: ReactNode
  tone?: "default" | "danger"
}) {
  return (
    <div className="flex min-h-64 flex-col items-center justify-center px-6 text-center">
      <p className={`text-[15px] font-medium ${tone === "danger" ? "text-(--sev-high)" : "text-(--cream)"}`}>{title}</p>
      {description && <p className="mt-1.5 max-w-sm text-[13px] leading-normal break-words text-(--muted)">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  )
}
