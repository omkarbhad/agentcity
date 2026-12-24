import { BASE_PATH } from "@/lib/base-path"
import { MascotSprite } from "@/components/city/mascot-sprite"
import { useSettings } from "@/lib/settings"

/** Agentcity mark: three agents who build together. Size it with className. */
export const LogoMark = ({ className = "" }: { className?: string }) => (
  <img src={`${BASE_PATH}/logo.webp`} alt="Agentcity" draggable={false} className={`shrink-0 ${className}`} />
)

/** Cody's face among icons. Size it with className. */
export function AssistantMascot({ className }: { className?: string }) {
  const { color, icon } = useSettings((s) => s.cody)
  return <MascotSprite agentId="cody" color={color} icon={icon} size={16} className={className} />
}
