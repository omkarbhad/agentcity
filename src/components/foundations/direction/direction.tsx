"use client";

import { useLocale } from "react-aria-components";

export type Direction = "ltr" | "rtl";

/** The reading direction of React Aria's locale. */
export function useDirection(): Direction {
  return useLocale().direction;
}
