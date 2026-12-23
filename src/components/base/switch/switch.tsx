"use client";

import type { ReactNode, Ref } from "react";
import { Switch as AriaSwitch } from "react-aria-components";
import type { SwitchProps as AriaSwitchProps } from "react-aria-components";
import { cx } from "@/utils/cx";

/**
 * On/off control, 36×20. The off track has its own token, so it keeps an edge on
 * every surface it sits on. With `children` the whole label toggles.
 */
export interface SwitchProps extends Omit<AriaSwitchProps, "children"> {
  children?: ReactNode;
  ref?: Ref<HTMLLabelElement>;
}

export function Switch({ className, children, ref, ...props }: SwitchProps) {
  return (
    <AriaSwitch
      ref={ref}
      {...props}
      className={(state) =>
        cx(
          "group inline-flex items-center gap-2 select-none",
          state.isDisabled ? "cursor-not-allowed opacity-50" : "cursor-pointer",
          typeof className === "function" ? className(state) : className,
        )
      }
    >
      {(state) => (
        <>
          {children}
          <span
            aria-hidden
            className={cx(
              "relative h-5 w-9 shrink-0 rounded-full transition-colors duration-150 ease",
              state.isSelected ? "bg-(--brand)" : "bg-switch-off-track",
              state.isFocusVisible && "focus-fill",
            )}
          >
            <span
              className={cx(
                "absolute start-0.5 top-0.5 size-4 rounded-full bg-white shadow-[0_1px_2px_rgb(0_0_0/0.3)]",
                "transition-transform duration-150 ease",
                state.isSelected && "translate-x-4 rtl:-translate-x-4",
              )}
            />
          </span>
        </>
      )}
    </AriaSwitch>
  );
}
