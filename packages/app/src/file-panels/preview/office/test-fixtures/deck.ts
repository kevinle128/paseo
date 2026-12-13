// A two-slide deck for the PowerPoint tests. Paseo test code.
import JSZip from "jszip";

const P = "http://schemas.openxmlformats.org/presentationml/2006/main";
const A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PR = "http://schemas.openxmlformats.org/package/2006/relationships";
const CT = "application/vnd.openxmlformats-officedocument.presentationml";

const GROUP = `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>`;

/** A dark filled box with one text run in Calibri (28 pt). */
function box(text: string) {
  return `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Box"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="457200" y="457200"/><a:ext cx="4572000" cy="1371600"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="000000"/></a:solidFill></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="2800"><a:latin typeface="Calibri"/></a:rPr><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;
}

const SVG_PICTURE = `<p:pic><p:nvPicPr><p:cNvPr id="4" name="Logo"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId9"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="5486400" y="457200"/><a:ext cx="1828800" cy="1828800"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;

const THEME = (fontScheme: boolean) =>
  `<a:theme xmlns:a="${A}" name="T"><a:themeElements><a:clrScheme name="c"><a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="1F497D"/></a:dk2><a:lt2><a:srgbClr val="EEECE1"/></a:lt2><a:accent1><a:srgbClr val="4F81BD"/></a:accent1><a:accent2><a:srgbClr val="C0504D"/></a:accent2><a:accent3><a:srgbClr val="9BBB59"/></a:accent3><a:accent4><a:srgbClr val="8064A2"/></a:accent4><a:accent5><a:srgbClr val="4BACC6"/></a:accent5><a:accent6><a:srgbClr val="F79646"/></a:accent6><a:hlink><a:srgbClr val="0000FF"/></a:hlink><a:folHlink><a:srgbClr val="800080"/></a:folHlink></a:clrScheme>${fontScheme ? `<a:fontScheme name="f"><a:majorFont><a:latin typeface="Calibri Light"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme>` : ""}<a:fmtScheme name="m"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;

/**
 * Slide 1: dark box "Paseo slide one" (or `firstText`), an SVG picture, speaker notes "Say hello first" (or `notes`).
 * Slide 2: hidden (`show="0"`), dark box with "漢字 こんにちは" (CJK fallback faces).
 * `fontScheme`: false leaves the theme without a font scheme.
 * `padding`: bytes of zeros put before the archive. JSZip and the zip directory check find the
 * archive from its end, so the file stays readable and only grows (used to pass the read cap while the expanded size stays small).
 * `filler`: bytes of zeros in a deflated `ppt/media/filler.bin` entry. The archive stays small while
 * its expanded entries grow (used to pass the expanded-size limit).
 */
export async function buildDeck({
  firstText = "Paseo slide one",
  notes = "Say hello first",
  padding = 0,
  filler = 0,
  fontScheme = true,
}: {
  firstText?: string;
  notes?: string;
  padding?: number;
  filler?: number;
  fontScheme?: boolean;
} = {}): Promise<Uint8Array> {
  const z = new JSZip();
  z.file(
    "[Content_Types].xml",
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="svg" ContentType="image/svg+xml"/><Override PartName="/ppt/presentation.xml" ContentType="${CT}.presentation.main+xml"/><Override PartName="/ppt/slides/slide1.xml" ContentType="${CT}.slide+xml"/><Override PartName="/ppt/slides/slide2.xml" ContentType="${CT}.slide+xml"/><Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="${CT}.slideLayout+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="${CT}.slideMaster+xml"/><Override PartName="/ppt/notesSlides/notesSlide1.xml" ContentType="${CT}.notesSlide+xml"/><Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/></Types>`,
  );
  z.file(
    "_rels/.rels",
    `<Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="ppt/presentation.xml"/></Relationships>`,
  );
  z.file(
    "ppt/presentation.xml",
    `<p:presentation xmlns:p="${P}" xmlns:a="${A}" xmlns:r="${R}"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId3"/></p:sldIdLst><p:sldSz cx="9144000" cy="5143500"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`,
  );
  z.file(
    "ppt/_rels/presentation.xml.rels",
    `<Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/slideMaster" Target="slideMasters/slideMaster1.xml"/><Relationship Id="rId2" Type="${R}/slide" Target="slides/slide1.xml"/><Relationship Id="rId3" Type="${R}/slide" Target="slides/slide2.xml"/><Relationship Id="rId4" Type="${R}/theme" Target="theme/theme1.xml"/></Relationships>`,
  );
  z.file(
    "ppt/slides/slide1.xml",
    `<p:sld xmlns:p="${P}" xmlns:a="${A}" xmlns:r="${R}"><p:cSld><p:spTree>${GROUP}${box(firstText)}${SVG_PICTURE}</p:spTree></p:cSld></p:sld>`,
  );
  z.file(
    "ppt/slides/_rels/slide1.xml.rels",
    `<Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="${R}/notesSlide" Target="../notesSlides/notesSlide1.xml"/><Relationship Id="rId9" Type="${R}/image" Target="../media/image1.svg"/></Relationships>`,
  );
  z.file(
    "ppt/media/image1.svg",
    `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#000"/></svg>`,
  );
  z.file(
    "ppt/notesSlides/notesSlide1.xml",
    `<p:notes xmlns:p="${P}" xmlns:a="${A}" xmlns:r="${R}"><p:cSld><p:spTree>${GROUP}<p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:p><a:r><a:t>${notes}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>`,
  );
  z.file(
    "ppt/slides/slide2.xml",
    `<p:sld xmlns:p="${P}" xmlns:a="${A}" xmlns:r="${R}" show="0"><p:cSld><p:spTree>${GROUP}${box("漢字 こんにちは")}</p:spTree></p:cSld></p:sld>`,
  );
  z.file(
    "ppt/slides/_rels/slide2.xml.rels",
    `<Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>`,
  );
  z.file(
    "ppt/slideLayouts/slideLayout1.xml",
    `<p:sldLayout xmlns:p="${P}" xmlns:a="${A}" xmlns:r="${R}"><p:cSld><p:spTree>${GROUP}</p:spTree></p:cSld></p:sldLayout>`,
  );
  z.file(
    "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
    `<Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>`,
  );
  z.file(
    "ppt/slideMasters/slideMaster1.xml",
    `<p:sldMaster xmlns:p="${P}" xmlns:a="${A}" xmlns:r="${R}"><p:cSld><p:spTree>${GROUP}</p:spTree></p:cSld><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`,
  );
  z.file(
    "ppt/slideMasters/_rels/slideMaster1.xml.rels",
    `<Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="${R}/theme" Target="../theme/theme1.xml"/></Relationships>`,
  );
  z.file("ppt/theme/theme1.xml", THEME(fontScheme));
  if (filler > 0)
    z.file("ppt/media/filler.bin", new Uint8Array(filler), { compression: "DEFLATE" });
  const archive = await z.generateAsync({ type: "uint8array" });
  if (padding === 0) return archive;
  const padded = new Uint8Array(padding + archive.length);
  padded.set(archive, padding);
  return padded;
}
