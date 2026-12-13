// Ported from t3code (MIT), apps/web/src/components/files/PdfViewer.browser.test.tsx @ 5769aab5. See ../LICENSE.t3code
/* oxlint-disable max-nested-callbacks, react-perf/jsx-no-new-function-as-prop -- polling an assertion inside a test inside its suite nests four callbacks; the test host renders each case with its own handlers */
import type { QueryClient } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { commands, page, userEvent } from "vitest/browser";
import { formatFileSize } from "@/utils/format-file-size";
import { InMemoryFileSession } from "../../file/testing";
import type { FileHandle } from "../../file/handle";
import { PdfPreview } from "./pdf-panel.web";
import { newQueryClient, openHandle, PdfTestHost } from "./pdf-test-host";
import { PdfViewer } from "./pdf-viewer.web";
import { cmapPdf, planningPdf, testPdf } from "./test-pdfs";

const CAP = 4096;

let root: Root;
let container: HTMLDivElement;
let queryClient: QueryClient;
let handles: FileHandle[] = [];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  queryClient = newQueryClient();
  container = document.createElement("div");
  // A pane has a definite size; the pages scroll inside it.
  container.style.cssText = "display:flex;flex-direction:column;width:500px;height:600px";
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  act(() => root.unmount());
  container.remove();
  queryClient.clear();
  for (const handle of handles) handle.dispose();
  handles = [];
  // A failing test still has to release the context-wide route.
  await commands.stopRequestRecording().catch(() => undefined);
  vi.unstubAllGlobals();
});

async function mount(node: ReactNode) {
  await act(async () => root.render(<PdfTestHost client={queryClient}>{node}</PdfTestHost>));
}

async function open(session: InMemoryFileSession, name: string) {
  const handle = await openHandle(session, name);
  handles.push(handle);
  return handle;
}

function viewer(bytes: Uint8Array, title = "Planning PDF") {
  return (
    <PdfViewer
      bytes={bytes}
      title={title}
      positionKey={`host:/repo/${title}`}
      attempt={0}
      onRetry={() => {}}
      failureActions={null}
    />
  );
}

const region = () => document.querySelector<HTMLElement>('[data-testid="pdf-file-preview"]')!;
const canvas = (number: number) =>
  region().querySelector<HTMLElement>(`canvas[aria-label="Page ${number}"]`)!;
const pdfFailure = () => document.querySelector('[data-testid="file-preview-failure"]');
const findInput = () => page.getByRole("textbox", { name: "Find in pane" });

