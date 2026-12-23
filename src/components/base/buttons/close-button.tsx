import type { ButtonHTMLAttributes, Ref } from "react";
import { cx, sortCx } from "@/utils/cx";

/**
 * The "X" of tabs, panels and dialogs. Each size draws its own X, so the line is as thin at every size.
 * No fill until hover, like every other icon button in a header or a row.
 */

type CloseButtonSize = "2xs" | "xs" | "sm" | "md";

export interface CloseButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  size?: CloseButtonSize;
  /** Accessible name: required since there is no visible label. */
  "aria-label": string;
  ref?: Ref<HTMLButtonElement>;
}

const GLYPH_SIZE: Record<CloseButtonSize, number> = { "2xs": 8, xs: 10, sm: 12, md: 13 };

const STROKE_WIDTH = 1.5;
const GLYPH_INSET = 1;

const styles = sortCx({
  base: [
    "inline-flex shrink-0 items-center justify-center rounded-full",
    "bg-transparent text-text-tertiary",
    "select-none cursor-pointer",
    "transition-colors duration-150 ease",
    "hover:bg-(--hover) hover:text-text-primary",
  ].join(" "),
  container: {
    "2xs": "size-4",
    xs: "size-5",
    sm: "size-6",
    md: "size-7",
  },
});

export function CloseButton({
  size = "xs",
  className,
  type = "button",
  ref,
  ...props
}: CloseButtonProps) {
  const glyph = GLYPH_SIZE[size];

  return (
    <button
      ref={ref}
      type={type}
      className={cx(styles.base, styles.container[size], className)}
      {...props}
    >
      <svg width={glyph} height={glyph} viewBox={`0 0 ${glyph} ${glyph}`} fill="none" aria-hidden>
        <path
          d={`M${GLYPH_INSET} ${GLYPH_INSET}L${glyph - GLYPH_INSET} ${glyph - GLYPH_INSET}`}
          stroke="currentColor"
          strokeWidth={STROKE_WIDTH}
          strokeLinecap="round"
        />
        <path
          d={`M${glyph - GLYPH_INSET} ${GLYPH_INSET}L${GLYPH_INSET} ${glyph - GLYPH_INSET}`}
          stroke="currentColor"
          strokeWidth={STROKE_WIDTH}
          strokeLinecap="round"
        />
      </svg>
    </button>
  );
}
