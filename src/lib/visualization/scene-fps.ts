/** How often the 3D city should redraw by itself. Moving the camera always draws at full speed. */
export function sceneFps({
  liveAgents,
  ambient,
  focused,
  idle,
}: {
  /** At least one coding agent is moving through the city. */
  liveAgents: boolean
  /** Water, the selection ring or finished trails are on screen. */
  ambient: boolean
  /** The window has focus. */
  focused: boolean
  /** No pointer or key input for a while. */
  idle: boolean
}): number {
  if (liveAgents) return focused && !idle ? 30 : 12
  return ambient && focused && !idle ? 20 : 0
}

/**
 * The rate below which drawing counts as slow, for a city that redraws `fps` times a second by
 * itself. A city at rest is slow on purpose, so it is measured against its own rate.
 */
export function slowBelow(fps: number): number {
  return fps > 0 ? fps * 0.7 : 0
}
