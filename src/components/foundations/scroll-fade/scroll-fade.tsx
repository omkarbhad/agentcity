"use client";

import { useCallback, useState } from "react";
import type { UIEvent } from "react";
import { cx } from "@/utils/cx";

/**
 * The soft top edge of a scroll region: the surface's own colour fades in over the first 24px
 * scrolled, so at rest the edge is plain.
 *
 *   const fade = useScrollFade();
 *   <div className="relative min-h-0 flex-1">
 *     <div onScroll={fade.onScroll} className="h-full overflow-y-auto">…</div>
 *     <ScrollFade progress={fade.progress} surfaceClassName="from-background-primary-default" />
 *   </div>
 */

/** Scroll distance, in px, over which the fade ramps from 0 to 1. */
export const SCROLL_FADE_DISTANCE = 24;

export function useScrollFade(distance = SCROLL_FADE_DISTANCE) {
  const [progress, setProgress] = useState(0);
  const onScroll = useCallback(
    (event: UIEvent<HTMLElement>) => setProgress(Math.min(1, Math.max(0, event.currentTarget.scrollTop) / distance)),
    [distance],
  );
  const reset = useCallback(() => setProgress(0), []);
  return { progress, onScroll, reset };
}

export interface ScrollFadeProps {
  /** 0 at rest, 1 once the region has scrolled `SCROLL_FADE_DISTANCE`. */
  progress: number;
  /**
   * The `from-*` class of the surface the region sits on, written out in
   * full so Tailwind can see it. Defaults to the primary surface.
   */
  surfaceClassName?: string;
  className?: string;
}

export function ScrollFade({ progress, surfaceClassName = "from-background-primary-default", className }: ScrollFadeProps) {
  return (
    <div
      aria-hidden
      className={cx("pointer-events-none absolute inset-x-0 top-0 z-10 h-6 bg-linear-to-b to-transparent", surfaceClassName, className)}
      style={{ opacity: progress }}
    />
  );
}
