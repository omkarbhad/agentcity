/**
 * The city is drawn from front to back: buildings hide much of the ground, and
 * the ground hides much of the sea. Pixels that are already covered are then
 * skipped instead of being worked out and painted over.
 */
export const DRAW_ORDER = { ground: 1, water: 2, sky: 3 } as const
