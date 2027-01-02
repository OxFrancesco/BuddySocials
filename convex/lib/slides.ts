"use node";

import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Resvg } from "@resvg/resvg-js";
import { encode } from "jpeg-js";
import { SLIDE_SIZE } from "../../shared/agent";

/**
 * Puts the words on a slide. An agent uploads the picture without any text, and the words are drawn here,
 * so they are always spelled as written. Networks want JPEG, so that is what comes out.
 */

const FONT_URL = "https://cdn.jsdelivr.net/npm/@expo-google-fonts/inter@0.4.2/700Bold/Inter_700Bold.ttf";
const FONT_FAMILY = "Inter";
const MARGIN = 84;
const MAX_LINES = 7;

let font: Promise<string> | null = null;

/** Downloads the font once per running server. */
function fontFile(): Promise<string> {
  font ??= (async () => {
    const response = await fetch(FONT_URL, { signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error(`Font download failed: ${response.status}`);
    const path = join(tmpdir(), "buddysocials-inter-700.ttf");
    await writeFile(path, new Uint8Array(await response.arrayBuffer()));
    return path;
  })();
  font.catch(() => (font = null));
  return font;
}

const escape = (text: string) => text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);

/** The font has no emoji, and a missing one prints as an empty box. */
export const withoutEmoji = (text: string) => text.replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, "").replace(/\s+/g, " ").trim();

/** Rough width of one letter in Inter Bold, as a share of the text size. Errs wide, so lines never run off the slide. */
function letterWidth(letter: string): number {
  if (/[ilI.,:;'|!]/.test(letter)) return 0.33;
  if (/[mwMW@%]/.test(letter)) return 0.95;
  if (/[A-Z\d]/.test(letter)) return 0.72;
  if (letter === " ") return 0.28;
  return letter.charCodeAt(0) > 0x2e80 ? 1.05 : 0.62;
}

export const textWidth = (text: string, size: number) => [...text].reduce((sum, letter) => sum + letterWidth(letter), 0) * size;

/** Breaks text into lines that fit, or null when one word is too long for the size. */
function wrap(text: string, size: number, width: number): string[] | null {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    if (textWidth(word, size) > width) return null;
    const next = line ? `${line} ${word}` : word;
    if (textWidth(next, size) <= width) line = next;
    else {
      lines.push(line);
      line = word;
    }
  }
  return line ? [...lines, line] : lines;
}

/** The largest size, from 92 down to 44, at which the text fits on a slide, or null when it is too long. */
export function layout(text: string): { size: number; lines: string[] } | null {
  const width = SLIDE_SIZE.width - MARGIN * 2;
  const words = withoutEmoji(text);
  if (!words) return null;
  for (let size = 92; size >= 44; size -= 4) {
    const lines = wrap(words, size, width);
    if (lines !== null && lines.length <= MAX_LINES && lines.length * size * 1.16 <= SLIDE_SIZE.height * 0.5) return { size, lines };
  }
  return null;
}

export async function drawSlide(text: string, picture: { base64: string; mimeType: string }): Promise<Uint8Array<ArrayBuffer>> {
  const { width, height } = SLIDE_SIZE;
  const fitted = layout(text);
  if (fitted === null) throw new Error("That text doesn't fit on a slide. Use about 14 words.");
  const { size, lines } = fitted;
  const step = size * 1.16;
  const block = lines.length * step;
  const top = height - MARGIN - block;
  const rows = lines.map((line, index) => `<text x="${MARGIN}" y="${top + step * index + size * 0.92}">${escape(line)}</text>`).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${width}" height="${height}">
<defs><linearGradient id="shade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0"/><stop offset="0.45" stop-color="#000" stop-opacity="0.62"/><stop offset="1" stop-color="#000" stop-opacity="0.86"/></linearGradient></defs>
<rect width="${width}" height="${height}" fill="#111"/>
<image width="${width}" height="${height}" preserveAspectRatio="xMidYMid slice" xlink:href="data:${picture.mimeType};base64,${picture.base64}"/>
<rect y="${Math.max(0, top - 260)}" width="${width}" height="${height - Math.max(0, top - 260)}" fill="url(#shade)"/>
<g font-family="${FONT_FAMILY}" font-weight="700" font-size="${size}" letter-spacing="${-size * 0.02}" fill="#fff">${rows}</g></svg>`;
  const image = new Resvg(svg, { font: { fontFiles: [await fontFile()], loadSystemFonts: false, defaultFontFamily: FONT_FAMILY } }).render();
  const jpeg = encode({ data: image.pixels, width: image.width, height: image.height }, 88).data;
  const bytes = new Uint8Array(jpeg.byteLength);
  bytes.set(jpeg);
  return bytes;
}
