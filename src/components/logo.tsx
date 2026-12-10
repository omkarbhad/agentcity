/**
 * Agentcity mark: flat 2D trio of minimalist agent characters on coral-red
 * (source: public/logo.png).
 * Size it with className, e.g. `size-6`.
 */
export const LogoMark = ({ className = "" }: { className?: string }) => (
  // eslint-disable-next-line @next/next/no-img-element
  <img
    src="/logo.png"
    alt="Agentcity"
    draggable={false}
    className={`shrink-0 rounded-[22%] object-cover select-none ${className}`}
  />
)

/**
 * Cody mascot: color-independent, transparent-background flat 2D vector mark.
 * Automatically adapts to Light (dark charcoal) and Dark (crisp white) themes
 * via `currentColor` and `var(--bg)`, with zero background box.
 */
export const AssistantMascot = ({ className = "" }: { className?: string }) => (
  <svg
    viewBox="0 0 64 64"
    fill="none"
    role="img"
    aria-label="Cody"
    className={`shrink-0 text-(--cream) select-none ${className}`}
  >
    {/* Rounded mascot silhouette with playful top tuft */}
    <path
      d="M27.2 14.5C27.2 10.2 29.8 6.8 33.4 5.2C32.4 8.2 32.8 10.6 34.4 11.8C35.8 10.8 36.7 9.6 37.2 8.2C38.6 10.4 39.2 12.8 38.8 15C48.4 17.6 55 25.8 55 37.5C55 48.2 48.2 54.5 32 54.5C15.8 54.5 9 48.2 9 37.5C9 26.2 16 17.4 27.2 14.5Z"
      fill="currentColor"
    />
    {/* Wide rounded visor cutout */}
    <path
      d="M22.5 27.5C26.2 27.5 29.2 29.2 32 29.2C34.8 29.2 37.8 27.5 41.5 27.5C47.5 27.5 50.5 31.8 50.5 37.2C50.5 43.2 44.8 47.2 32 47.2C19.2 47.2 13.5 43.2 13.5 37.2C13.5 31.8 16.5 27.5 22.5 27.5Z"
      fill="var(--bg)"
    />
    {/* Two expressive pill eyes */}
    <rect x="21.5" y="32.2" width="6.2" height="10.4" rx="3.1" fill="currentColor" />
    <rect x="36.3" y="32.2" width="6.2" height="10.4" rx="3.1" fill="currentColor" />
  </svg>
)
