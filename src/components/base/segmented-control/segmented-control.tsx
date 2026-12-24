"use client";

import { useDirection } from "@/components/foundations/direction/direction";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode, Ref } from "react";
import {
  ToggleButton as AriaToggleButton,
  ToggleButtonGroup as AriaToggleButtonGroup,
} from "react-aria-components";
import type {
  ToggleButtonGroupProps as AriaToggleButtonGroupProps,
  ToggleButtonProps as AriaToggleButtonProps,
} from "react-aria-components";
import { cx } from "@/utils/cx";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

/**
 * One choice out of a few, always one selected: a well with a lighter pane behind the chosen
 * segment. Arrow keys move the focus, Space and Enter select.
 */
export interface SegmentedControlProps
  extends Omit<AriaToggleButtonGroupProps, "selectionMode" | "disallowEmptySelection"> {
  children?: ReactNode;
  ref?: Ref<HTMLDivElement>;
}

type Thumb = { left: number; top: number; width: number; height: number; glide: boolean };

export function SegmentedControl({ className, children, ref, ...props }: SegmentedControlProps) {
  const direction = useDirection();
  const innerRef = useRef<HTMLDivElement>(null);
  const [thumb, setThumb] = useState<Thumb | null>(null);

  useIsomorphicLayoutEffect(() => {
    const el = innerRef.current;
    if (!el) return;
    // The thumb glides to a newly chosen segment, but sticks to its segment while the control is resized.
    const measure = (glide: boolean) => {
      const selected = el.querySelector<HTMLElement>("[data-selected]");
      if (!selected) return;
      const { offsetLeft: left, offsetTop: top, offsetWidth: width, offsetHeight: height } = selected;
      setThumb((prev) =>
        prev?.left === left && prev.top === top && prev.width === width && prev.height === height
          ? prev
          : { left, top, width, height, glide },
      );
    };
    measure(false);
    const ro = new ResizeObserver(() => measure(false));
    ro.observe(el);
    const observeItems = () => el.querySelectorAll("button").forEach(item => ro.observe(item));
    observeItems();
    const mo = new MutationObserver(() => { observeItems(); measure(true); });
    mo.observe(el, { attributes: true, childList: true, characterData: true, subtree: true, attributeFilter: ["data-selected"] });
    return () => {
      mo.disconnect();
      ro.disconnect();
    };
  }, [direction]);

  const setRefs = (node: HTMLDivElement | null) => {
    innerRef.current = node;
    if (typeof ref === "function") ref(node);
    else if (ref) (ref as { current: HTMLDivElement | null }).current = node;
  };

  return (
    <AriaToggleButtonGroup
      ref={setRefs}
      selectionMode="single"
      disallowEmptySelection
      {...props}
      className={(state) =>
        cx(
          "glass-well relative inline-flex items-center gap-0.5 rounded-full p-0.5",
          typeof className === "function" ? className(state) : className,
        )
      }
    >
      {thumb && (
        <span
          aria-hidden
          className={cx(
            "pointer-events-none absolute left-0 top-0 rounded-full glass",
            thumb.glide && "transition-[transform,width,height] duration-200 ease",
          )}
          style={{
            transform: `translate(${thumb.left}px, ${thumb.top}px)`,
            width: thumb.width,
            height: thumb.height,
          }}
        />
      )}
      {children}
    </AriaToggleButtonGroup>
  );
}

export interface SegmentedControlItemProps extends Omit<AriaToggleButtonProps, "children"> {
  children?: ReactNode;
  ref?: Ref<HTMLButtonElement>;
}

export function SegmentedControlItem({
  className,
  children,
  ref,
  ...props
}: SegmentedControlItemProps) {
  return (
    <AriaToggleButton
      ref={ref}
      {...props}
      className={(state) =>
        cx(
          "relative z-10 inline-flex cursor-pointer items-center justify-center gap-1 rounded-full px-3 py-1 text-center whitespace-nowrap",
          "text-body-medium transition-colors duration-200 ease",
          state.isSelected
            ? "text-text-primary"
            : "text-text-secondary hover:text-text-primary",
          state.isDisabled && "cursor-not-allowed opacity-50",
          typeof className === "function" ? className(state) : className,
        )
      }
    >
      {children}
    </AriaToggleButton>
  );
}
