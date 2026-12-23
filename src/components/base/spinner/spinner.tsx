import { cx } from "@/utils/cx"

const SIZES = { xs: 12, sm: 16, md: 20, lg: 24 }

/** Nine city blocks that light up in a wave while something is worked on. The text colour sets theirs. */
export function SpinnerGlyph({ size = "md", className }: { size?: keyof typeof SIZES; className?: string }) {
  return (
    <span aria-hidden="true" className={cx("cc-blocks", className)} style={{ width: SIZES[size], height: SIZES[size] }}>
      {Array.from({ length: 9 }, (_, i) => (
        <i key={i} style={{ animationDelay: `${((i % 3) + Math.floor(i / 3)) * 120}ms` }} />
      ))}
    </span>
  )
}
