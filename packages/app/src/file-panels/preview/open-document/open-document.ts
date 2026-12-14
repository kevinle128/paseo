// Ported from t3code (MIT), apps/web/src/components/files/extendedDocumentPreview.ts (OpenDocument text, spreadsheet and presentation) @ 5769aab5. See ../LICENSE.t3code
/* oxlint-disable complexity, max-depth, no-nested-ternary, no-shadow -- the renderer stays line for line with its source, so its markup rules can be compared with it */
import type JSZip from "jszip";
import { archivePath, find, parseXml, repeat, text, type XmlNode } from "../document/document-xml";
import { escape } from "../document/html-escape";
import type { PagedDocument } from "../document/paged-document";
import { imageFits } from "../notebook/image-fit";
import { officeXmlDecoder } from "../office/office-archive";
import { isSignedNumberDisplay } from "../office/sheet-cells";
import { isPreviewError, PreviewError } from "../preview-failure";

// The renderer builds HTML only from fixed tags and escaped text. Links render as their text,
// images are inlined only from the archive as bounded raster data URLs, and objects, scripts and
// annotations are dropped. The module state is reset at the start of each `openDocument` call, and
// one worker opens one document at a time.
// A presentation renders each slide's text and images; speaker notes, master pages and objects on a
// layer hidden on screen are not shown.
// A spreadsheet keeps cell text only: formulas, link targets, drawings and comments are never read.
export type OpenDocumentKind = "odt" | "ods" | "odp";

const TABLE_PREVIEW_MAX_ROWS = 500;
const TABLE_PREVIEW_MAX_COLUMNS = 50;
const IMAGE_MIME_TYPES: Record<string, string> = {
  png: "png",
  jpg: "jpeg",
  jpeg: "jpeg",
  gif: "gif",
  webp: "webp",
};
// A label the engine does not know makes TextDecoder throw; the document is then invalid XML.
function decodeXml(bytes: Uint8Array): string {
  try {
    return officeXmlDecoder(bytes).decode(bytes);
  } catch (cause) {
    if (cause instanceof RangeError) throw new PreviewError("xmlInvalid");
    throw cause;
  }
}
async function imageData(archive: JSZip, path: string | null): Promise<string> {
  if (!path) return "";
  const extension = path.split(".").at(-1)?.toLowerCase() ?? "";
  const mime = Object.hasOwn(IMAGE_MIME_TYPES, extension) ? IMAGE_MIME_TYPES[extension] : undefined;
  const entry = archive.file(path);
  if (!mime || !entry) return "";
  const bytes = await entry.async("uint8array");
  if (bytes.length > 4 * 1024 * 1024 || !imageFits(bytes)) return "";
  reserveMarkup(4 * Math.ceil(bytes.length / 3) + 100);
  return `data:image/${mime};base64,${await entry.async("base64")}`;
}
let markupBytes = 0;
const odfNotes: string[] = [];
// Impress saves a slide number field in a slide shape as the placeholder "<number>".
let odfSlide = 0;
// Impress marks a layer hidden on screen once in styles.xml; its objects only name the layer.
let odfHiddenLayers = new Set<string>();
function reserveMarkup(size: number) {
  markupBytes += size;
  if (markupBytes > 16 * 1024 * 1024) throw new PreviewError("renderedTooLarge");
}
function boundedMarkup(value: string): string {
  reserveMarkup(value.length);
  return value;
}
function odfListStart(node: XmlNode | undefined): number | undefined {
  const start = node?.attrs["text:start-value"]?.trim();
  if (!start || !/^[+-]?\d+$/.test(start)) return undefined;
  const value = Number(start);
  return value >= 0 && value <= 2_147_483_647 ? value : undefined;
}
const odfMarkerlessItem = (item: XmlNode) =>
  item.name === "text:list-item" &&
  item.children.some((child) => child.name === "text:list") &&
  !item.children.some((child) => child.name === "text:p" || child.name === "text:h");
