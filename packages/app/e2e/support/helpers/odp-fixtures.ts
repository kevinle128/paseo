// Ported from t3code (MIT), apps/web/src/components/files/FilePreviewPanel.test.ts @ 5769aab5. See ../../../src/file-panels/preview/LICENSE.t3code
import JSZip from "jszip";

const MIB = 1024 * 1024;

const MIMETYPE = "application/vnd.oasis.opendocument.presentation";

const ODP_NS =
  'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:presentation="urn:oasis:names:tc:opendocument:xmlns:presentation:1.0"';

const textFrame = (words: string, attributes = "") =>
  `<draw:frame${attributes}><draw:text-box><text:p>${words}</text:p></draw:text-box></draw:frame>`;

const deckContent = (pages: string) =>
  `<office:document-content ${ODP_NS}><office:body><office:presentation>${pages}</office:presentation></office:body></office:document-content>`;

/** One slide per line, named "Slide <n>". Callers pass plain letters and spaces only. */
function slidesArchive(lines: string[]): JSZip {
  const pages = lines
    .map(
      (line, index) => `<draw:page draw:name="Slide ${index + 1}">${textFrame(line)}</draw:page>`,
    )
    .join("");
  return new JSZip()
    .file("mimetype", MIMETYPE, { compression: "STORE" })
    .file("content.xml", deckContent(pages));
}

export async function slidesOdp(lines: string[]): Promise<Uint8Array> {
  return slidesArchive(lines).generateAsync({ type: "uint8array" });
}

/** A slide with objects on layers hidden on screen and speaker notes, next to one visible object. */
export async function layeredOdp(): Promise<Uint8Array> {
  const layered = (layer: string, words: string) => textFrame(words, ` draw:layer="${layer}"`);
  const notes =
    "<presentation:notes><draw:frame><draw:text-box><text:p>Speaker only</text:p></draw:text-box></draw:frame></presentation:notes>";
  return new JSZip()
    .file("mimetype", MIMETYPE, { compression: "STORE" })
    .file(
      "styles.xml",
      `<office:document-styles ${ODP_NS}><office:styles/><office:master-styles><draw:layer-set><draw:layer draw:name="layout"/><draw:layer draw:name="Draft" draw:display="none"/><draw:layer draw:name="HandoutLayer" draw:display="printer"/></draw:layer-set></office:master-styles></office:document-styles>`,
    )
    .file(
      "content.xml",
      deckContent(
        `<draw:page draw:name="page1">${layered("layout", "Visible slide text")}${layered("Draft", "Draft note")}${layered("HandoutLayer", "Printed handout only")}${notes}</draw:page>`,
      ),
    )
    .generateAsync({ type: "uint8array" });
}

/** About 51 MiB, over the 50 MiB read cap; the expanded size is over the archive bound too. */
export async function oversizedOdp(): Promise<Uint8Array> {
  return slidesArchive(["Large"])
    .file("Pictures/pad.bin", new Uint8Array(51 * MIB))
    .generateAsync({ type: "uint8array", compression: "STORE" });
}
