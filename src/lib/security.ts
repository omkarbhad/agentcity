/**
 * Security scan polling helper.
 *
 * Calls getSecurityScan every 2 seconds until the scan reaches a terminal
 * status (COMPLETED | FAILED | CANCELLED), then resolves with the result.
 * Each poll is scheduled only after the previous one settles, so requests
 * never overlap, and nothing stays scheduled after completion or error.
 */
import { getSecurityScan, type SecurityScanResult } from "@/lib/tauri"

const POLL_INTERVAL_MS = 2000
const TERMINAL_STATUSES = new Set(["COMPLETED", "FAILED", "CANCELLED"])

export function pollSecurityScan(
  projectId: string,
  onUpdate: (result: SecurityScanResult) => void,
  onDone: (result: SecurityScanResult) => void,
  onError: (error: Error) => void
): () => void {
  let cancelled = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const tick = async () => {
    if (cancelled) return
    try {
      const result = await getSecurityScan(projectId)
      if (cancelled) return
      if (result) {
        onUpdate(result)
        if (TERMINAL_STATUSES.has(result.scan.status)) {
          cancelled = true
          onDone(result)
          return
        }
      }
    } catch (err) {
      if (cancelled) return
      cancelled = true
      onError(err instanceof Error ? err : new Error(String(err)))
      return
    }
    timer = setTimeout(tick, POLL_INTERVAL_MS)
  }

  void tick()

  return () => {
    cancelled = true
    clearTimeout(timer)
  }
}
