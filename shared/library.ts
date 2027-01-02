/** Pieces of content planned before they are posts: what the page at /content shows. Each one is a draft with a `piece` on it. */

export const STAGES = ["draft", "in_review", "ready", "released"] as const;
export type Stage = (typeof STAGES)[number];
export const STAGE_LABEL: Record<Stage, string> = { draft: "Draft", in_review: "In Review", ready: "Ready", released: "Released" };

export const PIECE_KINDS = ["video", "carousel", "plan", "short"] as const;
export type PieceKind = (typeof PIECE_KINDS)[number];

/** Asked before a piece is deleted, because more goes than the text. */
export const PIECE_LOSS = "This also deletes its notes and files from your content library.";

/** What a file is for. `text` beside it is a slide's headline or a download's label. */
export const FILE_ROLES = ["poster", "wide", "tall", "captions", "slide", "download", "note"] as const;
export type FileRole = (typeof FILE_ROLES)[number];
export type PieceFile = { name: string; role: FileRole; text: string };

/** Where the page serves a piece's files from, by name. Notes link to pictures with it. */
export const FILE_PATH = "/content/media/";
export const validFileName = (name: string) => /^[a-z0-9][a-z0-9_-]*\.[a-z0-9]+$/.test(name);
export const validSlug = (slug: string) => /^[a-z0-9-]+$/.test(slug);

export const MAX_NOTES = 200_000;
export const MAX_TITLE = 200;

export type Release = { where: string; date: string; url: string };

/** A piece as the page and the old library's catalog.json write it. */
export type CatalogPiece = {
  slug: string;
  title: string;
  kind: PieceKind;
  series: string;
  topic: string;
  stage: Stage;
  prompt: string;
  notes: string;
  postX: string;
  postLinkedin: string;
  poster?: string;
  wide?: string;
  tall?: string;
  captions?: string;
  slides: { src: string; headline: string }[];
  downloads: { src: string; label: string }[];
  releases: Release[];
};

/** The fields the page can change. */
export const EDITABLE = ["title", "series", "kind", "topic", "stage", "notes", "prompt", "postX", "postLinkedin"] as const;
export type Editable = (typeof EDITABLE)[number];

const nameOf = (src: string) => (src.startsWith(FILE_PATH) ? src.slice(FILE_PATH.length) : null);

/** Every file a catalog piece names, in order. Files its texts link to have the role "note". Throws on a link it can't follow. */
export function filesOf(piece: CatalogPiece): PieceFile[] {
  const files: PieceFile[] = [];
  const add = (src: string, role: FileRole, text = "") => {
    const name = nameOf(src);
    if (name === null || !validFileName(name)) throw new Error(`${piece.slug}: "${src}" isn't a file of the library.`);
    files.push({ name, role, text });
  };
  for (const role of ["poster", "wide", "tall", "captions"] as const) if (piece[role]) add(piece[role], role);
  for (const slide of piece.slides) add(slide.src, "slide", slide.headline);
  for (const download of piece.downloads) add(download.src, "download", download.label);
  const known = new Set(files.map((file) => file.name));
  for (const text of [piece.notes, piece.prompt, piece.postX, piece.postLinkedin]) {
    for (const [, name] of text.matchAll(/\/content\/media\/([a-z0-9][a-z0-9_-]*\.[a-z0-9]+)/g)) {
      if (known.has(name!)) continue;
      known.add(name!);
      files.push({ name: name!, role: "note", text: "" });
    }
  }
  return files;
}
