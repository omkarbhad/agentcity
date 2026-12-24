// Facts the page states. Keep them true: each one is checked against the repo or a release.
export const SITE = {
  name: "Agentcity",
  url: "https://agentcity.magnova.ai",
  demo: "https://demo.agentcity.magnova.ai",
  repo: "https://github.com/omkarbhad/agentcity",
  releases: "https://github.com/omkarbhad/agentcity/releases/latest",
  license: "https://github.com/omkarbhad/agentcity/blob/main/LICENSE",
  contributing: "https://github.com/omkarbhad/agentcity/blob/main/CONTRIBUTING.md",
  issues: "https://github.com/omkarbhad/agentcity/issues",
  version: "0.2.2",
  owner: "Omkar Bhad",
  year: 2026,
} as const

// The newest release under names that never change (see releaseAssetNamePattern in release.yml).
const latest = `${SITE.releases}/download`
export const DOWNLOADS = {
  macos: `${latest}/Agentcity_universal.dmg`,
  windows: `${latest}/Agentcity_x64-setup.exe`,
  linux: `${latest}/Agentcity_amd64.AppImage`,
  deb: `${latest}/Agentcity_amd64.deb`,
} as const

// macOS warns about an app that a browser downloaded, as long as Apple has not notarized it. Terminal downloads have no such mark.
// The old copy goes first: files unpacked over it would keep its mark.
export const MAC_INSTALL = `curl -fLo /tmp/agentcity.tgz ${latest}/Agentcity_universal.app.tar.gz && rm -rf /Applications/Agentcity.app && tar xzf /tmp/agentcity.tgz -C /Applications && open -a Agentcity`

export const NAV_LINKS = [
  { href: "/#agents", id: "agents", label: "Agent replay" },
  { href: "/#views", id: "views", label: "Views" },
  { href: "/#viewers", id: "viewers", label: "File viewers" },
  { href: "/#git", id: "git", label: "Git" },
  { href: "/#developers", id: "developers", label: "CLI and MCP" },
  { href: "/#faq", id: "faq", label: "FAQ" },
] as const
