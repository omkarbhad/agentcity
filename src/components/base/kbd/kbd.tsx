import type { HTMLAttributes, Ref } from "react";
import { cx } from "@/utils/cx";

/** Keyboard shortcut hint: a small outlined key cap. */

export interface KbdProps extends HTMLAttributes<HTMLElement> {
  ref?: Ref<HTMLElement>;
}

export function Kbd({ className, ref, ...props }: KbdProps) {
  return (
    <kbd
      ref={ref}
      className={cx(
        "inline-flex h-5 min-w-5 items-center justify-center rounded-[5px] border border-border-button-default px-1 font-sans text-[11px] font-medium whitespace-nowrap text-text-secondary",
        className,
      )}
      {...props}
    />
  );
}
