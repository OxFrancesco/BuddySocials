/**
 * Generates the app icon set and the website's icon from the eyes in shared/mark.ts.
 *
 * Android adaptive icon rules: a 108dp canvas, everything important inside the
 * 66dp safe circle, background as its own layer, and a monochrome layer for
 * themed icons (Android 13+). Run: bun scripts/icon.ts
 */
import { Resvg } from "@resvg/resvg-js";
import { join } from "node:path";
import { CANVAS, EYES } from "../shared/mark";

const CORAL = "#E8654F";
const INK = "#1D1C1A";
const WHITE = "#FFFFFF";
const root = join(import.meta.dir, "..");

const circles = (radius: number, dx = 0, dy = 0) =>
  EYES.whites.map((x) => `<circle cx="${x + dx}" cy="${EYES.y + dy}" r="${radius}"/>`).join("");
const pupils = circles(EYES.pupil, EYES.rest.x, EYES.rest.y);

/** `pupil: null` cuts the pupils out, for icons the launcher paints in one colour. */
function eyes(pupil: string | null) {
  if (pupil) return `<g fill="${WHITE}">${circles(EYES.white)}</g><g fill="${pupil}">${pupils}</g>`;
  return `<mask id="cut"><g fill="#fff">${circles(EYES.white)}</g><g fill="#000">${pupils}</g></mask><rect width="${CANVAS}" height="${CANVAS}" fill="${WHITE}" mask="url(#cut)"/>`;
}

function svg({ size, background, pupil = INK, scale = 1 }: { size: number; background: string | null; pupil?: string | null; scale?: number }) {
  const view = CANVAS / scale;
  const start = (CANVAS - view) / 2;
  const fill = background ? `<rect width="${CANVAS}" height="${CANVAS}" fill="${background}"/>` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${start} ${start} ${view} ${view}">${fill}${eyes(pupil)}</svg>`;
}

async function write(file: string, markup: string) {
  await Bun.write(join(root, file), new Resvg(markup).render().asPng());
  console.log(file);
}

// Adaptive layers: the foreground keeps the 108dp geometry, the background is plain coral (app.config).
await write("assets/android-icon-foreground.png", svg({ size: 1024, background: null }));
await write("assets/android-icon-monochrome.png", svg({ size: 1024, background: null, pupil: null }));
// Legacy, store and desktop icon: full square, eyes scaled up since no launcher mask crops it.
await write("assets/icon.png", svg({ size: 1024, background: CORAL, scale: 1.28 }));
await write("site/icon.png", svg({ size: 192, background: CORAL, scale: 1.28 }));
// Splash: nothing but the page's own background. Android can only put a splash picture in the middle of the screen, where the
// eyes would hang in the air, and without a picture it shows the app icon there. The eyes come up from the ground right after
// (src/ui/launch-screen.tsx).
await write("assets/splash-icon.png", `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"/>`);

// Preview sheet: circle, squircle and themed masks side by side, for checking crops.
const tile = 220;
const r = tile / 2;
const inner = (markup: string) => markup.replace(/^<svg/, `<svg x="0" y="0"`);
const clip = (id: string, shape: string) => `<clipPath id="${id}">${shape}</clipPath>`;
const app = inner(svg({ size: tile, background: CORAL }));
await write("e2e/artifacts/icon-preview.png", `<svg xmlns="http://www.w3.org/2000/svg" width="${tile * 3 + 80}" height="${tile + 40}">
  <rect width="100%" height="100%" fill="#1A1A1A"/>
  <defs>${clip("c", `<circle cx="${r}" cy="${r}" r="${r}"/>`)}${clip("s", `<rect width="${tile}" height="${tile}" rx="${tile * 0.28}"/>`)}</defs>
  <g transform="translate(20,20)" clip-path="url(#c)">${app}</g>
  <g transform="translate(${tile + 40},20)" clip-path="url(#s)">${app}</g>
  <g transform="translate(${tile * 2 + 60},20)" clip-path="url(#c)"><rect width="${tile}" height="${tile}" fill="#3E5A1E"/>${inner(svg({ size: tile, background: null, pupil: null }))}</g>
</svg>`);
