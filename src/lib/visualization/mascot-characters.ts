import type { MascotEyes, MascotLayer } from "./mascots"

/** A corner of an outline and how round it is. A large radius turns corners into one curve. */
export type Corner = readonly [x: number, y: number, radius: number]

export const INK = "#15141f"

/** The corners of a shape that is the same on both sides, from its right half, top to bottom. */
export function mirrored(right: readonly Corner[]): Corner[] {
  return [...right, ...right.filter(([x]) => x !== 0).map(([x, y, r]): Corner => [-x, y, r]).reverse()]
}

const round = (points: readonly (readonly [number, number])[]) => points.map(([x, y]): Corner => [x, y, 99])

/** The colours a face can have: six shades from the light to the shadow. `value` is what a profile keeps. */
export const MASCOT_COLORS = [
  { id: "red", label: "Red", value: "#f64a40", shades: ["#ffc98a", "#ff9a66", "#ff6d4e", "#f64a40", "#de3440", "#c22a44"] },
  { id: "yellow", label: "Yellow", value: "#ffb33f", shades: ["#fff0a8", "#ffdf7c", "#ffbf4a", "#ff9b33", "#fb7a34", "#e45a35"] },
  { id: "green", label: "Green", value: "#46c47a", shades: ["#f0ffd6", "#c8f59a", "#8de07a", "#46c47a", "#1fa37c", "#1a7f7c"] },
  { id: "blue", label: "Blue", value: "#3e7fff", shades: ["#c8f6ff", "#86deff", "#4aabff", "#3e7fff", "#5a5dff", "#8064ff"] },
  { id: "violet", label: "Violet", value: "#8a63f0", shades: ["#f3deff", "#d6b4ff", "#b08afb", "#8a63f0", "#6f4add", "#5a3cbc"] },
  { id: "white", label: "White", value: "#c8d6f4", shades: ["#fdfeff", "#e6f3ff", "#c8e3ff", "#a8ccff", "#9cabff", "#ab9fff"] },
] as const
type MascotColor = (typeof MASCOT_COLORS)[number]["id"]

const shadesOf = (color: MascotColor): readonly string[] => MASCOT_COLORS.find(({ id }) => id === color)!.shades