// Writer hides text whose character style sets text:display="none"; a style without it inherits from its
// parent style, and a span whose styles set nothing inherits from the enclosing span.
// ODF 1.3 Part 3 §19.510: parent-style-name names a common style, never an automatic one.
// Paragraph styles hide their paragraph's text the same way, within the paragraph family.
function odfStyleHidden(
  styles: Map<string, XmlNode>,
  family: "text" | "paragraph",
  name = "",
): boolean | undefined {
  let style = styles.get(`auto\n${family}\n${name}`) ?? styles.get(`common\n${family}\n${name}`);
  for (const seen = new Set<XmlNode>(); style && !seen.has(style); ) {
    seen.add(style);
    const display = find(style, "style:text-properties")[0]?.attrs["text:display"]?.trim();
    if (display) return display === "none";
    style = styles.get(`common\n${family}\n${style.attrs["style:parent-style-name"] ?? ""}`);
  }
  return undefined;
}
// Writer saves bold, italic, underline and strikethrough as character or paragraph style properties, like RTF's \b, \i, \ul and \strike.
// Impress keeps a shape's text formatting in its drawing (graphic) style, such as the bold Shapes style,
// and a placeholder's in its presentation style, whose bullet list has text properties of its own.
function odfStyleMarks(
  styles: Map<string, XmlNode>,
  family: "text" | "paragraph" | "graphic" | "presentation",
  name = "",
) {
  const found: Partial<Record<string, string>> = {};
  let style = styles.get(`auto\n${family}\n${name}`) ?? styles.get(`common\n${family}\n${name}`);
  for (const seen = new Set<XmlNode>(); style && !seen.has(style); ) {
    seen.add(style);
    const properties = find(style, "style:text-properties", "text:list-style")[0]?.attrs ?? {};
    for (const key of [
      "fo:font-weight",
      "fo:font-style",
      "style:text-underline-style",
      "style:text-line-through-style",
      "style:text-position",
    ])
      found[key] ??= properties[key]?.trim();
    style = styles.get(`common\n${family}\n${style.attrs["style:parent-style-name"] ?? ""}`);
  }
  // Writer saves raised and lowered text as "super", "sub" or a signed percentage; "0%" is baseline.
  const position = found["style:text-position"];
  const raised = position?.startsWith("super")
    ? 1
    : position?.startsWith("sub")
      ? -1
      : Math.sign(parseFloat(position ?? "") || 0);
  const script: "sup" | "sub" | null | undefined =
    position === undefined ? undefined : raised > 0 ? "sup" : raised < 0 ? "sub" : null;
  const on = (key: string) => !!found[key] && found[key] !== "none" && found[key] !== "normal";
  const marks = [
    ...(/^(?:bold|[6-9]00)$/.test(found["fo:font-weight"] ?? "") ? ["strong"] : []),
    ...(on("fo:font-style") ? ["em"] : []),
    ...(on("style:text-underline-style") ? ["u"] : []),
    ...(on("style:text-line-through-style") ? ["s"] : []),
  ];
  return {
    marks,
    script,
    normalWeight: /^(?:normal|400)$/.test(found["fo:font-weight"] ?? ""),
    normalStyle: found["fo:font-style"] === "normal",
    off: (["u", "s"] as const).filter(
      (mark) =>
        found[mark === "u" ? "style:text-underline-style" : "style:text-line-through-style"] ===
        "none",
    ),
  };
}
// Writer recomputes hidden-text and hidden-paragraph fields from text:condition on load and ignores
// the saved text:is-hidden, so only a literal condition can be decided here; others stay undecided.
function odfFieldHidden(field: XmlNode): boolean | undefined {
  const condition = (field.attrs["text:condition"] ?? "")
    .trim()
    .replace(/^ooow:/, "")
    .trim();
  if (!condition || /^false$/i.test(condition)) return false;
  if (/^true$/i.test(condition)) return true;
  return /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(condition) ? Number(condition) !== 0 : undefined;
}
async function odfHtml(
  node: XmlNode,
  archive: JSZip,
  listStyles: Map<string, XmlNode>,
  imageAlt = "",
  inRepeatedRow = false,
  list: [string, number] = ["", 0],
  inOrderedList = false,
  listEnds = new Map<string, number>(),
  hidden = false,
  // Wraps text rather than the span, so an explicit baseline inside raised text can reset it.
  script: "sup" | "sub" | null = null,
  // CSS draws underline and strikethrough through every descendant, so they wrap text, letting a span turn them off.
  decorations: readonly ("u" | "s")[] = [],
): Promise<string> {
  const decorate = (value: string) =>
    decorations.reduceRight((inner, mark) => `<${mark}>${inner}</${mark}>`, value);
  const slideNumber = node.name === "text:page-number" && odfSlide && text(node) === "<number>";
  if (
    hidden &&
    (slideNumber ||
      ["#text", "text:s", "text:tab", "text:line-break", "text:note", "draw:image"].includes(
        node.name,
      ))
  )
    return "";
  if (node.name === "#text" || slideNumber) {
    const escaped = escape(slideNumber ? String(odfSlide) : text(node));
    const decorated = escaped ? decorate(escaped) : escaped;
    return boundedMarkup(script && decorated ? `<${script}>${decorated}</${script}>` : decorated);
  }
  if (node.name === "text:s" || node.name === "text:tab") {
    const space =
      node.name === "text:tab" ? "&#9;" : " ".repeat(repeat(node.attrs["text:c"], 100, 0));
    return space && boundedMarkup(decorate(`<span data-odf-whitespace>${space}</span>`));
  }
  if (node.name === "text:line-break") return boundedMarkup("<br>");
  if (node.name === "text:hidden-text") {
    const value = node.attrs["text:string-value"];
    const fieldHidden = odfFieldHidden(node);
    if (fieldHidden) return "";
    if (fieldHidden === false && value !== undefined)
      return hidden ? "" : boundedMarkup(decorate(escape(value)));
  }
  if (node.name === "text:p" || node.name === "text:h") {
    // A frame or note anchored here holds its own paragraphs, whose fields do not hide this one.
    const ownFields = (parent: XmlNode): XmlNode[] =>
      parent.children.flatMap((child) =>
        child.name === "text:hidden-paragraph"
          ? [child]
          : child.name === "text:p" || child.name === "text:h"
            ? []
            : ownFields(child),
      );
    const fields = ownFields(node);
    if (fields.length && fields.every((field) => odfFieldHidden(field))) return "";
  }
  if (node.name === "text:note") {
    const mark = `<sup>${escape(find(node, "text:note-citation", "text:note-body").map(text).join(""))}</sup>`;
    const [body] = find(node, "text:note-body");
    const html = body ? (await odfHtml(body, archive, listStyles)).trimStart() : "";
    const open = /^<p(?:\s[^>]*)?>/.exec(html);
    odfNotes.push(
      open
        ? `${open[0]}${boundedMarkup(mark)}${html.slice(open[0].length)}`
        : `${boundedMarkup(`<p>${mark}</p>`)}${html}`,
    );
    return boundedMarkup(decorate(mark));
  }
  if (node.name === "draw:image") {
    const src = await imageData(
      archive,
      archivePath("content.xml", node.attrs["xlink:href"] ?? ""),
    );
    return src ? `<img src="${src}" alt="${boundedMarkup(escape(imageAlt))}">` : "";
  }
  if (
    [
      "office:annotation",
      "presentation:notes",
      "svg:title",
      "svg:desc",
      "text:tracked-changes",
      "office:scripts",
      "draw:object",
      "draw:object-ole",
      "text:table-of-content-source",
      "text:illustration-index-source",
      "text:table-index-source",
      "text:object-index-source",
      "text:user-index-source",
      "text:alphabetical-index-source",
      "text:bibliography-source",
      "table:covered-table-cell",
    ].includes(node.name) ||
    (node.name === "text:section" && node.attrs["text:display"]?.trim() === "none") ||
    // LibreOffice marks objects hidden on screen "none", or "printer" when they still print.
    ["none", "printer"].includes(node.attrs["drawooo:display"]?.trim() ?? "") ||
    odfHiddenLayers.has(node.attrs["draw:layer"] ?? "")
  )
    return "";
  const childImageAlt =
    node.name === "draw:frame"
      ? ["svg:title", "svg:desc"]
          .map((name) => node.children.find((child) => child.name === name))
          .map((child) => (child ? text(child).trim() : ""))
          .filter(Boolean)
          .join(" ")
      : "";
  let children = "";
  const runs: [string, boolean][] = [];
  const paragraph = node.name === "text:p" || node.name === "text:h";
  const childHidden =
    node.name === "text:span" || paragraph
      ? (odfStyleHidden(
          listStyles,
          paragraph ? "paragraph" : "text",
          node.attrs["text:style-name"],
        ) ?? hidden)
      : hidden;
  const repeatedRow =
    node.name === "table:table-row"
      ? Number(node.attrs["table:number-rows-repeated"]) > 1
      : inRepeatedRow;
  // Sub-lists nest directly in list items; a list in a table cell, frame or note restarts at level 1.
  const nextList: [string, number] =
    node.name === "text:list"
      ? [node.attrs["text:style-name"] || list[0], list[1] + 1]
      : node.name === "text:list-item" || node.name === "text:list-header"
        ? list
        : ["", 0];
  const numberStyle =
    node.name === "text:list"
      ? listStyles
          .get(nextList[0])
          ?.children.find(
            (level) =>
              level.name === "text:list-level-style-number" &&
              level.attrs["text:level"] === String(nextList[1]) &&
              level.attrs["style:num-format"] !== undefined,
          )
      : undefined;
  const numberingLevel = numberStyle?.attrs["style:num-format"] ? numberStyle : undefined;
  const style =
    node.name === "text:span" || paragraph
      ? odfStyleMarks(listStyles, paragraph ? "paragraph" : "text", node.attrs["text:style-name"])
      : node.name.startsWith("draw:") && node.attrs["draw:style-name"]
        ? odfStyleMarks(listStyles, "graphic", node.attrs["draw:style-name"])
        : node.name.startsWith("draw:") && node.attrs["presentation:style-name"]
          ? odfStyleMarks(listStyles, "presentation", node.attrs["presentation:style-name"])
          : undefined;
  // A drawing drops the formatting of the text it is anchored in; its paragraphs inherit the shape's.
  const drawing = node.name.startsWith("draw:") && node.name !== "draw:text-box";
  const childScript = style?.script !== undefined ? style.script : drawing ? null : script;
  const inherited = drawing ? [] : decorations;
  const childDecorations = style
    ? (["u", "s"] as const).filter(
        (mark) =>
          !style.off.includes(mark) && (style.marks.includes(mark) || inherited.includes(mark)),
      )
    : inherited;
  const inline = paragraph || node.name === "text:span";
  // Links render as their contents, so a frame inside one is still split out of these marks.
  for (const child of inline
    ? node.children.flatMap((item) => (item.name === "text:a" ? item.children : [item]))
    : node.children) {
    const html = await odfHtml(
      child,
      archive,
      listStyles,
      childImageAlt,
      repeatedRow,
      nextList,
      numberingLevel !== undefined,
      listEnds,
      childHidden,
      childScript,
      childDecorations,
    );
    children += html;
    // A frame's paragraphs keep their own style, as in Writer: inside <strong> the browser would rebuild
    // it around them, so frames sit outside the marks of the paragraph or span they are anchored in.
    // Writer gives a frame inside formatted text a span of its own.
    const frame =
      inline &&
      (child.name.startsWith("draw:") ||
        (child.name === "text:span" &&
          child.children.length > 0 &&
          child.children.every((item) => item.name.startsWith("draw:"))));
    const last = runs.at(-1);
    if (last && last[1] === frame) last[0] += html;
    else if (html) runs.push([html, frame]);
  }
  if (paragraph && childHidden && !children) return "";
  if (odfMarkerlessItem(node)) return children;
  const tags: Record<string, string> = {
    "text:p": "p",
    "text:h": "h2",
    "text:span": "span",
    "text:list": numberingLevel ? "ol" : "ul",
    "text:list-item": "li",
    "table:table": "table",
    "table:table-row": "tr",
    "table:table-cell": "td",
    "text:ruby": "ruby",
    "text:ruby-text": "rt",
  };
  const level = node.name === "text:h" ? Number(node.attrs["text:outline-level"]) : NaN;
  const tag =
    Number.isSafeInteger(level) && level >= 1
      ? `h${Math.min(level, 6)}`
      : Object.hasOwn(tags, node.name)
        ? tags[node.name]
        : undefined;
  if (tag === "span" && childHidden) return children;
  const { marks, normalWeight, normalStyle } = style ?? {
    marks: [],
    normalWeight: false,
    normalStyle: false,
  };
  // Writer's heading styles are bold; a <strong> inside an already bold heading would render heavier.
  const wrap = (inner: string) =>
    marks
      .filter((mark) => mark === "em" || (mark === "strong" && node.name !== "text:h"))
      .reduceRight((value, mark) => `<${mark}>${value}</${mark}>`, inner);
  const content = runs.length
    ? runs.map(([html, frame]) => (frame ? html : wrap(html))).join("")
    : wrap(children);
  if (!tag) {
    reserveMarkup(content.length - children.length);
    return content;
  }
  const count =
    tag === "tr"
      ? repeat(node.attrs["table:number-rows-repeated"], TABLE_PREVIEW_MAX_ROWS)
      : tag === "td"
        ? repeat(node.attrs["table:number-columns-repeated"], TABLE_PREVIEW_MAX_COLUMNS)
        : 1;
  // A list split by a paragraph continues the one it names, or the last one in its style and level.
  const styleKey = `${nextList[0]}\n${nextList[1]}`;
  const continueKey =
    node.attrs["text:continue-list"] ??
    (node.attrs["text:continue-numbering"] === "true" ? styleKey : undefined);
  const continuedFrom = numberingLevel && continueKey ? listEnds.get(continueKey) : undefined;
  let start =
    continuedFrom === undefined
      ? odfListStart(tag === "li" && inOrderedList ? node : numberingLevel)
      : continuedFrom + 1;
  if (numberingLevel) {
    let seen = continuedFrom !== undefined;
    let last = (start ?? 1) - 1;
    for (const item of node.children) {
      if (item.name !== "text:list-item") continue;
      if (!odfMarkerlessItem(item)) last = odfListStart(item) ?? last + 1;
      else if (!seen) start = ++last + 1;
      seen = true;
    }
    listEnds.set(styleKey, last);
    if (node.attrs["xml:id"]) listEnds.set(node.attrs["xml:id"], last);
  }
  let attributes = start === undefined ? "" : ` ${tag === "ol" ? "start" : "value"}="${start}"`;
  if (normalWeight) attributes += " data-odf-normal-weight";
  if (normalStyle) attributes += " data-odf-normal-style";
  if (numberStyle?.attrs["style:num-format"] === "") attributes += " data-odf-unmarked";
  const format = numberingLevel?.attrs["style:num-format"] ?? "";
  if (/^[aAiI]$/.test(format)) attributes += ` type="${format}"`;
  // Spans on repeated cells or rows would multiply past the preview's table limits.
  if (tag === "td" && count === 1)
    for (const [name, attr, max] of [
      ["colspan", "table:number-columns-spanned", TABLE_PREVIEW_MAX_COLUMNS],
      ["rowspan", "table:number-rows-spanned", repeatedRow ? 1 : TABLE_PREVIEW_MAX_ROWS],
    ] as const) {
      const span = Number(node.attrs[attr]);
      if (max > 1 && Number.isSafeInteger(span) && span > 1)
        attributes += ` ${name}="${Math.min(span, max)}"`;
    }
  const markup = `<${tag}${attributes}>${content}</${tag}>`;
  reserveMarkup(count * markup.length - children.length);
  return markup.repeat(count);
}
// A drawing or a nested table can contain paragraphs of its own, even when anchored inside cell text.
function withoutOdsEmbedded(node: XmlNode): XmlNode | undefined {
  if (node.name.startsWith("draw:") || node.name === "table:table") return undefined;
  let children: XmlNode[] | undefined;
  for (const [index, child] of node.children.entries()) {
    const content = withoutOdsEmbedded(child);
    if (content !== child) children ??= node.children.slice(0, index);
    if (content) children?.push(content);
  }
  return children ? { ...node, children } : node;
}
function odsCellText(cell: XmlNode): string {
  const paragraphs = cell.children
    .filter((child) => child.name !== "office:annotation")
    .map(withoutOdsEmbedded)
    .flatMap((child) => (!child ? [] : child.name === "text:p" ? [child] : find(child, "text:p")))
    .map(text);
  return paragraphs.some(Boolean) ? paragraphs.join("\n") : "";
}
function odsHasParagraph(cell: XmlNode): boolean {
  return cell.children
    .filter((child) => child.name !== "office:annotation")
    .map(withoutOdsEmbedded)
    .some((child) => !!child && (child.name === "text:p" || find(child, "text:p").length > 0));
}
/**
 * The sheet's own rows or columns, in order, through header, plain and group containers. Only those
 * containers are entered, so a table nested in a cell or an embedded document adds nothing. A group
 * whose table:display is false hides every row or column inside it.
 */
