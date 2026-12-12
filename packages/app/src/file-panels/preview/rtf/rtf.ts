// Ported from t3code (MIT), apps/web/src/components/files/extendedDocumentPreview.ts (openRtf) @ 5769aab5. See ../LICENSE.t3code

// The parser reads the whole input as Latin-1 code units, so offsets stay byte offsets for `\bin`
// data and multibyte code pages. Every text run passes `escape` before it joins the HTML, and the
// output holds only `p`, `br`, `strong`, `em`, `u`, `s`, `sup`, `sub` and `hr`: never a link, an
// image or an attribute taken from the file.
import { escape } from "../document/html-escape";
import type { PagedDocument } from "../document/paged-document";
import { PreviewError } from "../preview-failure";

// Characters RTF writes as control symbols (`\~`) and control words (`\emspace`).
const RTF_CHARACTERS = new Map([
  ["~", "\u{00a0}"],
  ["_", "\u{2011}"],
  ["-", "\u{00ad}"],
  ["tab", "\t"],
  ["endash", "\u{2013}"],
  // Preserve the RTF document's punctuation.
  ["emdash", "\u{2014}"],
  ["bullet", "\u{2022}"],
  ["lquote", "\u{2018}"],
  ["rquote", "\u{2019}"],
  ["ldblquote", "\u{201c}"],
  ["rdblquote", "\u{201d}"],
  ["enspace", "\u{2002}"],
  ["emspace", "\u{2003}"],
  ["qmspace", "\u{2005}"],
  ["zwbo", "\u{200b}"],
  ["zwnbo", "\u{2060}"],
  ["zwnj", "\u{200c}"],
  ["zwj", "\u{200d}"],
  ["ltrmark", "\u{200e}"],
  ["rtlmark", "\u{200f}"],
]);

const RTF_UNDERLINE_WORD =
  /^(?:ul|uld|uldash|uldashd|uldashdd|uldb|ulhair|ulhwave|ulldash|ulth|ulthd|ulthdash|ulthdashd|ulthdashdd|ulthldash|ululdbwave|ulw|ulwave)$/;

const RTF_MAC_CYRILLIC = "x-mac-cyrillic";

// Code page decoders set ignoreBOM: each decode reads a text fragment that can begin with a
// literal U+FEFF.
const rtfCodePageLabel = (codePage: number) =>
  (
    ({
      0: "windows-1252",
      866: "ibm866",
      65001: "utf-8",
      932: "shift_jis",
      936: "gbk",
      949: "euc-kr",
      950: "big5",
      874: "windows-874",
      10000: "macintosh",
      10007: RTF_MAC_CYRILLIC,
      54936: "gb18030",
    }) as Record<number, string>
  )[codePage] ?? `windows-${codePage}`;