describe("pdf viewer", () => {
  test("fits the width, then finds split and rotated text and jumps to its page", async () => {
    await mount(viewer(testPdf()));
    await expect.element(page.getByText("1 / 2 pages"), { timeout: 10_000 }).toBeVisible();
    // Fit width follows the measured viewport, which settles once the scrollbar appears.
    await vi.waitFor(() => {
      expect(canvas(1).getBoundingClientRect().width).toBe(region().clientWidth - 32);
      expect(region().scrollWidth).toBe(region().clientWidth);
    });
    // The page paints off screen and is copied in; a blank visible canvas still has its size.
    await vi.waitFor(() => {
      const painted = canvas(1) as HTMLCanvasElement;
      const pixels = painted
        .getContext("2d")!
        .getImageData(0, 0, painted.width, painted.height).data;
      // A blank canvas reads transparent black, or opaque black once the viewer's alpha:false
      // context exists, so the page must show both its white background and its dark text.
      const opaque = Array.from({ length: pixels.length / 4 }, (_, i) => i * 4).filter(
        (index) => pixels[index + 3]! > 0,
      );
      const rgb = (index: number) => [pixels[index]!, pixels[index + 1]!, pixels[index + 2]!];
      expect(opaque.some((index) => rgb(index).every((value) => value > 224))).toBe(true);
      expect(opaque.some((index) => rgb(index).every((value) => value < 128))).toBe(true);
    });

    await expect.element(findInput()).not.toBeInTheDocument();
    region().focus();
    await userEvent.keyboard("{ControlOrMeta>}f{/ControlOrMeta}");
    await expect.element(findInput()).toHaveFocus();
    await userEvent.fill(findInput(), "quarterly outlook");
    await expect.element(page.getByText("1 of 1")).toBeVisible();
    await vi.waitFor(() =>
      expect(
        Array.from(region().querySelectorAll(".pdf-find-match"), (span) => span.textContent),
      ).toEqual(["Quarter", "ly outlook"]),
    );

    await userEvent.fill(findInput(), "budget");
    await expect.element(page.getByText("2 / 2 pages")).toBeVisible();
    await expect.element(page.getByText("1 of 1")).toBeVisible();
    const rotated = await vi.waitFor(() => {
      const span = Array.from(region().querySelectorAll("[data-pdf-text-layer] span")).find(
        (node) => node.textContent === "Budget and risks",
      );
      expect(span).toBeInstanceOf(HTMLElement);
      return span as HTMLElement;
    });
    // The rotated page's text runs top to bottom inside the page, so a selection lands on it.
    const textBounds = rotated.getBoundingClientRect();
    const pageBounds = rotated.closest("[data-pdf-text-layer]")!.getBoundingClientRect();
    expect(textBounds.height).toBeGreaterThan(textBounds.width);
    expect(textBounds.width).toBeGreaterThan(0);
    expect(textBounds.left).toBeGreaterThanOrEqual(pageBounds.left - 1);
    expect(textBounds.top).toBeGreaterThanOrEqual(pageBounds.top - 1);
    expect(textBounds.right).toBeLessThanOrEqual(pageBounds.right + 1);
    expect(textBounds.bottom).toBeLessThanOrEqual(pageBounds.bottom + 1);
    expect(getComputedStyle(rotated).userSelect).toBe("text");
    const range = document.createRange();
    range.selectNodeContents(rotated);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    expect(selection.toString()).toBe("Budget and risks");
    selection.removeAllRanges();

    await userEvent.keyboard("{Escape}");
    await expect.element(findInput()).not.toBeInTheDocument();
    await expect.element(page.getByRole("region", { name: "Planning PDF" })).toHaveFocus();
    await userEvent.keyboard("{ControlOrMeta>}f{/ControlOrMeta}");
    await expect.element(findInput()).toHaveFocus();
    await expect.element(findInput()).toHaveValue("");
  });

  test("offers to load a large PDF, keeps Download on every failure and reports an unavailable PDF separately", async () => {
    const session = new InMemoryFileSession();
    session.put("large.pdf", testPdf(undefined, { paddingBytes: 8192 }));
    const large = await open(session, "large.pdf");
    let downloads = 0;
    const download = () => {
      downloads += 1;
    };
    await mount(
      <PdfPreview
        file={large.file}
        hostId="host"
        cap={CAP}
        positionKey="host:/repo/large.pdf"
        onDownload={download}
      />,
    );
    await expect
      .element(page.getByText("This file is too large to preview", { exact: true }))
      .toBeVisible();
    await expect.element(page.getByText(formatFileSize(large.file.size!))).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Next page" })).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Zoom in" })).not.toBeInTheDocument();
    await userEvent.keyboard("{ControlOrMeta>}f{/ControlOrMeta}");
    await expect.element(findInput()).not.toBeInTheDocument();
    await page.getByTestId("file-preview-download").click();
    expect(downloads).toBe(1);

    await page.getByRole("button", { name: "Load anyway" }).click();
    await expect.element(page.getByText("1 / 2 pages"), { timeout: 10_000 }).toBeVisible();

    // The choice survives a watcher reload: the viewer mounts again and no "too large" view shows.
    const before = region();
    act(() => session.put("large.pdf", testPdf(undefined, { paddingBytes: 9000 })));
    await vi.waitFor(() => {
      expect(pdfFailure()).toBeNull();
      expect(region()).not.toBe(before);
    });
    await expect.element(page.getByText("1 / 2 pages"), { timeout: 10_000 }).toBeVisible();
    expect(pdfFailure()).toBeNull();
  });

  test("shows a deleted PDF with Try again and Download, then opens it again", async () => {
    const session = new InMemoryFileSession();
    session.put("missing.pdf", testPdf());
    const handle = await open(session, "missing.pdf");
    await mount(
      <PdfPreview
        file={handle.file}
        hostId="host"
        cap={CAP * 100}
        positionKey="host:/repo/missing.pdf"
        onDownload={() => {}}
      />,
    );
    await expect.element(page.getByText("1 / 2 pages"), { timeout: 10_000 }).toBeVisible();
    act(() => session.remove("missing.pdf"));
    await expect.element(page.getByText("The file was deleted.")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Try again" })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Load anyway" })).not.toBeInTheDocument();
    await expect.element(page.getByTestId("file-preview-download")).toBeVisible();

    // Stored with no notice, so the only trigger is the click.
    session.put("missing.pdf", testPdf(), { silent: true });
    await page.getByRole("button", { name: "Try again" }).click();
    await expect.element(page.getByText("1 / 2 pages"), { timeout: 10_000 }).toBeVisible();
  });

  test("shows a failed read with Try again and Download, then opens the PDF", async () => {
    const session = new InMemoryFileSession();
    session.put("broken.pdf", testPdf());
    const handle = await open(session, "broken.pdf");
    session.failNextRead("boom");
    await mount(
      <PdfPreview
        file={handle.file}
        hostId="host"
        cap={CAP * 100}
        positionKey="host:/repo/broken.pdf"
        onDownload={() => {}}
      />,
    );
    await expect.element(page.getByText("boom")).toBeVisible();
    await expect.element(page.getByTestId("file-preview-download")).toBeVisible();
    await page.getByRole("button", { name: "Try again" }).click();
    await expect.element(page.getByText("1 / 2 pages"), { timeout: 10_000 }).toBeVisible();
  });

  // locked.pdf is from t3code (MIT), apps/web/test/fixtures/file-passwords. Password: "open me".
  test("asks for the password, rejects a wrong one, then opens the PDF", async () => {
    const response = await fetch(new URL("./fixtures/locked.pdf", import.meta.url));
    await mount(viewer(new Uint8Array(await response.arrayBuffer()), "Locked PDF"));
    await expect.element(page.getByText("Enter the password to open this file")).toBeVisible();
    await userEvent.fill(page.getByTestId("file-preview-password-input"), "wrong");
    await page.getByRole("button", { name: "Unlock" }).click();
    await expect.element(page.getByText("The password is incorrect")).toBeVisible();
    await userEvent.fill(page.getByTestId("file-preview-password-input"), "open me");
    await page.getByRole("button", { name: "Unlock" }).click();
    await expect.element(page.getByText("1 / 1 page"), { timeout: 10_000 }).toBeVisible();
    await vi.waitFor(() => {
      const spans = Array.from(region().querySelectorAll("[data-pdf-text-layer] span"));
      expect(spans.map((span) => span.textContent)).toContain("Unlocked PDF");
    });
  });

  test("keeps a workspace PDF's page, offset and zoom when a new revision reloads it", async () => {
    container.style.width = "320px";
    const session = new InMemoryFileSession();
    session.put("planning.pdf", planningPdf());
    const planning = await open(session, "planning.pdf");
    const props = {
      hostId: "host",
      cap: CAP * 100,
      onDownload: () => {},
    };
    await mount(
      <PdfPreview file={planning.file} positionKey="host:/repo/planning.pdf" {...props} />,
    );
    await expect.element(page.getByText("1 / 3 pages", { exact: true })).toBeVisible();
    const offset = () =>
      region().getBoundingClientRect().top - canvas(2).getBoundingClientRect().top;
    await page.getByRole("button", { name: "Zoom in", exact: true }).click();
    await page.getByRole("button", { name: "Next page", exact: true }).click();
    await expect.element(page.getByText("2 / 3 pages", { exact: true })).toBeVisible();
    const zoom = container.textContent!.match(/\d+%/)![0];
    const top = region().scrollTop + 100;
    await act(async () => {
      const scrolled = new Promise((resolve) =>
        region().addEventListener("scroll", resolve, { once: true }),
      );
      region().scrollTo({ top, left: 80 });
      await scrolled;
    });
    const savedOffset = offset();

    // A taller first page moves page 2, so only a page-relative restore lands on the same spot.
    const before = region();
    act(() =>
      session.put(
        "planning.pdf",
        planningPdf(["Quarterly outlook", "Delivery milestones", "Updated budget"], 500),
      ),
    );
    await vi.waitFor(() => expect(region()).not.toBe(before));
    await expect.element(page.getByText("2 / 3 pages", { exact: true })).toBeVisible();
    expect(container.textContent).toContain(zoom);
    expect(region().scrollLeft).toBe(80);
    expect(offset()).toBeCloseTo(savedOffset, 0);

    session.put("another.pdf", planningPdf());
    const another = await open(session, "another.pdf");
    await mount(<PdfPreview file={another.file} positionKey="host:/repo/another.pdf" {...props} />);
    await expect.element(page.getByText("1 / 3 pages", { exact: true })).toBeVisible();
    expect(container.textContent).toContain("Fit width");
    expect(region().scrollTop).toBe(0);
  });

  test("renders text that needs a copied CMap from this origin", async () => {
    await commands.startRequestRecording(location.origin);
    await mount(viewer(cmapPdf(), "CMap PDF"));
    await expect.element(page.getByText("1 / 1 page"), { timeout: 10_000 }).toBeVisible();
    await vi.waitFor(() => {
      const spans = Array.from(region().querySelectorAll("[data-pdf-text-layer] span"));
      expect(spans.map((span) => span.textContent)).toContain("日本");
    });
    const { sameOrigin, external } = await commands.stopRequestRecording();
    expect(sameOrigin.some((url) => url.endsWith("/pdfjs/cmaps/UniJIS-UCS2-H.bcmap"))).toBe(true);
    expect(external).toEqual([]);
  });

  test("opens only web links and jumps to the page of an internal link", async () => {
    // The two pages are objects 3 and 5 and the fonts 7 and 8, so the annotations are 9 to 11.
    const link = (rect: string, action: string) =>
      `<< /Type /Annot /Subtype /Link /Rect [${rect}] /Border [0 0 0] ${action} >>`;
    const pdf = testPdf(
      [
        {
          box: "0 0 612 140",
          rotate: 0,
          text: "BT /F1 24 Tf 30 70 Td (Links) Tj ET",
          annots: "9 0 R 10 0 R 11 0 R",
        },
        { box: "0 0 612 792", rotate: 0, text: "BT /F1 24 Tf 30 700 Td (Second) Tj ET" },
      ],
      {
        extraObjects: [
          link("10 10 100 40", "/A << /S /URI /URI (https://example.com) >>"),
          link("120 10 220 40", "/A << /S /URI /URI (javascript:alert(1)) >>"),
          link("240 10 340 40", "/Dest [5 0 R /Fit]"),
        ],
      },
    );
    // Its own title: the viewer remembers the place of each title.
    await mount(viewer(pdf, "Links PDF"));
    await expect.element(page.getByText("1 / 2 pages"), { timeout: 10_000 }).toBeVisible();
    await expect.element(page.getByRole("link", { name: "Page 2" })).toBeVisible();
    const anchors = Array.from(region().querySelectorAll("a"));
    // pdf.js normalises the address of a link.
    expect(anchors.map((anchor) => anchor.getAttribute("href"))).toEqual([
      "https://example.com/",
      "#page=2",
    ]);
    expect(anchors[0]!.getAttribute("rel")).toBe("noopener noreferrer");
    await page.getByRole("link", { name: "Page 2" }).click();
    await expect.element(page.getByText("2 / 2 pages")).toBeVisible();
  });
});
