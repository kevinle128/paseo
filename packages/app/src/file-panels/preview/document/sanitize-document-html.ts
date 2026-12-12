// Ported from t3code (MIT), apps/web/src/components/files/DocumentPages.tsx @ 5769aab5. See ../LICENSE.t3code

// It needs a DOM: import it only from `.web.tsx` files and browser tests.
import DOMPurify from "dompurify";

const ALLOWED_TAGS = [
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "div",
  "span",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "ul",
  "ol",
  "li",
  "blockquote",
  "pre",
  "code",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "caption",
  "figure",
  "figcaption",
  "br",
  "hr",
  "sub",
  "sup",
  "dl",
  "dt",
  "dd",
  "img",
  "ruby",
  "rt",
  "rp",
];

const ALLOWED_ATTR = [
  "src",
  "alt",
  "colspan",
  "rowspan",
  "start",
  "reversed",
  "value",
  "data-odf-whitespace",
  "data-odf-normal-weight",
  "data-odf-normal-style",
  "data-odf-unmarked",
  "data-rtf-whitespace",
];

// Only a base64 raster image may stay; anything else an `img` could load is a network or script path.
const RASTER_DATA_URL =
  /^data:image\/(png|jpe?g|gif|webp);base64,[a-z\d+/\t\n\f\r ]*(?:=[\t\n\f\r ]*){0,2}$/i;

/** HTML that is safe to put in a script-free frame: a tag and attribute allowlist, no link, no remote image. */
export function sanitizeDocumentHtml(source: string): string {
  const fragment = DOMPurify.sanitize(source, {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS,
    ADD_ATTR: (attribute, tag) => attribute === "type" && tag === "ol",
    ALLOWED_ATTR,
  });
  for (const image of fragment.querySelectorAll("img")) {
    if (!RASTER_DATA_URL.test(image.getAttribute("src") ?? "")) image.remove();
  }
  const container = document.createElement("div");
  container.append(fragment);
  return container.innerHTML;
}
