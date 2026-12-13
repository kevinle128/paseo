import { afterEach, describe, expect, it } from "vitest";
import {
  addClickListener,
  closestLink,
  createElement,
  createFragment,
  documentBody,
  documentRoot,
  documentView,
  elementById,
  elementRect,
  elementsByName,
  queryAll,
  scrollToElement,
  setClass,
} from "./document-access";

const CLOBBERED = [
  "defaultView",
  "body",
  "documentElement",
  "querySelectorAll",
  "getElementById",
  "getElementsByName",
  "getElementsByTagNameNS",
  "createElement",
  "createElementNS",
  "createDocumentFragment",
  "addEventListener",
  "onclick",
];

let frame: HTMLIFrameElement | undefined;

afterEach(() => {
  frame?.remove();
  frame = undefined;
});

async function mount(markup: string) {
  const element = document.createElement("iframe");
  element.setAttribute("sandbox", "allow-same-origin");
  element.srcdoc = `<!doctype html><body>${markup}</body>`;
  document.body.append(element);
  frame = element;
  await new Promise((resolve) => element.addEventListener("load", resolve, { once: true }));
  const doc = element.contentDocument;
  if (!doc) throw new Error("the frame has no document");
  return { element, doc };
}

describe("document access", () => {
  it("reads the real document members when the chapter names elements after them", async () => {
    const { element, doc } = await mount(
      `<p id="t">text</p>${CLOBBERED.map((name) => `<img name="${name}">`).join("")}<a href="#" id="l">x</a>`,
    );
    expect(documentView(doc)).toBe(element.contentWindow);
    expect(documentBody(doc)?.localName).toBe("body");
    expect(documentRoot(doc).localName).toBe("html");
    expect(queryAll(doc, "a")).toHaveLength(1);
    expect(elementById(doc, "t")?.localName).toBe("p");
    expect(elementsByName(doc, "body")).toHaveLength(1);
    expect(createElement(doc, "span").localName).toBe("span");
    expect(createFragment(doc).nodeType).toBe(11);
    let clicks = 0;
    addClickListener(doc, () => (clicks += 1));
    elementById(doc, "l")?.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    );
    expect(clicks).toBe(1);
  });

  it("finds the link above a click target and tolerates other targets", async () => {
    const { doc } = await mount(
      '<a id="a" href="#"><b id="b">x</b></a><form id="f"><input name="closest"></form>',
    );
    const link = elementById(doc, "a");
    expect(closestLink(elementById(doc, "b"))).toBe(link);
    expect(closestLink(link)).toBe(link);
    expect(closestLink(null)).toBeNull();
    expect(closestLink(elementById(doc, "f"))).toBeNull();
    expect(closestLink(window)).toBeNull();
  });

  it("works on a form whose controls name its own methods", async () => {
    const { doc } = await mount(
      '<form id="f" name="g"><input name="scrollIntoView"><input name="classList"><input name="getBoundingClientRect"></form>',
    );
    const form = elementById(doc, "f");
    if (!form) throw new Error("no form");
    expect(() => scrollToElement(form)).not.toThrow();
    expect(() => setClass(form, "x", true)).not.toThrow();
    expect(form.getAttribute("class")).toBe("x");
    setClass(form, "x", false);
    expect(form.getAttribute("class")).toBe("");
    expect(elementRect(form).width).toBeGreaterThanOrEqual(0);
    expect(elementsByName(doc, "g")).toHaveLength(1);
  });
});
