// The chapter is untrusted markup. Its `name` and `id` attributes can replace members of its own
// document (`<img name="defaultView">`, `<img name="querySelectorAll">`) and, on a `<form>`, of the
// element itself (`<input name="classList">`). The reader therefore reads the chapter document and
// its elements only through these functions, which call the real prototype members.
const documentGetter = <K extends "defaultView" | "body" | "documentElement">(name: K) =>
  Object.getOwnPropertyDescriptor(Document.prototype, name)!.get!;
const viewOf = documentGetter("defaultView");
const bodyOf = documentGetter("body");
const rootOf = documentGetter("documentElement");
const classListOf = Object.getOwnPropertyDescriptor(Element.prototype, "classList")!.get!;
const nodeTypeOf = Object.getOwnPropertyDescriptor(Node.prototype, "nodeType")!.get!;
const parentElementOf = Object.getOwnPropertyDescriptor(Node.prototype, "parentElement")!.get!;
const tokenAdd = DOMTokenList.prototype.add;
const tokenRemove = DOMTokenList.prototype.remove;

/** The real window of the chapter document. */
export function documentView(doc: Document): (Window & typeof globalThis) | null {
  return viewOf.call(doc) as (Window & typeof globalThis) | null;
}

/** The real `body` element, or null. */
export function documentBody(doc: Document): HTMLElement | null {
  return bodyOf.call(doc) as HTMLElement | null;
}

/** The real root element (`<html>`), for the zoom style. */
export function documentRoot(doc: Document): HTMLElement {
  return rootOf.call(doc) as HTMLElement;
}

/** Registers the click handler. `doc.onclick = …` is not used: `<img name="onclick">` blocks it. */
export function addClickListener(doc: Document, handler: (click: MouseEvent) => void): void {
  EventTarget.prototype.addEventListener.call(doc, "click", handler as EventListener);
}

export function queryAll(doc: Document, selector: string): Element[] {
  return Array.from(
    Reflect.apply(Document.prototype.querySelectorAll, doc, [selector]) as NodeListOf<Element>,
  );
}

export function elementById(doc: Document, id: string): Element | null {
  return Reflect.apply(Document.prototype.getElementById, doc, [id]) as Element | null;
}

export function elementsByName(doc: Document, name: string): Element[] {
  return Array.from(
    Reflect.apply(Document.prototype.getElementsByName, doc, [name]) as NodeListOf<Element>,
  );
}

export function elementsByTagNameNS(doc: Document, ns: string, tag: string): Element[] {
  return Array.from(
    Reflect.apply(Document.prototype.getElementsByTagNameNS, doc, [
      ns,
      tag,
    ]) as HTMLCollectionOf<Element>,
  );
}

export function createElement(doc: Document, tag: string): HTMLElement {
  return Reflect.apply(Document.prototype.createElement, doc, [tag]) as HTMLElement;
}

export function createElementNS(doc: Document, ns: string, tag: string): Element {
  return Reflect.apply(Document.prototype.createElementNS, doc, [ns, tag]) as Element;
}

export function createFragment(doc: Document): DocumentFragment {
  return Reflect.apply(Document.prototype.createDocumentFragment, doc, []) as DocumentFragment;
}

/**
 * The nearest `a[href]` above a click target, or null (also for a target that is not a node). A
 * click target belongs to the chapter's own window, so `instanceof` against this window's classes
 * does not work: the node type and parent are read through the real getters instead.
 */
export function closestLink(target: EventTarget | null): Element | null {
  if (target === null) return null;
  try {
    const element = nodeTypeOf.call(target) === 1 ? target : parentElementOf.call(target);
    if (!element) return null;
    return Reflect.apply(Element.prototype.closest, element, ["a[href]"]) as Element | null;
  } catch {
    return null;
  }
}

export function attributeOf(element: Element, name: string): string | null {
  return Reflect.apply(Element.prototype.getAttribute, element, [name]) as string | null;
}

export function setAttributeOf(element: Element, name: string, value: string): void {
  Reflect.apply(Element.prototype.setAttribute, element, [name, value]);
}

export function removeAttributeOf(element: Element, name: string): void {
  Reflect.apply(Element.prototype.removeAttribute, element, [name]);
}

export function scrollToElement(element: Element, options?: ScrollIntoViewOptions): void {
  Reflect.apply(Element.prototype.scrollIntoView, element, [options]);
}

export function elementRect(element: Element): DOMRect {
  return Reflect.apply(Element.prototype.getBoundingClientRect, element, []) as DOMRect;
}

export function setClass(element: Element, name: string, on: boolean): void {
  const list = classListOf.call(element) as DOMTokenList;
  Reflect.apply(on ? tokenAdd : tokenRemove, list, [name]);
}