// The scanner is one state machine over shared state, kept in one function as ported so that its
// output stays identical to the reference parser.
// oxlint-disable-next-line complexity -- one RTF state machine; splitting it would change its shared state.
export function openRtf(bytes: ArrayBuffer): PagedDocument {
  // Keep byte offsets intact for binary destinations and multibyte code pages.
  const input = new Uint8Array(bytes);
  let source = "";
  for (let offset = 0; offset < input.length; offset += 8192)
    source += String.fromCharCode(...input.subarray(offset, offset + 8192));
  if (!source.startsWith("{\\rtf")) throw new PreviewError("rtfInvalid");
  let state = {
    skip: false,
    nestedTableProperties: false,
    deleted: false,
    hiddenText: false,
    inTable: false,
    pageBreakBefore: false,
    bold: false,
    italic: false,
    underline: false,
    strike: false,
    script: null as "sup" | "sub" | null,
    uc: 1,
    font: 0,
    fontTable: false,
    fontFile: false,
    decoder: new TextDecoder("windows-1252"),
  };
  // A font's \cpg, else its \fcharset, encodes the bytes written in that font. A \cpg inside
  // \fontfile encodes the font's file name instead.
  const fonts = new Map<number, TextDecoder>();
  let defaultFont = 0;
  const stack: (typeof state)[] = [];
  let html = "";
  const pages: { title: undefined; html: string }[] = [];
  let completedLength = 0;
  // Footnotes follow the page text, as in ODT previews; noteDepth marks the open footnote group.
  let notes = "";
  let noteCount = 0;
  let noteDepth: number | undefined;
  let noteParent = "";
  const finishPage = () => {
    if (pages.length >= 500) throw new PreviewError("rtfTooManyPages");
    pages.push({
      title: undefined,
      html: `<p data-rtf-whitespace>${html}</p>${notes && `<hr>${notes}`}`,
    });
    completedLength += html.length;
    html = notes = "";
    nestedRowEnd = -1;
  };
  let nestedRowEnd = -1;
  let run = "";
  let fallback = 0;
  // \pagebb lasts until \pard or the end of its group, so a paragraph that still has it when its
  // first output arrives starts a page.
  let paragraphStarted = false;
  const startParagraph = () => {
    if (paragraphStarted || noteDepth !== undefined) return;
    paragraphStarted = true;
    if (html && state.pageBreakBefore) finishPage();
  };
  const endParagraph = () => {
    if (noteDepth === undefined) paragraphStarted = false;
  };
  const hidden = () => state.skip || state.deleted || state.hiddenText;
  // A table cell's lines share its column, so the row stays on one line.
  const lineBreak = () => (state.inTable ? " " : "<br>");
  const encoded = new Uint8Array(bytes.byteLength);
  let encodedLength = 0;
  const decodeBytes = () => {
    if (!encodedLength) return;
    const decoder = fonts.get(state.font) ?? state.decoder;
    const text = decoder.decode(encoded.subarray(0, encodedLength));
    // Microsoft CP10007 and the browser's Mac Cyrillic decoder differ at three byte values.
    run += escape(
      decoder.encoding === RTF_MAC_CYRILLIC
        ? text.replaceAll("Ґ", "¢").replaceAll("ґ", "∂").replaceAll("€", "¤")
        : text,
    );
    encodedLength = 0;
  };
  const flush = () => {
    decodeBytes();
    if (completedLength + html.length + run.length > 8 * 1024 * 1024)
      throw new PreviewError("rtfTooMuchContent");
    if (!run) return;
    let span = run;
    if (state.bold) span = `<strong>${span}</strong>`;
    if (state.italic) span = `<em>${span}</em>`;
    if (state.underline) span = `<u>${span}</u>`;
    if (state.strike) span = `<s>${span}</s>`;
    if (state.script) span = `<${state.script}>${span}</${state.script}>`;
    html += span;
    run = "";
  };
  const emit = (value: string, skip = hidden()) => {
    if (fallback > 0) {
      fallback--;
      return;
    }
    if (skip) return;
    startParagraph();
    decodeBytes();
    run += escape(value);
    if (completedLength + html.length + run.length > 8 * 1024 * 1024)
      throw new PreviewError("rtfTooMuchContent");
  };
  const emitByte = (value: number) => {
    if (fallback > 0) fallback--;
    else if (!hidden()) {
      startParagraph();
      encoded[encodedLength++] = value;
    }
  };
  const nestedTablePropertiesHeader = /[\r\n]*\\\*[\r\n]*\\nesttableprops(?![A-Za-z])/y;
  const keptOptionalDestination = /\*[\r\n]*\\(?:shpinst|footnote)(?![A-Za-z])/y;
  // \upr pairs an ANSI group with a {\*\ud} Unicode group; find where the Unicode text starts.
  const rtfToken = /[{}]|\\(?:bin(\d+) ?|[^])/g;
  const unicodeHeader = /[\r\n]*\{[\r\n]*\\\*[\r\n]*\\ud(?![A-Za-z]|-?\d) ?/y;
  const unicodeBody = (start: number) => {
    let depth = 0;
    rtfToken.lastIndex = start;
    for (let token; (token = rtfToken.exec(source)) && (depth || token[0] === "{"); ) {
      if (token[0] === "{") depth++;
      else if (token[1]) rtfToken.lastIndex += Number(token[1]);
      else if (token[0] === "}" && !--depth) {
        unicodeHeader.lastIndex = rtfToken.lastIndex;
        return unicodeHeader.test(source) ? unicodeHeader.lastIndex : undefined;
      }
    }
  };
  const enterGroup = () => {
    if (stack.length > 100) throw new PreviewError("rtfTooDeep");
    stack.push({ ...state });
  };
  for (let i = 0; i < source.length; ) {
    const char = source[i++];
    if (char === "{") {
      flush();
      fallback = 0;
      enterGroup();
      // Only this destination's own row marker can render while its contents are skipped.
      nestedTablePropertiesHeader.lastIndex = i;
      state.nestedTableProperties = !state.skip && nestedTablePropertiesHeader.test(source);
    } else if (char === "}") {
      flush();
      fallback = 0;
      if (noteDepth === stack.length) {
        notes += `<p data-rtf-whitespace>${html}</p>`;
        completedLength += html.length;
        html = noteParent;
        noteDepth = undefined;
      }
      const parent = stack.pop();
      if (!parent) throw new PreviewError("rtfDamaged");
      state = parent;
    } else if (char === "\\") {
      const next = source[i];
      if (next === "'") {
        const hex = source.slice(i + 1, i + 3);
        if (!/^[\da-f]{2}$/i.test(hex)) throw new PreviewError("rtfByteEscape");
        i += 3;
        emitByte(Number.parseInt(hex, 16));
        continue;
      }
      // \u, \uc and skipped fallbacks change no formatting, so a character written as two \u
      // words stays in one run.
      if (fallback === 0 && !/^uc?-?\d/.test(source.slice(i, i + 4))) flush();
      if (next === "\\" || next === "{" || next === "}") {
        i++;
        emit(next);
        continue;
      }
      if (next === "*") {
        // Shape instructions are an optional destination, but a text box keeps its text there.
        keptOptionalDestination.lastIndex = i;
        if (!keptOptionalDestination.test(source)) state.skip = true;
        i++;
        continue;
      }
      const match = /^([a-z]+)(-?\d+)? ?/i.exec(source.slice(i));
      if (!match) {
        const character = RTF_CHARACTERS.get(next ?? "");
        if (character) emit(character);
        // A backslash before a line break is \par; TextEdit ends paragraphs this way.
        else if (next === "\n" || next === "\r") {
          // oxlint-disable-next-line max-depth -- part of the ported scanner loop.
          if (fallback > 0) fallback--;
          else if (!hidden()) {
            startParagraph();
            html += lineBreak();
            endParagraph();
          }
        }
        i++;
        continue;
      }
      i += match[0].length;
      const word = match[1] ?? "";
      const arg = match[2] === undefined ? 1 : Number(match[2]);
      if (word === "bin") {
        if (!Number.isSafeInteger(arg) || arg < 0 || arg > source.length - i)
          throw new PreviewError("rtfBinaryData");
        i += arg;
      }
      if (fallback > 0) {
        fallback--;
        continue;
      }
      if (word === "fonttbl") {
        state.fontTable = true;
        state.skip = true;
      } else if (word === "deff") state.font = defaultFont = arg;
      else if (word === "f") state.font = arg;
      else if (word === "fcharset" && state.fontTable) {
        const label = (
          {
            0: "windows-1252",
            77: "macintosh",
            89: RTF_MAC_CYRILLIC,
            128: "shift_jis",
            129: "euc-kr",
            134: "gbk",
            136: "big5",
            161: "windows-1253",
            162: "windows-1254",
            163: "windows-1258",
            177: "windows-1255",
            178: "windows-1256",
            186: "windows-1257",
            204: "windows-1251",
            222: "windows-874",
            238: "windows-1250",
            255: "ibm866",
          } as Record<number, string>
        )[arg];
        if (label) fonts.set(state.font, new TextDecoder(label, { ignoreBOM: true }));
        else if (arg === 1) fonts.delete(state.font);
      } else if (word === "fontfile") state.fontFile = true;
      else if (word === "upr") {
        const body = unicodeBody(i);
        // Skip the ANSI group and enter the Unicode group as if its header were read.
        if (body !== undefined) {
          enterGroup();
          i = body;
        }
      } else if (word === "cpg" && state.fontTable && !state.fontFile) {
        try {
          fonts.set(state.font, new TextDecoder(rtfCodePageLabel(arg), { ignoreBOM: true }));
        } catch {
          // An unknown font code page leaves the font on its \fcharset.
        }
      } else if (
        [
          "colortbl",
          "stylesheet",
          "info",
          "pict",
          "object",
          "fldinst",
          // Shape properties, and the drawing that repeats a shape for older readers.
          "sp",
          "shprslt",
          "nonesttables",
          "header",
          "headerl",
          "headerr",
          "headerf",
          "footer",
          "footerl",
          "footerr",
          "footerf",
          "filetbl",
          "datastore",
          "themedata",
        ].includes(word)
      )
        state.skip = true;
      else if (word === "mac") state.decoder = new TextDecoder("macintosh");
      else if (word === "ansicpg") {
        try {
          state.decoder = new TextDecoder(rtfCodePageLabel(arg), { ignoreBOM: true });
        } catch {
          throw new PreviewError("rtfCodePage");
        }
      } else if (word === "b") state.bold = arg !== 0;
      else if (word === "i") state.italic = arg !== 0;
      else if (RTF_UNDERLINE_WORD.test(word)) state.underline = arg !== 0;
      else if (word === "ulnone") state.underline = false;
      else if (word === "strike" || word === "striked") state.strike = arg !== 0;
      else if (word === "super") state.script = "sup";
      else if (word === "sub") state.script = "sub";
      else if (word === "nosupersub") state.script = null;
      // \up and \dn raise or lower by half-points; LibreOffice writes them for x² and H₂O.
      else if (word === "up" || word === "dn")
        // oxlint-disable-next-line no-nested-ternary -- three outcomes of one assignment, as ported.
        state.script = arg === 0 ? null : word === "up" ? "sup" : "sub";
      else if (word === "deleted") state.deleted = arg !== 0;
      else if (word === "v") state.hiddenText = arg !== 0;
      // \intbl is a paragraph property, so it lasts until \pard resets the paragraph.
      else if (word === "intbl" || word === "pard") {
        state.inTable = word === "intbl";
        if (word === "pard") state.pageBreakBefore = false;
      } else if (word === "plain")
        state = {
          ...state,
          deleted: false,
          hiddenText: false,
          bold: false,
          italic: false,
          underline: false,
          strike: false,
          script: null,
          font: defaultFont,
        };
      else if (word === "uc") state.uc = Math.max(0, arg);
      else if (word === "u") {
        fallback = 0;
        // TextEdit writes a soft line break as U+2028, where Chromium does not break the line.
        if (arg !== 0x2028) emit(String.fromCharCode(arg < 0 ? arg + 65536 : arg));
        else if (!hidden()) {
          flush();
          startParagraph();
          html += lineBreak();
        }
        fallback = state.uc;
      } else if (word === "footnote") {
        if (hidden() || noteDepth !== undefined) state.skip = true;
        else {
          [noteDepth, noteParent, html] = [stack.length, html, ""];
          state.inTable = false;
        }
      } else if (word === "chftn" && !hidden()) {
        startParagraph();
        html += `<sup>${noteDepth === undefined ? ++noteCount : noteCount}</sup>`;
      } else if (!hidden() && word === "page" && noteDepth === undefined) finishPage();
      // \pagebb starts the paragraph on a new page when its first output arrives, so a group that
      // closes first leaves the page alone; inside a footnote html holds the note, not the page.
      else if (word === "pagebb" && noteDepth === undefined) {
        state.pageBreakBefore = arg !== 0;
      } else if (word === "cell" || word === "nestcell") emit("\t", state.skip);
      else if (word === "nestrow" && (!state.skip || state.nestedTableProperties)) {
        html += "<br>";
        nestedRowEnd = html.length;
      } else if (!state.skip && word === "row") {
        // A cell holding only a nested table ends after the nested row's break; skip its empty line.
        if (nestedRowEnd >= 0 && /^\t*$/.test(html.slice(nestedRowEnd)))
          html = html.slice(0, nestedRowEnd);
        else html += "<br>";
        nestedRowEnd = -1;
        endParagraph();
      } else if (!hidden() && (word === "par" || word === "line")) {
        startParagraph();
        html += lineBreak();
        if (word === "par") endParagraph();
      }
      // Writers usually end the paragraph before these breaks; a second break would add a blank line.
      // A footnote has no page of its own, so its \page is one of these breaks.
      else if (!hidden() && (word === "sect" || word === "column" || word === "page")) {
        if (html && !html.endsWith("<br>")) html += "<br>";
        endParagraph();
      } else {
        const character = RTF_CHARACTERS.get(word);
        if (character) emit(character);
      }
    } else if (char !== "\r" && char !== "\n" && char) emitByte(char.charCodeAt(0));
  }
  if (stack.length) throw new PreviewError("rtfDamaged");
  flush();
  if (html || notes || !pages.length) finishPage();
  return { type: "document", navigation: "page", pages };
}
