/** The mark: two eyes, on Android's 108dp icon canvas. They fit the 66dp circle every launcher keeps. */
export const CANVAS = 108;
export const EYES = {
  /** Centre of each white, and its radius. */
  whites: [38.5, 69.5],
  y: 54,
  white: 16,
  pupil: 8,
  /** Where the pupils rest, from the centre of their white. */
  rest: { x: 5, y: 3.5 },
} as const;
