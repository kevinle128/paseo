/* oxlint-disable react-perf/jsx-no-new-function-as-prop, react-perf/jsx-no-jsx-as-prop -- the test host renders each case with its own handlers */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import JSZip from "jszip";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { PreviewDownloadButton } from "../download-button";
import { bytesKey } from "./bytes-key";
import { OpenXmlViewer } from "./open-xml-viewer.web";
import { PresentationView } from "./presentation-view.web";
import { darkPixels } from "./test-fixtures/dark-pixels";
import { buildDeck } from "./test-fixtures/deck";

let root: Root;
let container: HTMLDivElement;
let queryClient: QueryClient;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement("div");
  // A pane has a definite size; the slide column scrolls inside it.
  container.style.cssText = "display:flex;flex-direction:column;width:900px;height:700px";
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  queryClient.clear();
  vi.unstubAllGlobals();
});

async function mount(node: ReactNode) {
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>{node}</I18nextProvider>
      </QueryClientProvider>,
    ),
  );
}

function byTestId(id: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
}

function slide(number: number): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[aria-label="Slide ${number}"]`);
}

async function press(id: string) {
  const button = byTestId(id);
  if (!button) throw new Error(`${id} is not rendered`);
  await act(async () => button.click());
}

function isDisabled(id: string): boolean {
  const button = byTestId(id);
  return (
    button?.getAttribute("aria-disabled") === "true" || button?.hasAttribute("disabled") === true
  );
}

function viewer(bytes: Uint8Array, attempt: number, onRetry: () => void, onDownload: () => void) {
  return (
    <OpenXmlViewer
      key={bytesKey(bytes)}
      bytes={bytes}
      kind="pptx"
      Viewer={PresentationView}
      fitToWidth
      attempt={attempt}
      onRetry={onRetry}
      failureActions={<PreviewDownloadButton onPress={onDownload} />}
    />
  );
}

/** The deck with its main part removed: the prepare worker rejects it as not Office Open XML. */
async function deckWithoutMainPart(): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(await buildDeck());
  zip.remove("ppt/presentation.xml");
  return zip.generateAsync({ type: "uint8array" });
}

describe("PowerPoint viewer", () => {
  test("shows the slides, their position, notes and the hidden slide", async () => {
    await mount(
      viewer(
        await buildDeck(),
        0,
        () => {},
        () => {},
      ),
    );

    await vi.waitFor(() => expect(container.textContent).toContain("2 slides · Fit to width"), {
      timeout: 50_000,
    });
    expect(byTestId("presentation-position")?.textContent).toBe("Slide 1 of 2");
    expect(isDisabled("presentation-previous")).toBe(true);
    await vi.waitFor(
      () => {
        const canvas = slide(1)?.querySelector("canvas");
        expect(canvas?.width ?? 0).toBeGreaterThan(0);
        expect(canvas ? darkPixels(canvas) : 0).toBeGreaterThan(20_000);
      },
      { timeout: 50_000 },
    );
    const note = container.querySelector('[role="note"]');
    expect(note?.textContent).toBe("Say hello first");
    expect(note?.getAttribute("aria-label")).toBe("Speaker notes");
    expect(container.textContent).toContain("Hidden slide");
    expect(slide(2)?.querySelector("[data-hidden-slide-veil]")).not.toBeNull();
    expect(container.querySelector('[role="alert"]')).toBeNull();
  }, 120_000);

  test("Next and Previous move the position", async () => {
    await mount(
      viewer(
        await buildDeck(),
        0,
        () => {},
        () => {},
      ),
    );
    await vi.waitFor(() => expect(byTestId("presentation-position")).not.toBeNull(), {
      timeout: 50_000,
    });

    await press("presentation-next");
    expect(byTestId("presentation-position")?.textContent).toBe("Slide 2 of 2");
    expect(isDisabled("presentation-next")).toBe(true);
    await press("presentation-previous");
    expect(byTestId("presentation-position")?.textContent).toBe("Slide 1 of 2");
  }, 120_000);

  test("a deck that fails to prepare shows Try again and Download, and Try again opens the deck", async () => {
    let downloads = 0;
    const retry = vi.fn();
    const broken = await deckWithoutMainPart();
    const valid = await buildDeck();
    const download = () => {
      downloads += 1;
    };
    await mount(viewer(broken, 0, retry, download));

    await vi.waitFor(
      () =>
        expect(byTestId("file-preview-failure")?.textContent).toContain(
          "This is not a valid Office Open XML file.",
        ),
      { timeout: 50_000 },
    );
    expect(byTestId("file-preview-failure-action")?.textContent).toBe("Try again");
    await press("file-preview-download");
    expect(downloads).toBe(1);

    // The panel reads again on Try again; a new byte array mounts a fresh shell.
    await press("file-preview-failure-action");
    expect(retry).toHaveBeenCalledTimes(1);
    await mount(viewer(valid, 1, retry, download));
    await vi.waitFor(
      () => expect(byTestId("presentation-position")?.textContent).toBe("Slide 1 of 2"),
      {
        timeout: 50_000,
      },
    );
  }, 120_000);
});
