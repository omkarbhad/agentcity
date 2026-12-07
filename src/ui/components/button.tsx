import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { Slot } from "radix-ui"

import { cn } from "@codecity/ui/lib/utils"

// One button for the whole app, on the tokens in globals.css:
// modern 8px radius, crimson gradient primary with subtle top inner highlight,
// 13px Instrument Sans, crisp focus ring, and a 1px press on click.
const buttonVariants = cva(
  "inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-[8px] font-medium outline-none transition-[background,background-color,color,border-color,transform,filter,box-shadow] duration-150 active:translate-y-px disabled:pointer-events-none disabled:opacity-45 focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--accent)_55%,transparent)] focus-visible:ring-offset-0 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default:
          "border border-[color-mix(in_srgb,var(--accent)_78%,#ffffff_22%)] bg-[image:var(--btn-primary-bg)] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_1px_2px_rgba(0,0,0,0.24)] hover:bg-[image:var(--btn-primary-hover)]",
        secondary:
          "border border-(--border-light) bg-[linear-gradient(180deg,var(--bg-raised),var(--bg-card))] text-(--cream) shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] hover:brightness-110",
        outline: "border border-(--border-light) bg-transparent text-(--cream) hover:bg-(--bg-card)",
        ghost: "text-(--cream-dark) hover:bg-(--bg-raised) hover:text-(--cream)",
        destructive:
          "border border-[color-mix(in_srgb,var(--accent)_30%,transparent)] bg-[color-mix(in_srgb,var(--accent)_14%,transparent)] text-(--accent) hover:bg-[color-mix(in_srgb,var(--accent)_22%,transparent)]",
        link: "rounded-none text-(--md-link) underline decoration-[color-mix(in_srgb,var(--md-link)_40%,transparent)] underline-offset-[3px] hover:decoration-(--md-link)",
      },
      size: {
        default: "h-8 px-3.5 text-[13px] has-[>svg]:px-3",
        xs: "h-6 gap-1 rounded-[6px] px-2.5 text-[12px] [&_svg:not([class*='size-'])]:size-3.5",
        sm: "h-7 gap-1.5 rounded-[7px] px-3 text-[12px]",
        lg: "h-9 px-4 text-[14px]",
        icon: "size-8 rounded-[8px]",
        "icon-xs": "size-6 rounded-[6px] [&_svg:not([class*='size-'])]:size-3.5",
        "icon-sm": "size-7 rounded-[7px]",
        "icon-lg": "size-9 rounded-[8px]",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
  }) {
  const Comp = asChild ? Slot.Root : "button"

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Button, buttonVariants }
