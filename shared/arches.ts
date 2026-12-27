/** Charts are columns with round tops, like the line of people. The app and the Android widgets share this geometry. */

export type Column = { d: string; index: number };

/** A column from the bottom edge up, with a round top. Never shorter than half a circle, so a small value still shows. */
export function columnPath(x: number, width: number, height: number, bottom: number): string {
  const r = width / 2;
  const straight = Math.max(0, height - r);
  return `M${round(x)} ${round(bottom)}v${round(-straight)}a${round(r)} ${round(r)} 0 0 1 ${round(width)} 0v${round(straight)}z`;
}

const round = (value: number) => Math.round(value * 100) / 100;

/** Adds neighbours together until every column is wide enough for a round top. The last column always ends on the last value. */
export function bucket(values: readonly number[], most: number): { columns: number[]; size: number } {
  const size = Math.max(1, Math.ceil(values.length / Math.max(1, most)));
  if (size === 1) return { columns: [...values], size };
  const columns: number[] = [];
  for (let end = values.length; end > 0; end -= size) columns.unshift(values.slice(Math.max(0, end - size), end).reduce((a, b) => a + b, 0));
  return { columns, size };
}

/** For running totals, adding neighbours together would lie: this keeps the last of each group. */
export function sample(values: readonly number[], most: number): { columns: number[]; size: number } {
  const size = Math.max(1, Math.ceil(values.length / Math.max(1, most)));
  if (size === 1) return { columns: [...values], size };
  const columns: number[] = [];
  for (let end = values.length; end > 0; end -= size) columns.unshift(values[end - 1]!);
  return { columns, size };
}

export function layoutColumns(columns: readonly number[], width: number, height: number, gap = width > 260 ? 4 : 3): Column[] {
  if (columns.length === 0 || width <= 0 || height <= 0) return [];
  const top = Math.max(1, ...columns);
  const each = (width - gap * (columns.length - 1)) / columns.length;
  return columns.map((value, index) => ({ index, d: columnPath(index * (each + gap), each, (Math.max(0, value) / top) * height, height) }));
}

/** How many columns fit when each needs 6 and the space after it 3. */
export const fitColumns = (width: number) => Math.max(1, Math.floor((width + 3) / 9));

export type StackLayer = { x: number; y: number; width: number; height: number; series: number };

/**
 * Several series on top of each other, one stack per point in time. Each stack is an arch of its full height, and the
 * layers inside it are plain rectangles cut to that arch, so a small layer keeps its real size.
 */
export function layoutStacks(series: readonly (readonly number[])[], width: number, height: number, gap: number): { arch: string; layers: StackLayer[] }[] {
  const count = Math.max(0, ...series.map((values) => values.length));
  if (count === 0 || width <= 0 || height <= 0) return [];
  const each = (width - gap * (count - 1)) / count;
  const totals = Array.from({ length: count }, (_, index) => series.reduce((sum, values) => sum + (values[index] ?? 0), 0));
  const top = Math.max(1, ...totals);
  return totals.map((total, index) => {
    const x = round(index * (each + gap));
    // Never shorter than its own round top, and the layers share that height in proportion.
    const tall = total > 0 ? Math.max(each / 2, (total / top) * height) : 0;
    let y = height - tall;
    const layers = series.flatMap((values, place) => {
      const part = total > 0 ? ((values[index] ?? 0) / total) * tall : 0;
      const layer = { x, y: round(y), width: round(each), height: round(part), series: place };
      y += part;
      return part > 0 ? [layer] : [];
    });
    return { arch: columnPath(x, each, tall, height), layers };
  });
}
