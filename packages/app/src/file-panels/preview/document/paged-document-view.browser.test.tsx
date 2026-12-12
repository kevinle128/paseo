import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import type { PagedDocument } from "./paged-document";
import { PagedDocumentView } from "./paged-document-view.web";

let root: Root;
let host: HTMLDivElement;

const pagesOf = (...names: string[]): PagedDocument => ({
  type: "document",
  navigation: "page",
  pages: names.map((name) => ({ title: undefined, html: `<p data-rtf-whitespace>${name}</p>` })),
});

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function render(document: PagedDocument, sizeBytes = 120) {
  act(() =>
    root.render(
      <PagedDocumentView document={document} name="chapters.rtf" sizeBytes={sizeBytes} />,
    ),
  );
}

// The frame has `sandbox=""`, so its document has an opaque origin and `contentDocument` is null:
// read what it shows from its source.
function frame(): HTMLIFrameElement {
  const found = host.querySelector("iframe");
  if (!found) throw new Error("no frame");
  return found;
}

const frameBody = (target: HTMLIFrameElement) =>
  new DOMParser().parseFromString(target.getAttribute("srcdoc") ?? "", "text/html").body;

function button(label: string): HTMLElement {
  const found = host.querySelector<HTMLElement>(`[aria-label="${label}"]`);
  if (!found) throw new Error(`no button ${label}`);
  return found;
}

const isDisabled = (element: HTMLElement) => element.getAttribute("aria-disabled") === "true";

it("shows the notice, the page position, the frame and the status", () => {
  render(pagesOf("One", "Two", "Three"));

  expect(host.textContent).toContain(
    "Text and images. Layout and embedded objects may differ from the original.",
  );
  expect(host.querySelector('[data-testid="paged-document-position"]')?.textContent).toBe(
    "Page 1 of 3",
  );
  expect(isDisabled(button("Previous page"))).toBe(true);
  expect(frame().title).toBe("chapters.rtf: Page 1");
  expect(frame().getAttribute("sandbox")).toBe("");
  expect(frameBody(frame()).textContent).toBe("One");
  expect(host.querySelector('[role="status"]')?.textContent).toBe("3 pages · 120 B");
});

it("moves between pages", () => {
  render(pagesOf("One", "Two", "Three"));

  act(() => button("Next page").click());
  act(() => button("Next page").click());

  expect(host.querySelector('[data-testid="paged-document-position"]')?.textContent).toBe(
    "Page 3 of 3",
  );
  expect(frame().title).toBe("chapters.rtf: Page 3");
  expect(frameBody(frame()).textContent).toBe("Three");
  expect(isDisabled(button("Next page"))).toBe(true);
});

it("shows no page bar for one page", () => {
  render(pagesOf("One"));

  expect(host.querySelector('[data-testid="paged-document-position"]')).toBeNull();
  expect(host.querySelector('[aria-label="Next page"]')).toBeNull();
  expect(host.querySelector('[role="status"]')?.textContent).toBe("1 page · 120 B");
});

it("strips links, images and scripts from a page and keeps the app untouched", () => {
  const title = document.title;
  render({
    type: "document",
    navigation: "page",
    pages: [
      {
        title: undefined,
        html: '<p>ok</p><a href="https://x.dev">l</a><img src="https://x.dev/i.png"><script>parent.document.title="x"</script>',
      },
    ],
  });

  const body = frameBody(frame());
  expect(body.textContent).toBe("okl");
  expect(body.querySelector("a,img,script")).toBeNull();
  expect(frame().getAttribute("srcdoc")).toContain("default-src 'none'");
  expect(document.title).toBe(title);
});

it("changes the reading size", () => {
  render(pagesOf("One"));

  expect(host.textContent).toContain("100%");
  expect(isDisabled(button("Reset reading size"))).toBe(true);

  act(() => button("Increase reading size").click());
  expect(host.textContent).toContain("125%");
  expect(frame().getAttribute("srcdoc")).toContain("font:18.75px");

  for (let step = 0; step < 3; step += 1) act(() => button("Decrease reading size").click());
  expect(host.textContent).toContain("50%");
  expect(isDisabled(button("Decrease reading size"))).toBe(true);
});

it("starts at the first page when a new document arrives", () => {
  render(pagesOf("One", "Two", "Three"));
  act(() => button("Next page").click());
  act(() => button("Next page").click());

  render(pagesOf("Alpha", "Beta"));

  expect(host.querySelector('[data-testid="paged-document-position"]')?.textContent).toBe(
    "Page 1 of 2",
  );
  expect(frameBody(frame()).textContent).toBe("Alpha");
});
