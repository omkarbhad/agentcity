"use client";

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef } from "react";
import type { ComponentType, ReactNode } from "react";
import {
  Autocomplete as AriaAutocomplete,
  Button as AriaButton,
  Dialog as AriaDialog,
  Header as AriaHeader,
  Input as AriaInput,
  Menu as AriaMenu,
  MenuItem as AriaMenuItem,
  MenuSection as AriaMenuSection,
  Modal as AriaModal,
  ModalOverlay as AriaModalOverlay,
  SearchField as AriaSearchField,
} from "react-aria-components";
import type { Key, MenuItemProps as AriaMenuItemProps } from "react-aria-components";
import { ArrowLeftIcon, SearchIcon, XIcon } from "@/components/ui/icons";
import { SpinnerGlyph } from "@/components/base/spinner/spinner";
import { useDirection } from "@/components/foundations/direction/direction";
import { ScrollFade, useScrollFade } from "@/components/foundations/scroll-fade/scroll-fade";
import { cx } from "@/utils/cx";

/**
 * The window that finds things: a lit bar to type in and a sheet with what fits. Search (⌘K) and
 * New city use it.
 *
 *   <CommandPalette isOpen={open} onOpenChange={setOpen} aria-label="Search" placeholder="Search"
 *     inputValue={query} onInputChange={setQuery} onAction={run}>
 *     <CommandPaletteSection title="Files">
 *       <CommandPaletteItem id="readme">README.md</CommandPaletteItem>
 *     </CommandPaletteSection>
 *   </CommandPalette>
 *
 * Built on React Aria's Autocomplete and Menu in a modal dialog: the input keeps the focus while the
 * arrows move a highlight through the list, Enter runs the highlighted row, Escape clears the query
 * and then closes. The caller decides which rows fit the query. One highlight glides between the
 * rows and the list eases to its new height, in CSS.
 */

/** The highlighted row hands its element to the palette's gliding highlight, and takes it back. */
const HighlightContext = createContext<{ show: (row: HTMLElement) => void; release: (row: HTMLElement) => void } | null>(null);

function HighlightAnchor() {
  const highlight = useContext(HighlightContext);
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const row = ref.current?.closest<HTMLElement>('[role="menuitem"]');
    if (!highlight || !row) return;
    highlight.show(row);
    return () => highlight.release(row);
  }, [highlight]);
  return <span ref={ref} hidden />;
}

export interface CommandPaletteProps {
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
  /** Letter that opens and closes it with ⌘ / Ctrl. */
  shortcut?: string;
  /** Accessible name of the dialog. */
  "aria-label": string;
  placeholder: string;
  inputValue: string;
  onInputChange: (value: string) => void;
  /** Called with the id of the row that was run. The window closes unless it returns `false`. */
  onAction: (key: Key) => false | void;
  /** The icon in the bar. Default a magnifier. */
  icon?: ComponentType<{ className?: string }>;
  /** Shows a way back in place of the icon; Escape takes it too. */
  onBack?: () => void;
  isLoading?: boolean;
  /** Controls above the rows. */
  toolbar?: ReactNode;
  /** What fills the sheet in place of the rows, once there is one thing to look at. */
  panel?: ReactNode;
  /** Enter while `panel` shows. */
  onSubmit?: () => void;
  /** Shown when there are no rows. */
  emptyState?: ReactNode;
  children?: ReactNode;
}