/** Characters of our own that Cody or any agent can wear, each in the colour it was drawn in. */
export const CHARACTERS: readonly { id: string; label: string; shades: readonly string[]; outline: MascotLayer["outline"]; eyes: MascotEyes }[] = [
  {
    id: "cat",
    label: "Cat",
    shades: shadesOf("red"),
    outline: mirrored(round([
      [0, 11.2], [1.2, 11.2], [2.5, 11.3], [3.6, 11.9], [4.4, 12.8], [5.2, 13.8], [6.2, 13.5], [6.4, 12.3],
      [6.4, 11.1], [6.4, 9.8], [6.6, 8.6], [6.9, 7.4], [7.1, 6.2], [7.2, 4.9], [7.1, 3.7], [6.7, 2.5],
      [5.9, 1.6], [4.9, 0.9], [3.7, 0.4], [2.5, 0.1], [1.2, 0], [0, 0],
    ])),
    eyes: { x: 2.3, y: 6, width: 2.5, height: 3.4, color: INK, smile: 3.4 },
  },
  {
    id: "beetle",
    label: "Beetle",
    shades: shadesOf("yellow"),
    outline: mirrored(round([
      [0, 10.2], [1.2, 10.2], [2.3, 10.7], [2.9, 11.7], [3.3, 12.8], [4, 13.7], [5.2, 13.9], [6, 13],
      [6, 11.9], [5.2, 11.1], [4.1, 10.5], [4.5, 9.5], [5.5, 8.9], [6.3, 7.9], [6.8, 6.9], [7, 5.7],
      [7, 4.5], [6.9, 3.3], [6.6, 2.1], [5.8, 1.2], [4.8, 0.6], [3.6, 0.3], [2.4, 0.1], [1.2, 0], [0, 0],
    ])),
    eyes: { x: 2.3, y: 5.4, width: 2.5, height: 3.4, color: INK, smile: 2.8 },
  },
  {
    id: "drop",
    label: "Drop",
    shades: shadesOf("blue"),
    outline: round([
      [2.3, 13.9], [3.5, 13.5], [3.4, 12.4], [2.5, 11.6], [2.7, 10.4], [3.5, 9.7], [4.5, 8.9], [5.4, 8],
      [6.1, 7], [6.6, 5.8], [6.8, 4.5], [6.7, 3.4], [6.2, 2.2], [5.4, 1.3], [4.3, 0.7], [3.2, 0.3],
      [1.9, 0.1], [0.6, 0], [-0.6, 0], [-1.9, 0.1], [-3.1, 0.3], [-4.2, 0.7], [-5.3, 1.3], [-6.2, 2.2],
      [-6.7, 3.4], [-6.8, 4.5], [-6.6, 5.8], [-6.1, 7], [-5.4, 8], [-4.5, 8.9], [-3.5, 9.6], [-2.6, 10.4],
      [-1.8, 11.3], [-1, 12.3], [-0.1, 13.2], [1.1, 13.7],
    ]),
    eyes: { x: 2.3, y: 5.4, width: 2.5, height: 3.4, color: INK, smile: 2.8 },
  },
  {
    id: "bear",
    label: "Bear",
    shades: shadesOf("violet"),
    outline: mirrored(round([
      [0, 11.2], [1, 11.2], [2.1, 11.2], [2.9, 11.7], [3.7, 12.4], [4.6, 12.8], [5.6, 12.7], [6.5, 12.2],
      [7, 11.3], [7.1, 10.3], [6.8, 9.3], [6.6, 8.3], [6.9, 7.3], [7.1, 6.3], [7.2, 5.3], [7.2, 4.2],
      [7, 3.2], [6.5, 2.3], [5.9, 1.5], [5, 0.9], [4.1, 0.5], [3.1, 0.3], [2.1, 0.1], [1, 0], [0, 0],
    ])),
    eyes: { x: 2.3, y: 5.8, width: 2.5, height: 3.4, color: INK, smile: 3.2 },
  },
  {
    id: "sprout",
    label: "Sprout",
    shades: shadesOf("green"),
    outline: round([
      [3.8, 13.9], [4.8, 13.4], [4.8, 12.3], [3.7, 12], [2.6, 12], [1.7, 11.5], [1.2, 10.4], [2.1, 9.8],
      [3.2, 9.6], [4.2, 9.1], [5.2, 8.4], [6, 7.5], [6.6, 6.6], [6.8, 5.4], [6.9, 4.2], [6.7, 3.1],
      [6.2, 2.1], [5.3, 1.3], [4.3, 0.7], [3.2, 0.3], [2.1, 0.1], [0.9, 0], [-0.3, 0], [-1.5, 0.1],
      [-2.5, 0.2], [-3.7, 0.5], [-4.8, 0.9], [-5.7, 1.6], [-6.5, 2.5], [-6.8, 3.6], [-6.9, 4.8], [-6.7, 6],
      [-6.4, 7], [-5.7, 8], [-4.8, 8.7], [-3.8, 9.3], [-2.6, 9.7], [-1.6, 10], [-1, 10.8], [-1.9, 11.4],
      [-3, 11.3], [-3.5, 12.1], [-2.7, 12.7], [-1.6, 12.7], [-0.5, 12.3], [0.6, 12.7], [1.6, 13.3],
      [2.6, 13.8],
    ]),
    eyes: { x: 2.3, y: 5.3, width: 2.5, height: 3.4, color: INK, smile: 2.7 },
  },
  {
    id: "bunny",
    label: "Bunny",
    shades: shadesOf("white"),
    outline: round([
      [-3.6, 13.9], [-2.5, 13.6], [-2, 12.6], [-1.9, 11.5], [-1.8, 10.4], [-1.2, 9.5], [0, 9.3], [1.1, 9.6],
      [1.7, 10.5], [2.2, 11.5], [2.9, 12.4], [3.9, 13], [5, 13.4], [6.1, 13.2], [7, 12.6], [6.9, 11.5],
      [6, 10.8], [5, 10.6], [4.3, 9.7], [4.4, 8.7], [5.1, 7.7], [5.7, 6.8], [6.2, 5.7], [6.4, 4.6],
      [6.4, 3.5], [6.1, 2.3], [5.4, 1.5], [4.5, 0.8], [3.4, 0.4], [2.2, 0.1], [1.2, 0], [0, 0], [-1.2, 0],
      [-2.3, 0.1], [-3.4, 0.4], [-4.5, 0.8], [-5.4, 1.5], [-6.1, 2.3], [-6.4, 3.5], [-6.4, 4.7], [-6.2, 5.7],
      [-5.7, 6.8], [-5.1, 7.7], [-4.5, 8.7], [-4.5, 9.8], [-4.6, 11], [-4.7, 12.1], [-4.5, 13.2],
    ]),
    eyes: { x: 2.3, y: 5.1, width: 2.5, height: 3.4, color: INK, smile: 2.5 },
  },
]
