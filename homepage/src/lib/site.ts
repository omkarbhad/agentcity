// Facts the page states. Keep them true: each one is checked against the repo or a release.
export const SITE = {
  name: "Agentcity",
  url: "https://codecity.magnova.ai",
  repo: "https://github.com/omkarbhad/agentcity",
  releases: "https://github.com/omkarbhad/agentcity/releases/latest",
  license: "https://github.com/omkarbhad/agentcity/blob/main/LICENSE",
  contributing: "https://github.com/omkarbhad/agentcity/blob/main/CONTRIBUTING.md",
  issues: "https://github.com/omkarbhad/agentcity/issues",
  version: "0.1.2",
  owner: "Omkar Bhad",
  year: 2026,
} as const

export const NAV_LINKS = [
  { href: "/#features", id: "features", label: "Features" },
  { href: "/#how", id: "how", label: "How it works" },
  { href: "/#developers", id: "developers", label: "For agents" },
  { href: "/#faq", id: "faq", label: "FAQ" },
] as const
