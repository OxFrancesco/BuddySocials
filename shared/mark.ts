const BAYER4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

/** Canvas in dither cells: 108dp at 2dp per cell. */
export const GRID = 54;
/** Bars in cells: 6 wide, 2 apart, inside a 22x22 square centred on the canvas (44dp, fits the 66dp circle). */
const BAR_WIDTH = 6;
const BAR_GAP = 2;
const HEIGHTS = [9, 15, 22];
const MARK = BAR_WIDTH * 3 + BAR_GAP * 2;
const ORIGIN_X = Math.round((GRID - MARK) / 2);
const BASELINE = Math.round((GRID + MARK) / 2);

/** Lit cells of the mark, in cell coordinates. */
export function markCells(): [number, number][] {
  const cells: [number, number][] = [];
  HEIGHTS.forEach((height, bar) => {
    const x0 = ORIGIN_X + bar * (BAR_WIDTH + BAR_GAP);
    for (let row = 0; row < height; row++) {
      const y = BASELINE - height + row;
      // Top third solid, then thinning toward the baseline.
      const depth = row / Math.max(1, height - 1);
      const density = depth < 0.34 ? 1 : 1 - (depth - 0.34) * 1.05;
      for (let x = x0; x < x0 + BAR_WIDTH; x++) {
        if ((BAYER4[y % 4]![x % 4]! + 0.5) / 16 < density) cells.push([x, y]);
      }
    }
  });
  return cells;
}
