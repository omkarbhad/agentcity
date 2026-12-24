import type { NextConfig } from "next"

const nextConfig: NextConfig = {
  output: "export",
  // Only the demo website sets this: it lives at agentcity.magnova.ai/demo
  basePath: process.env.NEXT_PUBLIC_BASE_PATH,
  // The dev indicator badge sits on top of the app's icon rail.
  devIndicators: false,
  images: {
    unoptimized: true,
  },
  compiler: {
    removeConsole: false,
  },
}

export default nextConfig
