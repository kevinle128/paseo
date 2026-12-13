// Ported from t3code (MIT), scripts/scenarios/epub-narration-reports-playback-error.e2e.ts @ 5769aab5. See ../../../src/file-panels/preview/LICENSE.t3code
import JSZip from "jszip";

const MIB = 1024 * 1024;

const CONTAINER = '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>';

/**
 * A book with one narrated chapter. The audio part is a 10 s 8 kHz mono silent WAV, or, with
 * `audio: "undecodable"`, 64 bytes of 0xff under the same name and type, so the browser rejects the
 * real `play()` call.
 */
export async function readAlongBook(
  options: { audio?: "valid" | "undecodable" } = {},
): Promise<Uint8Array> {
  const sampleRate = 8_000;
  const wav = Buffer.alloc(44 + sampleRate * 2 * 10);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  const audio = options.audio === "undecodable" ? Buffer.alloc(64, 0xff) : wav;

  return new JSZip()
    .file("META-INF/container.xml", CONTAINER)
    .file(
      "book.opf",
      `<package><manifest>
        <item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml" media-overlay="read"/>
        <item id="read" href="read.smil" media-type="application/smil+xml"/>
        <item id="audio" href="audio.wav" media-type="audio/wav"/>
      </manifest><spine><itemref idref="chapter"/></spine></package>`,
    )
    .file("chapter.xhtml", '<html><body><p id="opening">The first passage.</p></body></html>')
    .file(
      "read.smil",
      `<smil xmlns="http://www.w3.org/ns/SMIL"><body>
        <par><text src="chapter.xhtml#opening"/><audio src="audio.wav" clipEnd="10s"/></par>
      </body></smil>`,
    )
    .file("audio.wav", audio)
    .generateAsync({ type: "uint8array" });
}

function chapters(firstLine: string): JSZip {
  const nav = `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="one.xhtml">Opening</a></li><li><a href="two.xhtml">Middle</a></li><li><a href="three.xhtml">End</a></li></ol></nav></body></html>`;
  return new JSZip()
    .file("META-INF/container.xml", CONTAINER)
    .file(
      "book.opf",
      `<package><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/><item id="two" href="two.xhtml" media-type="application/xhtml+xml"/><item id="three" href="three.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/><itemref idref="two"/><itemref idref="three"/></spine></package>`,
    )
    .file("nav.xhtml", nav)
    .file(
      "one.xhtml",
      `<html><body><p>${firstLine}</p><a href="https://example.com/epub-link">Site</a></body></html>`,
    )
    .file("two.xhtml", "<html><body><p>Chapter two text</p></body></html>")
    .file("three.xhtml", "<html><body><p>Chapter three text</p></body></html>");
}

/** Three chapters with a contents page; chapter one holds `firstLine` and an external link. */
export async function threeChapterBook(firstLine = "Chapter one text"): Promise<Uint8Array> {
  return chapters(firstLine).generateAsync({ type: "uint8array" });
}

/**
 * The same book plus seven 7.5 MiB parts of zeros that no manifest names, about 52.5 MiB in all.
 * Each part is under the limit of one part and holds no `<` byte, so the archive reads it as
 * auxiliary; the expanded total passes 50 MiB and stops the archive.
 */
export async function oversizedBook(): Promise<Uint8Array> {
  const archive = chapters("Chapter one text");
  for (let index = 1; index <= 7; index += 1) {
    archive.file(`OEBPS/padding-${index}.bin`, new Uint8Array(7.5 * MIB));
  }
  return archive.generateAsync({ type: "uint8array", compression: "STORE" });
}
