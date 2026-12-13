// Ported from t3code (MIT), apps/web/src/components/files/FontViewer.tsx @ 5769aab5. See ../LICENSE.t3code
import type { ReactNode } from "react";

export interface FontSpecimenProps {
  readonly bytes: Uint8Array;
  /** The file name; the frame's accessible title. */
  readonly name: string;
  /** The Download button, shown in the failure state. */
  readonly download: ReactNode;
  /** Starts the preview again. The specimen offers it only after a decode timeout. */
  readonly onRetry?: () => void;
}

export const FONT_SPECIMEN_SIZES = [12, 16, 24, 40, 64] as const;

export function escapeHtml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/**
 * The input that is not escaped is safe by origin. `dataUrl` comes from `FileReader.readAsDataURL`
 * and holds only `data:`, a MIME type, `;base64,` and base64 characters, so it cannot close the
 * `'...'` string. The colours come from the active theme; a plugin theme's colours must match
 * `HexColorSchema` (`plugins/themes/index.ts`; `surface0` is its `background`), so they cannot
 * close the CSS rule. The frame has `sandbox=""`, which blocks script, and the CSP
 * (`default-src 'none'`) blocks every load except inline styles and `data:` fonts.
 */
export function fontSpecimenDocument(input: {
  readonly dataUrl: string;
  readonly colorScheme: "light" | "dark";
  readonly background: string;
  readonly foreground: string;
  readonly heading: string;
  readonly sample: string;
}): string {
  const heading = escapeHtml(input.heading);
  const sample = escapeHtml(input.sample);
  const lines = FONT_SPECIMEN_SIZES.map(
    (size) => `<p style="font-size:${size}px"><small>${size} px</small>${sample}</p>`,
  ).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; font-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><style>@font-face{font-family:preview;src:url('${input.dataUrl}')}html{color-scheme:${input.colorScheme};background:${input.background};color:${input.foreground}}body{margin:0;padding:32px;font-family:preview;overflow-wrap:anywhere}h1{font-size:40px;font-weight:normal}p{line-height:1.4}small{font:12px monospace;display:block;opacity:.6;margin-bottom:8px}</style></head><body><h1>${heading}</h1><p style="font-size:24px">ABCDEFGHIJKLMNOPQRSTUVWXYZ<br>abcdefghijklmnopqrstuvwxyz<br>0123456789 !?&amp;@#%(){}[]</p>${lines}</body></html>`;
}
