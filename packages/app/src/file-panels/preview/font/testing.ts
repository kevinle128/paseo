/** KaTeX fonts (MIT, installed with the app); a real TrueType, WOFF and WOFF2 file. */
export const KATEX_FONT_FILES = {
  ttf: "katex/dist/fonts/KaTeX_Main-Regular.ttf",
  woff: "katex/dist/fonts/KaTeX_Main-Regular.woff",
  woff2: "katex/dist/fonts/KaTeX_Main-Regular.woff2",
} as const;

/** Bytes no font sanitizer accepts. */
export const DAMAGED_FONT_BYTES: Uint8Array = new Uint8Array(16);

/** `font` followed by zero bytes up to `length`; still a valid font (checked in the browser test). */
export function padFont(font: Uint8Array, length: number): Uint8Array {
  if (length < font.byteLength) throw new Error("the length is shorter than the font");
  const padded = new Uint8Array(length);
  padded.set(font);
  return padded;
}
