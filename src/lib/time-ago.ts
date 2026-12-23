const UNITS = [
  ["y", 365 * 86_400],
  ["mo", 30 * 86_400],
  ["d", 86_400],
  ["h", 3_600],
  ["m", 60],
] as const

/** "now", "5m ago", "3h ago", "2d ago" from a number of seconds. */
export function timeAgo(seconds: number): string {
  const unit = UNITS.find(([, size]) => seconds >= size)
  if (!unit) return "now"
  const [name, size] = unit
  const count = Math.floor(seconds / size)
  // Days 360 to 364 make twelve 30-day months, which is still short of a year.
  return `${name === "mo" ? Math.min(count, 11) : count}${name} ago`
}

/** "8s", "1m 12s", "1h 4m": how long something has been going on. */
export function duration(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds))
  if (whole < 60) return `${whole}s`
  const minutes = Math.floor(whole / 60)
  return minutes < 60 ? `${minutes}m ${whole % 60}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}
