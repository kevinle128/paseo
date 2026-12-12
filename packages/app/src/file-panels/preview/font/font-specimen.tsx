import type { FontSpecimenProps } from "./font-document";

/** iOS and Android have no FontFace and no iframe; the panel offers Download, which opens the share sheet. */
export const FONT_SPECIMEN_SUPPORTED = false;

export function FontSpecimen(_props: FontSpecimenProps): null {
  return null;
}
