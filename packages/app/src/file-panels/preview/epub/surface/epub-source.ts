// Ported from t3code (MIT), apps/web/src/components/files/epubSource.ts @ 5769aab5. See ../../LICENSE.t3code
/* oxlint-disable no-nested-ternary -- the style rules stay line for line with their source, so the page layout can be compared with it */
import type { EpubPage } from "../epub-protocol";
import {
  attributeOf,
  createElement,
  createElementNS,
  createFragment,
  elementRect,
  elementsByTagNameNS,
  queryAll,
  removeAttributeOf,
  setAttributeOf,
} from "./document-access";

const mathNamespace = "http://www.w3.org/1998/Math/MathML";

// A chapter link carries `href="#"`. A click dispatched on it before the reader's click handler
// exists would navigate the frame to the app's own URL, and pointer-events or `inert` on the frame
// do not stop a dispatched click. The links therefore leave the markup without `href`, and
// `releaseLinks` gives it back once the handler is registered.
const HELD_LINK = ' href="#"';
const HELD_ATTRIBUTE = "data-epub-held-link";
const holdLinks = (html: string) =>
  html.replaceAll(/<a\b[^>]*>/gi, (tag) => tag.replace(HELD_LINK, ` ${HELD_ATTRIBUTE}=""`));

export function epubSource(page: EpubPage, dark: boolean) {
  const styles =
    page.styles
      ?.map(
        ({ css, media }) =>
          `<style media="${media.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;")}">${css}</style>`,
      )
      .join("") ?? "";
  const layout = page.imagePage
    ? page.fixed
      ? "html,body{width:100%;height:100%;margin:0}body>img,body>svg{display:block}"
      : "body{margin:0;display:grid;place-items:center;min-height:100vh}img,svg{max-width:100vw;max-height:100vh;height:auto;object-fit:contain}"
    : "";
  const media = page.fixed
    ? ""
    : "@media(max-width:600px){audio,video{max-width:100%}video{height:auto}}";
  // WebKit before iOS 15.4 drops a whole `@layer` block. The unlayered copy keeps motion off there;
  // the layered copy also beats an author `!important` where layers work.
  const motion =
    "*,*::before,*::after{animation:none!important;transition:none!important;scroll-behavior:auto!important}";
  const narration = page.narration?.length
    ? ".t3-epub-narration-active{outline:2px solid #3195ac!important;outline-offset:2px}"
    : "";
  return `<!doctype html><html${page.htmlAttrs ?? ""}><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src blob:; font-src data:; media-src blob:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><style>${motion}${media}@layer preview{${motion}}:root{color-scheme:${dark ? "dark" : "light"}}${layout}${narration}</style>${styles}</head><body${page.bodyAttrs ?? ""}>${holdLinks(page.html)}</body></html>`;
}

export function prepareEpubDocument(doc: Document) {
  // XHTML can contain nested links, which the HTML parser would split and truncate.
  for (const placeholder of queryAll(doc, "epub-nested-link")) {
    const link = createElement(doc, "a");
    for (const { name, value } of placeholder.attributes) link.setAttribute(name, value);
    while (placeholder.firstChild) link.append(placeholder.firstChild);
    placeholder.replaceWith(link);
  }
  // HTML inserts tbody around direct rows. XHTML styles can target those rows as table children.
  for (const body of queryAll(
    doc,
    "table[data-epub-direct-rows] > tbody:not([data-epub-authored])",
  )) {
    const rows = createFragment(doc);
    while (body.firstChild) rows.append(body.firstChild);
    body.replaceWith(rows);
  }
  const expressions = elementsByTagNameNS(doc, mathNamespace, "mfenced");
  const fences = expressions.flatMap((expression) => expandMathFences(doc, expression));
  // WebKit can drop a stretchy fence if the available math font lacks a glyph for it.
  const missing = fences.filter((fence) => elementRect(fence).width === 0);
  for (const fence of missing) setAttributeOf(fence, "stretchy", "false");
}

/** Gives chapter links their `href` back. Call it after the click handler is registered. */
export function releaseLinks(doc: Document) {
  for (const link of queryAll(doc, `a[${HELD_ATTRIBUTE}]`)) {
    removeAttributeOf(link, HELD_ATTRIBUTE);
    setAttributeOf(link, "href", "#");
  }
}

function expandMathFences(doc: Document, expression: Element) {
  const row = createElementNS(doc, mathNamespace, "mrow");
  for (const { name, value } of expression.attributes) row.setAttribute(name, value);
  const appendOperator = (
    target: Element,
    text: string,
    kind: "fence" | "separator",
    form: string,
  ) => {
    if (!text) return;
    const operator = createElementNS(doc, mathNamespace, "mo");
    operator.setAttribute(kind, "true");
    operator.setAttribute("form", form);
    operator.textContent = text;
    target.append(operator);
    return operator;
  };
  const open = (attributeOf(expression, "open") ?? "(").replace(/[\t\n\r ]+/g, " ").trim();
  const close = (attributeOf(expression, "close") ?? ")").replace(/[\t\n\r ]+/g, " ").trim();
  const separators = [...(attributeOf(expression, "separators") ?? ",").replace(/[\t\n\r ]/g, "")];
  const opening = appendOperator(row, open, "fence", "prefix");
  const args = Array.from(expression.children);
  const contents = args.length > 1 ? createElementNS(doc, mathNamespace, "mrow") : row;
  for (const [index, child] of args.entries()) {
    const separator = separators[Math.min(index - 1, separators.length - 1)];
    if (separator) appendOperator(contents, separator, "separator", "infix");
    contents.append(child);
  }
  if (contents !== row) row.append(contents);
  const closing = appendOperator(row, close, "fence", "postfix");
  expression.replaceWith(row);
  return [opening, closing].filter((operator) => operator !== undefined);
}
