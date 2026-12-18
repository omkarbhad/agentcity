import { WindowFrame } from "@/components/window-frame"

export default function TrendingLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return <WindowFrame>{children}</WindowFrame>
}
