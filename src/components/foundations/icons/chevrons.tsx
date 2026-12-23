import type { SVGProps } from "react";
import { cx } from "@/utils/cx";

/** Chevrons drawn for small sizes. They take the colour of the text and their size from `size-*`. */

type IconProps = SVGProps<SVGSVGElement>;

/** 12×12 rounded 1.5px-stroke chevron. Breadcrumb separator. */
export function ChevronRightSmall({ className, ...props }: IconProps) {
  return (
    <svg viewBox="0 0 12 12" fill="none" aria-hidden {...props} className={cx("rtl:rotate-180", className)}>
      <path
        d="M4.5 3L7.14645 5.64645C7.34171 5.84171 7.34171 6.15829 7.14645 6.35355L4.5 9"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}
