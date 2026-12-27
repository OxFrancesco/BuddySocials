/** Pictures made from a name or an id, for people and posts that have none. The same input always gives the same picture. */
const INKS = ["#2B6AAD", "#15804A", "#965F00", "#E6B062", "#79A8F2", "#5FC488"] as const;

function hash(text: string): number {
  let value = 7;
  for (const letter of text) value = (value * 31 + letter.codePointAt(0)!) >>> 0;
  return value;
}

/** Head and shoulders in two inks, the same drawing the website uses. On a 36 grid. */
export function facePicture(name: string) {
  const h = hash(name);
  const back = h % 6;
  const pick = (h >>> 3) % 5;
  return { back: INKS[back]!, body: INKS[pick === back ? 5 : pick]!, turn: ((h >>> 6) % 4) * 90, headY: 11 + (h % 3) };
}

/** Three arches for a post without a picture. On a 90 by 120 grid, standing on the bottom edge. */
export function postPicture(id: string) {
  const h = hash(`${id}art`);
  return { back: INKS[h % 6]!, left: INKS[(h + 2) % 6]!, right: INKS[(h + 4) % 6]!, top: 46 + (h % 20) };
}

/** The three arches as paths, so the app and the Android widgets draw the same thing. */
export function postPicturePaths(id: string): { d: string; fill: string; opacity?: number }[] {
  const art = postPicture(id);
  return [
    { d: "M0 120V84a20 20 0 0 1 40 0v36z", fill: art.left },
    { d: `M26 120V${art.top}a22 22 0 0 1 44 0V120z`, fill: "#FFFFFF", opacity: 0.82 },
    { d: "M58 120V92a18 18 0 0 1 36 0v28z", fill: art.right },
  ];
}
