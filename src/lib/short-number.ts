/** 1240 as "1.2k", 346_000 as "346k". */
export function shortNumber(n: number): string {
  if (n < 1000) return n.toString()
  const [value, unit] = n < 999_500 ? [n / 1000, "k"] : [n / 1_000_000, "M"]
  return `${value < 99.95 ? +value.toFixed(1) : Math.round(value)}${unit}`
}
