import type { Metadata } from "next"
import localFont from "next/font/local"
import "@codecity/ui/styles/globals.css"
import { Providers } from "./providers"

// UI uses native system fonts (SF Pro Text / Segoe UI); DM Mono is self-hosted
// as the monospace fallback so desktop builds stay 100% offline.
const dmMono = localFont({
  src: [
    { path: "./fonts/dm-mono-latin-400-normal.woff2", weight: "400", style: "normal" },
    { path: "./fonts/dm-mono-latin-500-normal.woff2", weight: "500", style: "normal" },
  ],
  variable: "--font-dm-mono",
  display: "swap",
})

export const metadata: Metadata = {
  title: "CodeCity",
  description: "Analyze local code folders as an interactive 3D city",
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html lang="en" suppressHydrationWarning className={`dark ${dmMono.variable}`}>
      <head>
        {/* Apply the saved colour scheme before first paint (no dark→light flash). */}
        <script
          dangerouslySetInnerHTML={{
            __html: `try{var a=(JSON.parse(localStorage.getItem("codecity-settings")||"{}").state||{}).appearance||"system";var l=a==="light"||(a==="system"&&matchMedia("(prefers-color-scheme: light)").matches);var r=document.documentElement;r.dataset.theme=l?"light":"dark";r.classList.toggle("dark",!l)}catch(e){}`,
          }}
        />
      </head>
      <body suppressHydrationWarning className="min-h-screen antialiased bg-background text-foreground">
        <Providers>{children}</Providers>
      </body>
    </html>
  )
}
