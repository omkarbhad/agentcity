import type { HTMLAttributes, Ref } from "react";
import { cx } from "@/utils/cx";

/** A count beside a label. Plain tabular figures: a count is not a call to action. */
export interface CounterProps extends HTMLAttributes<HTMLSpanElement> {
  ref?: Ref<HTMLSpanElement>;
}

export function Counter({ className, ref, ...props }: CounterProps) {
  return (
    <span
      ref={ref}
      className={cx("text-[12px] font-medium whitespace-nowrap tabular-nums text-text-tertiary", className)}
      {...props}
    />
  );
}
