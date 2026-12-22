"use client"

import { useState } from "react"
import { ArrowDownIcon } from "@/components/ui/icons"
import { ViewerSearch } from "./viewer-bar"

/** Jumps to a row by number: in a long list the scrollbar alone is too coarse. */
export function GoToRow({
  count,
  onGo,
  name = "row",
  from = 1,
}: {
  count: number
  onGo: (row: number) => void
  name?: string
  /** Number of the first row, as the reader counts them. */
  from?: number
}) {
  const [value, setValue] = useState("")
  const go = (text: string) => {
    const number = text.trim() === "" ? Number.NaN : Number(text.replace(/[,\s]/g, ""))
    if (count > 0 && number >= from) onGo(Math.min(count - 1, Math.floor(number) - from))
  }
  return (
    <ViewerSearch
      aria-label={`Go to ${name}`}
      placeholder={`Go to ${name}`}
      icon={ArrowDownIcon}
      value={value}
      onChange={setValue}
      onSubmit={go}
      className="w-[148px]"
    />
  )
}
