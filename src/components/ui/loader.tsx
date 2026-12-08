"use client"

import { useRouter } from "next/navigation"
import { cn } from "@codecity/ui/lib/utils"
import { LogoMark } from "@/components/logo"
import { Spinner } from "@/components/base/spinner/spinner"
import { Button as BuiButton } from "@/components/base/buttons/button"

interface LoaderProps {
  size?: "sm" | "md" | "lg"
  text?: string
  className?: string
}

const sizes = {
  sm: { spinner: "sm" as const, text: "text-[12px]", gap: "gap-2" },
  md: { spinner: "md" as const, text: "text-[13px]", gap: "gap-2.5" },
  lg: { spinner: "lg" as const, text: "text-[13.5px]", gap: "gap-3" },
}

export function Loader({ size = "md", text, className }: LoaderProps) {
  const s = sizes[size]

  return (
    <div className={cn("flex items-center", s.gap, className)}>
      <Spinner size={s.spinner} className="shrink-0 text-primary" />
      {text && (
        <span className={cn("font-medium text-(--cream-dark)", s.text)}>{text}</span>
      )}
    </div>
  )
}

export function PageLoader({
  text = "Loading...",
  fullScreen = true,
  onCancel,
  showCancel = true,
}: {
  text?: string
  fullScreen?: boolean
  onCancel?: () => void
  showCancel?: boolean
}) {
  const router = useRouter()
  const handleCancel = () => {
    if (onCancel) {
      onCancel()
    } else {
      router.replace("/dashboard")
    }
  }

  return (
    <div
      className={cn(
        "flex items-center justify-center bg-(--bg-deep) px-4",
        fullScreen ? "h-screen w-screen" : "h-full w-full"
      )}
    >
      <div className="flex w-full max-w-[300px] flex-col items-center gap-4 rounded-[18px] border border-(--border-pixel) bg-(--bg) px-6 py-7 text-center shadow-(--shadow-lg)">
        <div className="relative flex size-12 items-center justify-center rounded-[14px] border border-(--border-pixel) bg-(--bg-card)">
          <LogoMark className="size-7 rounded-[6px]" />
        </div>
        <div className="flex flex-col items-center gap-2">
          <Spinner size="md" className="text-primary" />
          <p className="text-[13.5px] font-medium text-(--cream)">{text}</p>
        </div>
        {showCancel && fullScreen && (
          <BuiButton
            type="button"
            variant="secondary"
            size="small"
            onClick={handleCancel}
            className="mt-1 px-5"
          >
            Cancel
          </BuiButton>
        )}
      </div>
    </div>
  )
}
