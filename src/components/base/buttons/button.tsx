import type {
  AnchorHTMLAttributes,
  ButtonHTMLAttributes,
  ComponentType,
  ReactNode,
  Ref,
} from "react";
import { cx, sortCx } from "@/utils/cx";
import { directionalIconClass } from "@/utils/directional-icon";

/**
 * Push button with round ends. `primary` is the red one: at most one on a screen.
 * `secondary` is a plain pane, `quiet` has no fill until hover, `danger` is a pane with red letters,
 * so it is never mistaken for the main one.
 *
 *   medium  36px, 20px icon   small  32px, 18px icon   xs  24px, 14px icon
 *
 * Icons are passed as components (`leadingIcon={PlusIcon}`), so their size always fits.
 */

type ButtonVariant = "primary" | "secondary" | "quiet" | "danger";
type ButtonSize = "medium" | "small" | "xs";

type IconComponent = ComponentType<{
  className?: string;
  "aria-hidden"?: boolean | "true" | "false";
}>;

export interface ButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  iconOnly?: boolean;
  leadingIcon?: IconComponent;
  trailingIcon?: IconComponent;
  children?: ReactNode;
  ref?: Ref<HTMLButtonElement>;
}

export interface ButtonLinkProps
  extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "children"> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  iconOnly?: boolean;
  leadingIcon?: IconComponent;
  trailingIcon?: IconComponent;
  children?: ReactNode;
  ref?: Ref<HTMLAnchorElement>;
}

const styles = sortCx({
  base: [
    "inline-flex shrink-0 items-center justify-center gap-1 rounded-full whitespace-nowrap",
    "font-sans select-none cursor-pointer",
    "button-press-motion",
    "disabled:cursor-not-allowed aria-disabled:cursor-not-allowed",
  ].join(" "),

  size: {
    medium: "h-9 px-3 text-body-medium",
    small: "h-8 px-2.5 text-body-medium",
    xs: "h-6 px-2 text-caption-1-medium",
  },
  iconOnlySize: {
    medium: "size-9 p-0",
    small: "size-8 p-0",
    xs: "size-6 p-0",
  },

  icon: {
    medium: "size-4 shrink-0",
    small: "size-4 shrink-0",
    xs: "size-3.5 shrink-0",
  },
  label: {
    medium: "shrink-0 px-1",
    small: "shrink-0 px-0.5",
    xs: "shrink-0 px-0.5",
  },

  variant: {
    primary: "glass-lit",
    secondary: "glass text-text-primary disabled:text-text-tertiary aria-disabled:text-text-tertiary",
    danger: "glass text-text-destructive disabled:text-text-tertiary aria-disabled:text-text-tertiary",
    quiet: [
      "text-text-secondary hover:bg-(--hover) hover:text-text-primary active:bg-(--selected)",
      "aria-pressed:bg-(--selected) aria-pressed:text-text-primary aria-[current=page]:text-text-primary",
      "disabled:bg-transparent disabled:text-text-disabled",
    ].join(" "),
  },
});

export function Button({
  variant = "primary",
  size = "medium",
  iconOnly = false,
  leadingIcon: Leading,
  trailingIcon: Trailing,
  children,
  className,
  type = "button",
  ref,
  ...props
}: ButtonProps) {
  return (
    <button
      ref={ref}
      type={type}
      className={cx(
        styles.base,
        styles.size[size],
        styles.variant[variant],
        iconOnly && styles.iconOnlySize[size],
        className,
      )}
      {...props}
    >
      {Leading ? <Leading className={cx(styles.icon[size], directionalIconClass(Leading))} aria-hidden /> : null}
      {!iconOnly && children !== undefined && children !== null && (
        <span className={cx("inline-flex items-center gap-1.5", styles.label[size])}>{children}</span>
      )}
      {!iconOnly && Trailing ? (
        <Trailing className={cx(styles.icon[size], directionalIconClass(Trailing))} aria-hidden />
      ) : null}
    </button>
  );
}

/** Anchor counterpart to Button for navigational actions. */
export function ButtonLink({
  variant = "primary",
  size = "medium",
  iconOnly = false,
  leadingIcon: Leading,
  trailingIcon: Trailing,
  children,
  className,
  ref,
  ...props
}: ButtonLinkProps) {
  return (
    <a
      ref={ref}
      className={cx(
        styles.base,
        styles.size[size],
        styles.variant[variant],
        iconOnly && styles.iconOnlySize[size],
        className,
      )}
      {...props}
    >
      {Leading ? <Leading className={cx(styles.icon[size], directionalIconClass(Leading))} aria-hidden /> : null}
      {!iconOnly && children !== undefined && children !== null && (
        <span className={cx("inline-flex items-center gap-1.5", styles.label[size])}>{children}</span>
      )}
      {!iconOnly && Trailing ? (
        <Trailing className={cx(styles.icon[size], directionalIconClass(Trailing))} aria-hidden />
      ) : null}
    </a>
  );
}
