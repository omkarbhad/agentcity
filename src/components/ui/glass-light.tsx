/**
 * The light inside Cody's message box while it works, the one bright thing on a screen. Place it
 * first inside a `glass-light-host`, or a positioned, isolated bar whose light is `off` for now.
 */
export function GlassLight({ off }: { off: boolean }) {
  return (
    <span className="glass-light" data-off={off ? "" : undefined} aria-hidden="true">
      <span className="glass-swell" />
    </span>
  )
}
