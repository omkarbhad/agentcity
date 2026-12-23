/** Lines added and removed, such as +12 -3. */
export function LineCounts({ additions, deletions }: { additions: number; deletions: number }) {
  return (
    <span className="flex shrink-0 gap-1.5 text-[11.5px] font-normal tabular-nums">
      <span className="text-status-lime-text">+{additions.toLocaleString()}</span>
      <span className="text-status-rose-text">-{deletions.toLocaleString()}</span>
    </span>
  )
}
