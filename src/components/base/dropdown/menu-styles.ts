/** What every menu row shares: the context menu, the pickers and the command palette. */
export const MENU_ITEM =
  "flex w-full cursor-pointer items-center gap-2 rounded-xl p-2 text-start text-text-primary transition-colors";

export const MENU_ITEM_ACTIVE = "bg-dropdown-item-hover-background";

/** The panel and rows of a menu built on Radix. */
export const MENU_PANEL = "scroll-thin z-50 min-w-[200px] overflow-y-auto rounded-[18px] p-1.5 glass-float";

export const MENU_ROW = [
  "flex min-h-8 cursor-pointer items-center gap-2 rounded-xl px-2.5 text-[13px] text-(--cream-dark)",
  "data-[highlighted]:bg-(--hover) data-[highlighted]:text-(--cream)",
  "data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
].join(" ");

export const MENU_LABEL = "px-2.5 pt-1.5 pb-1 text-[12px] text-(--dim)";

export const MENU_DIVIDER = "mx-2.5 my-1 h-px bg-(--border-pixel)";
