"use client"

import * as React from "react"
import { Dialog as DialogPrimitive } from "radix-ui"

import { CloseButton } from "@/components/base/buttons/close-button"
import { cn } from "@codecity/ui/lib/utils"

function Dialog({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />
}

/** A window. With a `bar` it is a pill of glass on top and, if there is more, a sheet under it, as the search is; without one, a single sheet for a short question. */
function DialogContent({
  className,
  children,
  bar,
  showCloseButton = true,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  /** The title, tabs or name field of a window. */
  bar?: React.ReactNode
  showCloseButton?: boolean
}) {
  const close = showCloseButton && (
    <DialogPrimitive.Close asChild>
      <CloseButton size="sm" aria-label="Close" className={bar ? "ml-auto" : "absolute top-4 right-4"} />
    </DialogPrimitive.Close>
  )
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay data-dims-window className="cc-overlay-in fixed inset-0 z-50 bg-black/60" />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        className={cn(
          "cc-pop-in fixed left-[50%] z-50 w-full max-w-[calc(100%-2rem)] translate-x-[-50%] sm:max-w-lg",
          bar ? "top-[11vh] flex max-h-[80vh] flex-col gap-2.5" : "glass-float top-[50%] grid translate-y-[-50%] gap-4 rounded-[24px] p-6",
          className
        )}
        {...props}
      >
        {bar ? (
          <>
            <div className="glass-float flex h-14 shrink-0 items-center gap-3 rounded-full pr-3.5 pl-5">
              {bar}
              {close}
            </div>
            {children && <div className="glass-float flex min-h-0 flex-col overflow-hidden rounded-[24px]">{children}</div>}
          </>
        ) : (
          <>
            {children}
            {close}
          </>
        )}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-1.5 pr-8", className)}
      {...props}
    />
  )
}

function DialogFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn("flex flex-col-reverse gap-2 sm:flex-row sm:justify-end", className)}
      {...props}
    />
  )
}

function DialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn("text-[17px] leading-tight font-medium tracking-[-0.01em] text-(--cream)", className)}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn("text-[13px] leading-snug text-(--muted)", className)}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
}