function odsLines(
  node: XmlNode,
  kind: "row" | "column",
  groupHidden = false,
): { line: XmlNode; groupHidden: boolean }[] {
  return node.children.flatMap((child) => {
    if (child.name === `table:table-${kind}`) return [{ line: child, groupHidden }];
    if (child.name === `table:table-${kind}-group`) {
      const display = child.attrs["table:display"]?.trim().toLowerCase() ?? "";
      return odsLines(child, kind, groupHidden || ["false", "0"].includes(display));
    }
    if (child.name === `table:table-${kind}s` || child.name === `table:table-header-${kind}s`)
      return odsLines(child, kind, groupHidden);
    return [];
  });
}
function odsColumnRunEnd(node: XmlNode, start: number): number {
  const end = start + repeat(node.attrs["table:number-columns-repeated"], Number.MAX_SAFE_INTEGER);
  if (!Number.isSafeInteger(end)) throw new PreviewError("repeatedContentInvalid");
  return end;
}

export interface OdsSheet {
  name: string | undefined;
  rows: string[][];
  truncated: boolean;
  rowCount: number;
  columns: number;
  /** Zero-based sheet positions of the rows and columns shown, when some are hidden. */
  rowIndexes: number[] | undefined;
  columnIndexes: number[] | undefined;
}
export interface ParsedOdsWorkbook {
  readonly type: "ods";
  readonly sheets: (OdsSheet & {
    /** Visible row and column offsets of signed numeric values. */
    readonly signedNumberColumns: Partial<Record<number, number[]>>;
  })[];
}
export function openDocument(archive: JSZip, kind: "ods"): Promise<ParsedOdsWorkbook>;
export function openDocument(
  archive: JSZip,
  kind: Exclude<OpenDocumentKind, "ods">,
): Promise<PagedDocument>;
export function openDocument(
  archive: JSZip,
  kind: OpenDocumentKind,
): Promise<PagedDocument | ParsedOdsWorkbook>;
export async function openDocument(
  archive: JSZip,
  kind: OpenDocumentKind,
): Promise<PagedDocument | ParsedOdsWorkbook> {
  markupBytes = 0;
  odfNotes.length = 0;
  const content = await archive.file("content.xml")?.async("uint8array");
  if (!content?.length) throw new PreviewError("odfNoContent");
  const root = parseXml(decodeXml(content));
  if (kind === "ods") {
    // Sheets are the direct tables of the spreadsheet body. A table inside a DDE link cache or
    // another element is not a sheet and does not count toward the sheet limit.
    const tables = find(root, "office:body")
      .flatMap((body) => body.children.filter((child) => child.name === "office:spreadsheet"))
      .flatMap((book) => book.children.filter((child) => child.name === "table:table"));
    if (!tables.length || tables.length > 100) throw new PreviewError("odsSheetCount");
    // A sheet's display is set by its table style, which may be an automatic style of content.xml
    // or a style of styles.xml, and may be inherited from a parent style. A damaged styles.xml
    // fails the file: its hidden sheets could not be told apart from shown ones.
    const tableStyles = new Map<string, XmlNode>();
    const styleParts = [root];
    const stylesPart = await archive.file("styles.xml")?.async("uint8array");
    if (stylesPart?.length) styleParts.unshift(parseXml(decodeXml(stylesPart)));
    for (const part of styleParts)
      for (const style of find(part, "style:style", part === root ? "office:body" : undefined))
        if (style.attrs["style:family"] === "table" && style.attrs["style:name"])
          tableStyles.set(style.attrs["style:name"], style);
    const sheetHidden = (styleName: string | undefined) => {
      const seen = new Set<XmlNode>();
      for (
        let style = tableStyles.get(styleName ?? "");
        style && !seen.has(style);
        style = tableStyles.get(style.attrs["style:parent-style-name"] ?? "")
      ) {
        seen.add(style);
        const display = find(style, "style:table-properties")[0]?.attrs["table:display"];
        // A boolean in the schema is true, false, 1 or 0.
        if (display !== undefined) return ["false", "0"].includes(display.trim().toLowerCase());
      }
      return false;
    };
    const visible = tables.filter((table) => !sheetHidden(table.attrs["table:style-name"]));
    if (!visible.length) throw new PreviewError("odsSheetCount");
    let cellBytes = 0;
    return {
      type: "ods",
      sheets: visible.map((table) => {
        const rows: string[][] = [];
        const signedNumberColumns: Record<number, number[]> = {};
        const rowIndexes: number[] = [];
        let truncated = false;
        const pendingEmptyRows: number[] = [];
        // Calc hides rows and columns whose table:visibility is collapse or filter. The preview drops
        // them and labels the rest with their real positions, so addresses still match Calc.
        const shown = (node: XmlNode) =>
          !["collapse", "filter"].includes(node.attrs["table:visibility"]?.trim() ?? "");
        const columnIndexes: number[] = [];
        const omittedColumns: { start: number; end: number }[] = [];
        const addVisibleColumns = (start: number, end: number) => {
          while (start < end && columnIndexes.length < TABLE_PREVIEW_MAX_COLUMNS)
            columnIndexes.push(start++);
          if (start < end) omittedColumns.push({ start, end });
        };
        // Skip hidden runs without expanding them into individual columns.
        let sourceColumn = 0;
        let hidesColumns = false;
        for (const { line: column, groupHidden } of odsLines(table, "column")) {
          const end = odsColumnRunEnd(column, sourceColumn);
          if (!groupHidden && shown(column)) addVisibleColumns(sourceColumn, end);
          else hidesColumns = true;
          sourceColumn = end;
        }
        addVisibleColumns(sourceColumn, Number.MAX_SAFE_INTEGER);
        let sourceRow = 0;
        let hidesRows = false;
        for (const { line: row, groupHidden } of odsLines(table, "row")) {
          const firstRow = sourceRow;
          sourceRow += repeat(row.attrs["table:number-rows-repeated"], Number.MAX_SAFE_INTEGER);
          // The running row position must stay exact, or later rows would get wrong labels.
          if (!Number.isSafeInteger(sourceRow)) throw new PreviewError("repeatedContentInvalid");
          if (groupHidden || !shown(row)) {
            hidesRows = true;
            continue;
          }
          const cells: string[] = [];
          const signedColumns: number[] = [];
          let column = 0;
          for (const cell of row.children.filter((child) =>
            ["table:table-cell", "table:covered-table-cell"].includes(child.name),
          )) {
            const display = odsCellText(cell);
            const value =
              cell.name === "table:covered-table-cell" ||
              // An empty display paragraph, with or without empty spans, is how Calc stores a value
              // its number format hides; the stored value is for a cell with no paragraph at all.
              (!display && odsHasParagraph(cell))
                ? ""
                : display ||
                  cell.attrs["office:value"] ||
                  cell.attrs["office:date-value"] ||
                  cell.attrs["office:time-value"] ||
                  cell.attrs["office:boolean-value"] ||
                  cell.attrs["office:string-value"] ||
                  "";
            const end = odsColumnRunEnd(cell, column);
            if ((columnIndexes[cells.length] ?? Infinity) < end && value.length > 10_000)
              throw new PreviewError("odsCellTooLarge");
            const type = cell.attrs["office:value-type"];
            const signedNumber =
              (type === "float" || type === "percentage" || type === "currency") &&
              isSignedNumberDisplay(value);
            while ((columnIndexes[cells.length] ?? Infinity) < end) {
              if (signedNumber) signedColumns.push(cells.length);
              cells.push(value);
            }
            if (value && !truncated) {
              // Find the first omitted range whose exclusive end is after this run starts.
              let lower = 0;
              let upper = omittedColumns.length;
              while (lower < upper) {
                const middle = Math.floor((lower + upper) / 2);
                if (omittedColumns[middle]!.end <= column) lower = middle + 1;
                else upper = middle;
              }
              truncated = (omittedColumns[lower]?.start ?? Infinity) < end;
            }
            column = end;
          }
          while (cells.at(-1) === "") cells.pop();
          const count = Math.min(sourceRow - firstRow, TABLE_PREVIEW_MAX_ROWS + 1);
          if (!cells.length) {
            for (let i = 0; i < count && pendingEmptyRows.length <= TABLE_PREVIEW_MAX_ROWS; i++)
              pendingEmptyRows.push(firstRow + i);
            continue;
          }
          for (const index of pendingEmptyRows) {
            if (rows.length >= TABLE_PREVIEW_MAX_ROWS) break;
            rows.push([]);
            rowIndexes.push(index);
          }
          pendingEmptyRows.length = 0;
          if (rows.length + count > TABLE_PREVIEW_MAX_ROWS) truncated = true;
          if (rows.length >= TABLE_PREVIEW_MAX_ROWS) break;
          for (let i = 0; i < count && rows.length < TABLE_PREVIEW_MAX_ROWS; i++) {
            cellBytes += cells.reduce((size, cell) => size + cell.length, 0);
            if (cellBytes > 8 * 1024 * 1024) throw new PreviewError("odsTooMuchText");
            if (signedColumns.length) signedNumberColumns[rows.length] = signedColumns;
            rows.push(cells);
            rowIndexes.push(firstRow + i);
          }
        }
        return {
          name: table.attrs["table:name"]?.trim() ? table.attrs["table:name"] : undefined,
          rows,
          signedNumberColumns,
          rowCount: rows.length,
          columns: rows.length && rows.reduce((columns, row) => Math.max(columns, row.length), 1),
          truncated,
          rowIndexes: hidesRows ? rowIndexes : undefined,
          columnIndexes: hidesColumns ? columnIndexes : undefined,
        };
      }),
    };
  }
  // Slides are the direct pages of the presentation body; a Draw document renamed to .odp has none.
  const pages =
    kind === "odp"
      ? find(root, "office:body")
          .flatMap((body) => body.children.filter((child) => child.name === "office:presentation"))
          .flatMap((deck) => deck.children.filter((child) => child.name === "draw:page"))
      : find(root, "office:text");
  if (!pages.length || pages.length > 500) throw new PreviewError("odfPageCount");
  const listStyles = new Map<string, XmlNode>();
  // Named styles live in styles.xml; it only decides numbering, marks and hidden text, so a bad part loses them.
  let named: XmlNode[] = [];
  odfHiddenLayers = new Set();
  const styles = await archive.file("styles.xml")?.async("uint8array");
  try {
    if (styles?.length) {
      const stylesRoot = parseXml(decodeXml(styles));
      named = find(stylesRoot, "office:styles");
      if (kind === "odp")
        for (const layer of find(stylesRoot, "draw:layer"))
          if (
            layer.attrs["draw:name"] &&
            ["none", "printer"].includes(layer.attrs["draw:display"]?.trim() ?? "")
          )
            odfHiddenLayers.add(layer.attrs["draw:name"]);
    }
  } catch (cause) {
    if (!isPreviewError(cause) && !(cause instanceof RangeError)) throw cause;
  }
  for (const style of [...named, root].flatMap((part) =>
    find(part, "text:list-style", "office:body"),
  ))
    if (style.attrs["style:name"]) listStyles.set(style.attrs["style:name"], style);
  for (const [prefix, part] of [
    ...named.map((part) => ["common", part] as const),
    ["auto", root] as const,
  ])
    for (const style of find(part, "style:style", "office:body")) {
      const family = style.attrs["style:family"];
      if (
        (family === "text" ||
          family === "paragraph" ||
          family === "graphic" ||
          family === "presentation") &&
        style.attrs["style:name"]
      )
        listStyles.set(`${prefix}\n${family}\n${style.attrs["style:name"]}`, style);
    }
  const rendered: { title: string | undefined; html: string }[] = [];
  for (const page of pages) {
    odfSlide = kind === "odp" ? rendered.length + 1 : 0;
    const html = await odfHtml(page, archive, listStyles);
    rendered.push({
      title: page.attrs["draw:name"]?.trim() ? page.attrs["draw:name"] : undefined,
      html: odfNotes.length
        ? `${html}${boundedMarkup("<hr>")}${odfNotes.splice(0).join("")}`
        : html,
    });
  }
  return { type: "document", navigation: kind === "odp" ? "slide" : "page", pages: rendered };
}
