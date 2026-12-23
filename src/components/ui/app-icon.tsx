import type { IconWeight } from "@phosphor-icons/react"
import type { AppIconType } from "./icons"

/**
 * The app's icon (Phosphor, from ./icons). One size scale, so icons line up across screens:
 *   14px  size-3.5    beside text (labels, chips, tree rows)
 *   16px  size-4      inside buttons and toolbars (the default)
 *   18px  size-[18px] navigation (rails, sidebar rows)
 *   20px+ size-5/6    empty and error states
 * Bold like every icon (app/providers.tsx sets it for those drawn without this); `active` fills it.
 */
export function AppIcon({
  icon: Icon,
  className,
  size = 16,
  active = false,
  weight,
}: {
  icon: AppIconType
  className?: string
  size?: number
  active?: boolean
  weight?: IconWeight
}) {
  return <Icon size={size} className={className} weight={weight ?? (active ? "fill" : "bold")} aria-hidden />
}
