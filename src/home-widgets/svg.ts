import { bucket, columnPath, fitColumns, layoutColumns, sample } from "@shared/arches";
import { postPicture, postPicturePaths } from "@shared/pictures";

/** Android widgets take pictures as SVG text. These draw the same arches as the app. */

const sheet = (width: number, height: number, body: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body}</svg>`;

/** Columns over time. From `inkFrom` on they are full ink; the ones before stay pale. */
export function columnsSvg(values: readonly number[], { width, height, ink, pale, inkFrom, running = false }: { width: number; height: number; ink: string; pale: string; inkFrom?: number; running?: boolean }): string {
  const { columns, size } = (running ? sample : bucket)(values, Math.min(28, fitColumns(width)));
  const first = inkFrom === undefined ? columns.length - 1 : Math.floor((inkFrom + (columns.length * size - values.length)) / size);
  return sheet(width, height, layoutColumns(columns, width, height).map(({ d, index }) => `<path d="${d}" fill="${index >= first ? ink : pale}"/>`).join(""));
}

/** One column per network on every day, tallest colour behind, so a day reads as one stack. */
export function stackSvg(series: readonly { values: readonly number[]; color: string }[], { width, height }: { width: number; height: number }): string {
  const count = Math.max(0, ...series.map((entry) => entry.values.length));
  if (count === 0) return sheet(width, height, "");
  const gap = 6;
  const slot = (width - gap * (count - 1)) / count;
  const totals = Array.from({ length: count }, (_, index) => series.reduce((sum, entry) => sum + (entry.values[index] ?? 0), 0));
  const top = Math.max(1, ...totals);
  const body = totals.map((total, index) => {
    let filled = total;
    return series.map((entry) => {
      const value = entry.values[index] ?? 0;
      const piece = value > 0 ? `<path d="${columnPath(index * (slot + gap), slot, (filled / top) * height, height)}" fill="${entry.color}"/>` : "";
      filled -= value;
      return piece;
    }).join("");
  });
  return sheet(width, height, body.join(""));
}

/** A bar with a round end, on a pale track. `pace` marks where today should be. */
export function barSvg({ width, height, share, ink, track, pace, mark, ground }: { width: number; height: number; share: number; ink: string; track: string; pace?: number; mark?: string; ground?: string }): string {
  const r = height / 2;
  const filled = Math.max(share > 0 ? height : 0, Math.min(1, share) * width);
  const tick = pace !== undefined && pace > 0 && pace < 1 && mark && ground ? `<rect x="${pace * width - 2.5}" width="5" height="${height}" fill="${ground}"/><rect x="${pace * width - 1}" width="2" height="${height}" fill="${mark}"/>` : "";
  return sheet(width, height, `<rect width="${width}" height="${height}" rx="${r}" fill="${track}"/><rect width="${filled}" height="${height}" rx="${r}" fill="${ink}"/>${tick}`);
}

/** A post's picture in an arch: its thumbnail when there is one, else the arches made from its id. */
export function postSvg({ id, picture, width, height }: { id: string; picture: string | null; width: number; height: number }): string {
  const clip = `<defs><clipPath id="arch"><path d="${columnPath(0, width, height, height)}"/></clipPath></defs>`;
  if (picture) return sheet(width, height, `${clip}<g clip-path="url(#arch)"><image width="${width}" height="${height}" preserveAspectRatio="xMidYMid slice" xlink:href="${picture}" xmlns:xlink="http://www.w3.org/1999/xlink"/></g>`);
  // The drawing is 90 by 120 and stands on the bottom edge, filling the width.
  const scale = Math.max(width / 90, height / 120);
  const art = postPicturePaths(id).map((path) => `<path d="${path.d}" fill="${path.fill}" fill-opacity="${path.opacity ?? 1}"/>`).join("");
  return sheet(width, height, `${clip}<g clip-path="url(#arch)"><rect width="${width}" height="${height}" fill="${postPicture(id).back}"/><g transform="translate(${(width - 90 * scale) / 2} ${height - 120 * scale}) scale(${scale})">${art}</g></g>`);
}
