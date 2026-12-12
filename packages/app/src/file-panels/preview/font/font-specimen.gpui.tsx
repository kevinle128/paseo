import type { FontSpecimenProps } from "./font-document";

/** GPUI has no FontFace and no iframe; the panel offers Download, which opens a Save dialog. */
export const FONT_SPECIMEN_SUPPORTED = false;

export function FontSpecimen(_props: FontSpecimenProps): null {
  return null;
}
