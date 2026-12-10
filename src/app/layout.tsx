import type { Metadata } from "next"
import localFont from "next/font/local"
import { GeistSans } from "geist/font/sans"
import { GeistMono } from "geist/font/mono"
import "@fontsource-variable/plus-jakarta-sans"
import "@fontsource-variable/jetbrains-mono"
import "@fontsource-variable/fira-code"
import "@fontsource/ibm-plex-mono/400.css"
import "@fontsource/ibm-plex-mono/500.css"
import "@fontsource/ibm-plex-mono/600.css"
import "@codecity/ui/styles/globals.css"
import { Providers } from "./providers"

// Self-hosted fonts so desktop builds stay 100% offline.
const instrumentSans = localFont({
  src: [{ path: "./fonts/instrument-sans-latin-wght-normal.woff2", weight: "100 900", style: "normal" }],
  variable: "--font-instrument",
  display: "swap",
})

const inter = localFont({
  src: [{ path: "./fonts/inter-latin-wght-normal.woff2", weight: "100 900", style: "normal" }],
  variable: "--font-inter",
  display: "swap",
})

const dmMono = localFont({
  src: [
    { path: "./fonts/dm-mono-latin-400-normal.woff2", weight: "400", style: "normal" },
    { path: "./fonts/dm-mono-latin-500-normal.woff2", weight: "500", style: "normal" },
  ],
  variable: "--font-dm-mono",
  display: "swap",
})

export const metadata: Metadata = {
  title: "Agentcity",
  description: "Analyze local code folders as an interactive 3D city",
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`dark ${instrumentSans.variable} ${inter.variable} ${GeistSans.variable} ${GeistMono.variable} ${dmMono.variable}`}
    >
      <head>
        {/* Apply saved theme & font preferences before first paint (no flash). */}
        <script
          dangerouslySetInnerHTML={{
            __html: `try{var s=(JSON.parse(localStorage.getItem("codecity-settings")||"{}").state||{});var a=s.appearance||"system";var l=a==="light"||(a==="system"&&matchMedia("(prefers-color-scheme: light)").matches);var r=document.documentElement;r.dataset.theme=l?"light":"dark";r.classList.toggle("dark",!l);var uf={instrument:'var(--font-instrument), -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif',inter:'var(--font-inter), -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif',geist:'var(--font-geist-sans), -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif',jakarta:'"Plus Jakarta Sans Variable", -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif',system:'-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif'}[s.uiFont||"instrument"];var mf={jetbrains:'"JetBrains Mono Variable", ui-monospace, SFMono-Regular, Menlo, monospace',geistMono:'var(--font-geist-mono), ui-monospace, SFMono-Regular, Menlo, monospace',sfMono:'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',ibmPlex:'"IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, monospace',firaCode:'"Fira Code Variable", ui-monospace, SFMono-Regular, Menlo, monospace'}[s.monoFont||"jetbrains"];if(uf){r.style.setProperty("--font-display",uf);r.style.setProperty("--font-reading",uf);r.style.setProperty("--font-sans",uf)}if(mf){r.style.setProperty("--font-mono-stack",mf);r.style.setProperty("--font-mono",mf)}}catch(e){}`,
          }}
        />
      </head>
      <body suppressHydrationWarning className="min-h-screen antialiased bg-background text-foreground">
        <Providers>{children}</Providers>
      </body>
    </html>
  )
}
