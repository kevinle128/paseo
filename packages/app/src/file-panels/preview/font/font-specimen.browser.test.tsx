import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commands } from "vitest/browser";
import { i18n as testI18n } from "@/i18n/i18next";
import { FONT_PREVIEW_MAX_BYTES } from "../limits";
import { PreviewError } from "../preview-failure";
import { fontSpecimenDocument } from "./font-document";
import { loadFontDataUrl } from "./font-load";
import { FontSpecimen } from "./font-specimen";
import { DAMAGED_FONT_BYTES, KATEX_FONT_FILES, padFont } from "./testing";

// Load translations so the specimen shows its real English copy.
void testI18n;

const SAMPLE = "The quick brown fox jumps over the lazy dog.";
const DATA_URL_PREFIX = "data:application/octet-stream;base64,";

async function readFont(path: string): Promise<Uint8Array> {
  const base64 = await commands.readFile(`../../node_modules/${path}`, "base64");
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  container.style.cssText = "width:800px;height:600px;display:flex";
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const DOWNLOAD_BUTTON = <button type="button">Download</button>;

function renderSpecimen(bytes: Uint8Array) {
  act(() => root.render(<FontSpecimen bytes={bytes} name="face.ttf" download={DOWNLOAD_BUTTON} />));
}

/**
 * Lays out a specimen in a frame the test can read (no sandbox) and measures its heading. With
 * `expectFont`, it first waits until the page's `preview` face has loaded.
 */
async function measureHeading(
  srcdoc: string,
  expectFont: boolean,
): Promise<{ width: number; faces: number }> {
  const probe = document.createElement("iframe");
  probe.style.cssText = "width:700px;height:400px";
  container.appendChild(probe);
  await new Promise<void>((resolve) => {
    probe.addEventListener("load", () => resolve(), { once: true });
    probe.srcdoc = srcdoc;
  });
  const doc = probe.contentDocument;
  if (!doc) throw new Error("the probe frame has no document");
  const statuses = () =>
    Array.from(doc.fonts)
      .filter((face) => face.family === "preview")
      .map((face) => face.status);
  if (expectFont) await vi.waitFor(() => expect(statuses()).toEqual(["loaded"]));
  const heading = doc.querySelector("h1");
  if (!heading) throw new Error("the specimen has no heading");
  const range = doc.createRange();
  range.selectNodeContents(heading);
  return { width: range.getBoundingClientRect().width, faces: statuses().length };
}

function frame(): HTMLIFrameElement | null {
  return container.querySelector<HTMLIFrameElement>('iframe[data-testid="font-file-preview"]');
}

function loading(): Element | null {
  return container.querySelector('[data-testid="file-preview-loading"]');
}

/** Lets the decode's state update land inside act, so React does not report it as outside tests. */
async function settle(check: () => void): Promise<void> {
  await vi.waitFor(async () => {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    check();
  });
}

async function shownFrame(): Promise<HTMLIFrameElement> {
  await settle(() => expect(frame()).not.toBeNull());
  const element = frame();
  if (!element) throw new Error("the specimen frame is not rendered");
  return element;
}

describe("loadFontDataUrl", () => {
  it.each(Object.entries(KATEX_FONT_FILES))("accepts a %s font", async (_format, path) => {
    const font = await readFont(path);
    const url = await loadFontDataUrl(font, new AbortController().signal);
    expect(url.startsWith(DATA_URL_PREFIX)).toBe(true);
    expect(atob(url.slice(DATA_URL_PREFIX.length)).length).toBe(font.byteLength);
  });

  it("refuses damaged bytes and a truncated font", async () => {
    const ttf = await readFont(KATEX_FONT_FILES.ttf);
    for (const bytes of [DAMAGED_FONT_BYTES, ttf.slice(0, 100)]) {
      const error = await loadFontDataUrl(bytes, new AbortController().signal).catch(
        (cause: unknown) => cause,
      );
      expect(error).toBeInstanceOf(PreviewError);
      expect((error as PreviewError).code).toBe("fontDamaged");
    }
  });

  it("stops when the signal aborts", async () => {
    const ttf = await readFont(KATEX_FONT_FILES.ttf);
    const controller = new AbortController();
    const pending = loadFontDataUrl(ttf, controller.signal);
    controller.abort();
    const error = await pending.catch((cause: unknown) => cause);
    expect((error as Error).name).toBe("AbortError");
  });

  it("accepts a font padded past the preview cap", async () => {
    const ttf = await readFont(KATEX_FONT_FILES.ttf);
    const padded = padFont(ttf, FONT_PREVIEW_MAX_BYTES + 1);
    expect(padded.byteLength).toBe(FONT_PREVIEW_MAX_BYTES + 1);
    const url = await loadFontDataUrl(padded, new AbortController().signal);
    expect(url.startsWith(DATA_URL_PREFIX)).toBe(true);
  });
});

describe("FontSpecimen", () => {
  it("shows Loading, then the specimen in a sandboxed frame", async () => {
    const ttf = await readFont(KATEX_FONT_FILES.ttf);
    renderSpecimen(ttf);
    expect(loading()).not.toBeNull();
    const element = await shownFrame();
    expect(loading()).toBeNull();
    expect(element.title).toBe("face.ttf");
    expect(element.getAttribute("sandbox")).toBe("");
    const document = element.getAttribute("srcdoc") ?? "";
    expect(document).toContain("Content-Security-Policy");
    expect(document).toContain("@font-face");
    expect(document).toContain("Font preview");
    expect(document.split(SAMPLE).length - 1).toBe(5);
  });

  it("applies the font under the policy", async () => {
    const ttf = await readFont(KATEX_FONT_FILES.ttf);
    const dataUrl = await loadFontDataUrl(ttf, new AbortController().signal);
    const withFont = fontSpecimenDocument({
      dataUrl,
      colorScheme: "light",
      background: "#fff",
      foreground: "#000",
      heading: "Font preview",
      sample: SAMPLE,
    });
    const withoutFont = withFont.replace(/@font-face\{[^}]*\}/, "");
    expect(withoutFont).not.toContain("@font-face");

    const first = await measureHeading(withFont, true);
    const second = await measureHeading(withoutFont, false);
    expect(first.faces).toBe(1);
    expect(second.faces).toBe(0);
    expect(first.width).not.toBe(second.width);
  });

  it("shows a damaged font with Download and no Try again, then follows new bytes", async () => {
    const ttf = await readFont(KATEX_FONT_FILES.ttf);
    const woff2 = await readFont(KATEX_FONT_FILES.woff2);
    renderSpecimen(DAMAGED_FONT_BYTES);
    await settle(() =>
      expect(container.querySelector('[data-testid="font-file-preview-failure"]')).not.toBeNull(),
    );
    const failure = container.querySelector('[data-testid="font-file-preview-failure"]');
    expect(failure?.textContent).toContain("The font is damaged or unsupported");
    expect(failure?.textContent).toContain("Download");
    expect(failure?.textContent).not.toContain("Try again");

    renderSpecimen(ttf);
    expect(loading()).not.toBeNull();
    const first = (await shownFrame()).getAttribute("srcdoc");

    renderSpecimen(woff2);
    const second = (await shownFrame()).getAttribute("srcdoc");
    expect(second).toContain("@font-face");
    expect(second).not.toBe(first);
  });
});