export function CommandPalette({
  isOpen,
  onOpenChange,
  shortcut,
  "aria-label": label,
  placeholder,
  inputValue,
  onInputChange,
  onAction,
  icon: Icon = SearchIcon,
  onBack,
  isLoading = false,
  toolbar,
  panel,
  onSubmit,
  emptyState = "No results",
  children,
}: CommandPaletteProps) {
  const direction = useDirection();
  const fade = useScrollFade();
  const hasPanel = Boolean(panel);

  // The list frame eases between heights; the highlight is one element that
  // glides between rows. Both are written straight to the DOM, so a keystroke
  // or a scroll never re-renders the rows to move them.
  const frameRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const glowRef = useRef<HTMLDivElement>(null);
  const rowRef = useRef<HTMLElement | null>(null);
  const shownRef = useRef(false);

  const place = useCallback(() => {
    const glow = glowRef.current;
    const row = rowRef.current;
    if (!glow) return;
    if (!row || !row.isConnected) {
      glow.style.opacity = "0";
      shownRef.current = false;
      return;
    }
    const geometry = `translate(${row.offsetLeft}px, ${row.offsetTop}px)`;
    if (!shownRef.current) {
      // Appearing: land on the row, then fade in, rather than sliding in from the last spot.
      glow.style.transition = "none";
      glow.style.transform = geometry;
      glow.style.width = `${row.offsetWidth}px`;
      glow.style.height = `${row.offsetHeight}px`;
      void glow.offsetHeight;
      glow.style.transition = "";
    }
    glow.style.transform = geometry;
    glow.style.width = `${row.offsetWidth}px`;
    glow.style.height = `${row.offsetHeight}px`;
    glow.style.opacity = "1";
    shownRef.current = true;
  }, []);

  const resize = useCallback((animate: boolean) => {
    const frame = frameRef.current;
    if (!frame) return;
    // Measure the list at its natural height (capped by the frame's max-height),
    // then ease from the old height to it.
    const from = frame.style.height;
    frame.style.height = "auto";
    const to = `${frame.offsetHeight}px`;
    if (!animate || !from || from === to) {
      frame.style.height = to;
      return;
    }
    frame.style.height = from;
    void frame.offsetHeight;
    frame.style.height = to;
  }, []);

  const highlight = useRef({
    show: (row: HTMLElement) => {
      rowRef.current = row;
      place();
    },
    release: (row: HTMLElement) => {
      if (rowRef.current !== row) return;
      rowRef.current = null;
      place();
    },
  }).current;

  // Filtering can update the rows a commit after the query does, so follow the DOM.
  useLayoutEffect(() => {
    if (!isOpen) return;
    const list = listRef.current;
    if (!list) return;
    shownRef.current = false;
    resize(false);
    place();
    // React Aria fills the list a frame or two after the panel mounts. Until
    // the panel's 200ms entrance is over the list takes its height at once,
    // so the first open never grows from the empty state.
    let settled = false;
    const settle = window.setTimeout(() => {
      settled = true;
    }, 240);
    let frame = 0;
    const observer = new MutationObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        resize(settled);
        place();
      });
    });
    observer.observe(list, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      window.clearTimeout(settle);
    };
  }, [isOpen, hasPanel, place, resize]);

  const setOpen = (next: boolean) => {
    onOpenChange(next);
    if (next) {
      // Every opening starts fresh: an empty query and the list at its top.
      onInputChange("");
      fade.reset();
    }
  };

  const goBack = (back: () => void) => {
    back();
    inputRef.current?.focus();
  };

  useEffect(() => {
    if (!shortcut) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== shortcut.toLowerCase()) return;
      event.preventDefault();
      setOpen(!isOpen);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  useEffect(() => {
    if (!isOpen) return;
    // Keep Cmd/Ctrl+A scoped to the search input, and prevent WKWebView from
    // interpreting Backspace as browser history Back while respecting text
    // selection, Cmd+Backspace (clear line), and Option+Backspace (delete word).
    const onKeyDown = (event: KeyboardEvent) => {
      const input = inputRef.current;
      if (!input) return;
      const target = event.target as HTMLElement | null;
      const inInput = target === input || target?.tagName === "INPUT" || target?.tagName === "TEXTAREA" || target?.isContentEditable;

      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "a") {
        event.preventDefault();
        event.stopPropagation();
        input.focus();
        input.setSelectionRange(0, input.value.length);
        return;
      }

      if (event.key !== "Backspace") return;

      // If focus is inside the search input, let native editing run EXCEPT when
      // a non-empty selection is active or Cmd+Backspace is pressed and React Aria
      // / WKWebView would fail to clear it cleanly.
      if (inInput) {
        if (target === input) {
          const start = input.selectionStart ?? input.value.length;
          const end = input.selectionEnd ?? input.value.length;
          if (event.metaKey) {
            event.preventDefault();
            const next = input.value.slice(end);
            onInputChange(next);
            requestAnimationFrame(() => input.setSelectionRange(0, 0));
          } else if (start !== end) {
            event.preventDefault();
            const next = input.value.slice(0, start) + input.value.slice(end);
            onInputChange(next);
            requestAnimationFrame(() => input.setSelectionRange(start, start));
          }
        }
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      if (hasPanel) return;
      input.focus();
      const val = input.value;
      if (val.length === 0) return;

      const start = input.selectionStart ?? val.length;
      const end = input.selectionEnd ?? val.length;
      let next: string;
      let nextCursor: number;

      if (start !== end) {
        next = val.slice(0, start) + val.slice(end);
        nextCursor = start;
      } else if (event.metaKey) {
        next = val.slice(end);
        nextCursor = 0;
      } else if (event.altKey) {
        const before = val.slice(0, start).replace(/\s*\S+\s*$/, "");
        next = before + val.slice(end);
        nextCursor = before.length;
      } else {
        const cut = Math.max(0, start - 1);
        next = val.slice(0, cut) + val.slice(end);
        nextCursor = cut;
      }

      onInputChange(next);
      requestAnimationFrame(() => input.setSelectionRange(nextCursor, nextCursor));
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [isOpen, hasPanel, inputValue, onInputChange]);

  return (
    <AriaModalOverlay
      isOpen={isOpen}
      onOpenChange={setOpen}
      isDismissable
      dir={direction}
      className="group/palette fixed inset-x-0 top-0 z-100 flex h-(--visual-viewport-height) items-start justify-center px-4 pt-[11vh]"
    >
      <div
        aria-hidden
        data-dims-window
        className="absolute inset-0 bg-black/55 transition-opacity duration-150 ease-out group-data-[entering]/palette:opacity-0 group-data-[exiting]/palette:opacity-0"
      />
      <AriaModal
        className={cx(
          "relative flex max-h-[min(680px,80vh)] w-full max-w-[660px] flex-col",
          "transition-[opacity,translate] duration-150 ease-out",
          "data-[entering]:opacity-0 data-[exiting]:opacity-0",
          "motion-safe:data-[entering]:translate-y-1.5",
        )}
      >
        <AriaDialog aria-label={label} className="flex min-h-0 flex-1 flex-col">
          <div
            className="flex min-h-0 flex-1 flex-col gap-2.5"
            onKeyDownCapture={(event) => {
              // One thing is shown: Escape leaves it, before the bar would clear its text.
              if (event.key !== "Escape" || !(onBack || hasPanel)) return;
              event.preventDefault();
              event.stopPropagation();
              if (onBack) goBack(onBack);
              else setOpen(false);
            }}
          >
            <AriaAutocomplete inputValue={inputValue} onInputChange={onInputChange}>
              <AriaSearchField
                aria-label={label}
                autoFocus
                onSubmit={hasPanel ? onSubmit : undefined}
                className="group/search glass-float flex h-14 shrink-0 items-center gap-3 rounded-full px-5"
              >
                {onBack && !isLoading ? (
                  <button
                    type="button"
                    onClick={() => goBack(onBack)}
                    title="Back"
                    aria-label="Back"
                    className="-m-2 flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full hover:bg-(--hover)"
                  >
                    <ArrowLeftIcon className="size-5" />
                  </button>
                ) : (
                  <span aria-hidden className="flex size-5 shrink-0 items-center justify-center">
                    {isLoading ? <SpinnerGlyph size="xs" /> : <Icon className="size-5" />}
                  </span>
                )}
                <AriaInput
                  ref={inputRef}
                  placeholder={placeholder}
                  className="min-w-0 flex-1 bg-transparent text-[16px] text-current placeholder:text-current placeholder:opacity-75 [&::-webkit-search-cancel-button]:hidden"
                />
                <AriaButton
                  aria-label="Clear"
                  className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full opacity-75 transition-opacity duration-150 group-data-[empty]/search:pointer-events-none group-data-[empty]/search:opacity-0 hover:opacity-100"
                >
                  <XIcon className="size-4" aria-hidden />
                </AriaButton>
              </AriaSearchField>
              <div className="glass-float flex min-h-0 flex-1 flex-col overflow-clip rounded-[24px]">
                {toolbar && !hasPanel && <div className="shrink-0 px-3 pt-3">{toolbar}</div>}
                {hasPanel ? (
                  <div className="flex min-h-0 flex-1 flex-col transition-opacity duration-200 starting:opacity-0">{panel}</div>
                ) : (
                  <div
                    ref={frameRef}
                    className="relative flex min-h-0 flex-col transition-[height] duration-200 ease-out motion-reduce:transition-none"
                  >
                    {/* The highlight rides a track that follows the list's scroll, behind the transparent list. */}
                    <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
                      <div ref={trackRef} className="absolute inset-x-0 top-0">
                        <div
                          ref={glowRef}
                          className="absolute top-0 left-0 rounded-[14px] bg-(--selected) opacity-0 transition-[transform,height,width,opacity] duration-150 ease-out motion-reduce:transition-none"
                        />
                      </div>
                    </div>
                    <HighlightContext.Provider value={highlight}>
                      <AriaMenu
                        ref={listRef}
                        aria-label={label}
                        onScroll={(event) => {
                          fade.onScroll(event);
                          if (trackRef.current) trackRef.current.style.transform = `translateY(${-event.currentTarget.scrollTop}px)`;
                        }}
                        onAction={(key) => {
                          if (onAction(key) === false) inputRef.current?.focus();
                          else setOpen(false);
                        }}
                        renderEmptyState={() => (
                          <div className="flex min-h-28 flex-col items-center justify-center gap-1 px-6 text-center text-[14px] text-text-tertiary transition-opacity duration-200 ease-out starting:opacity-0">
                            {emptyState}
                          </div>
                        )}
                        className="relative flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain p-2 [scrollbar-width:thin]"
                      >
                        {children}
                      </AriaMenu>
                    </HighlightContext.Provider>
                    <ScrollFade progress={fade.progress} surfaceClassName="from-(--bg-card)" />
                  </div>
                )}
              </div>
            </AriaAutocomplete>
          </div>
        </AriaDialog>
      </AriaModal>
    </AriaModalOverlay>
  );
}

export interface CommandPaletteItemProps extends Omit<AriaMenuItemProps, "children" | "className"> {
  /** What stands before the text, such as a file's icon. */
  leading?: ReactNode;
  /** Quiet text at the end of the row. */
  trailing?: ReactNode;
  className?: string;
  children: ReactNode;
}

export function CommandPaletteItem({ leading, trailing, className, children, ...props }: CommandPaletteItemProps) {
  return (
    <AriaMenuItem
      {...props}
      className={cx(
        // The highlight is the window's gliding layer behind the list, so rows stay transparent.
        "flex min-h-10 w-full shrink-0 cursor-pointer items-center gap-3 rounded-[14px] px-3 py-1.5 text-start text-[14px] text-text-primary",
        "data-[disabled]:cursor-default",
        className,
      )}
    >
      {({ isFocused }) => (
        <>
          {isFocused ? <HighlightAnchor /> : null}
          {leading}
          <span className="flex min-w-0 flex-1 items-baseline gap-2">{children}</span>
          {trailing ? <span className="shrink-0 text-[13px] tabular-nums text-text-tertiary">{trailing}</span> : null}
        </>
      )}
    </AriaMenuItem>
  );
}

export function CommandPaletteSection({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <AriaMenuSection className="flex flex-col [&:not(:first-child)]:pt-2">
      <AriaHeader className="px-3 pt-1.5 pb-1 text-[13px] text-text-tertiary">{title}</AriaHeader>
      {children}
    </AriaMenuSection>
  );
}
