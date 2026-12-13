// Ported from t3code (MIT), apps/web/src/components/files/AttachmentFilePreview.office.browser.test.tsx @ 5769aab5. See ../LICENSE.t3code
/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- the test host renders each case with its own handlers */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PluginFile } from "@getpaseo/plugin/client";
import JSZip from "jszip";
import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { i18n } from "@/i18n/i18next";
import { FileHandle } from "../../file/handle";
import { InMemoryFileSession } from "../../file/testing";
import { DocxPreview } from "./docx-panel.web";
import { OpenXmlViewer } from "./open-xml-viewer.web";
import { WordDocumentView } from "./word-document-view.web";

const WORD_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const MAIN_PART =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";

let root: Root;
let container: HTMLDivElement;
let queryClient: QueryClient;

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement("div");
  // A pane has a definite size; the page column scrolls inside it.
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

function page(number: number): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[aria-label="Page ${number}"]`);
}

/** What a reader can select on the page: the transparent text layer over its canvas. */
function pageText(number: number): string {
  return page(number)?.querySelector("[data-office-text-layer]")?.textContent ?? "";
}

async function press(id: string) {
  const button = byTestId(id);
  if (!button) throw new Error(`${id} is not rendered`);
  await act(async () => button.click());
}

async function submitPassword(password: string) {
  const input = byTestId("file-preview-password-input");
  if (!input) throw new Error("The password field is not rendered");
  await userEvent.fill(input, password);
  await press("file-preview-password-submit");
}

function mountViewer(bytes: Uint8Array) {
  return mount(
    <OpenXmlViewer
      bytes={bytes}
      kind="docx"
      Viewer={WordDocumentView}
      fitToWidth
      attempt={0}
      onRetry={() => {}}
      failureActions={null}
    />,
  );
}

// locked.docx is the encrypted fixture from t3code (MIT, see ../LICENSE.t3code).
async function lockedDocument(): Promise<Uint8Array> {
  const response = await fetch(new URL("./test-fixtures/locked.docx", import.meta.url));
  return new Uint8Array(await response.arrayBuffer());
}

// The archive t3code builds for this case has `<Types>` with no namespace and no override for the
// main part, which the real engine rejects as an invalid package. The declared namespace and the
// main part override are the only differences.
async function tableReport(pages: number): Promise<Uint8Array> {
  const paragraph = (text: string) =>
    `<w:p><w:pPr><w:spacing w:after="120"/><w:jc w:val="left"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Calibri"/><w:sz w:val="22"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  const row = `<w:tr>${Array.from({ length: 5 }, () => `<w:tc><w:tcPr><w:tcW w:w="1800"/></w:tcPr>${paragraph("report entry")}</w:tc>`).join("")}</w:tr>`;
  const body = Array.from(
    { length: pages },
    (_, index) => `${paragraph(`page ${index + 1}`)}<w:tbl>${row.repeat(10)}</w:tbl>`,
  ).join("");
  return (
    new JSZip()
      .file(
        "word/document.xml",
        `<w:document xmlns:w="${WORD_NS}"><w:body>${body}</w:body></w:document>`,
      )
      .file(
        "_rels/.rels",
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
      )
      .file(
        "[Content_Types].xml",
        `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="${MAIN_PART}"/></Types>`,
      )
      // Binary media must not consume the document's markup budget.
      .file("word/media/image.png", new Uint8Array(2_500_000))
      .generateAsync({ type: "uint8array", compression: "DEFLATE" })
  );
}

/** One page per text: every page after the first starts with a page break. */
async function smallDocument(...texts: string[]): Promise<Uint8Array> {
  const paragraphs = texts
    .map(
      (text, index) =>
        `<w:p>${index > 0 ? '<w:r><w:br w:type="page"/></w:r>' : ""}<w:r><w:t>${text}</w:t></w:r></w:p>`,
    )
    .join("");
  return new JSZip()
    .file(
      "[Content_Types].xml",
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${MAIN_PART}"/></Types>`,
    )
    .file(
      "_rels/.rels",
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    )
    .file(
      "word/document.xml",
      `<w:document xmlns:w="${WORD_NS}"><w:body>${paragraphs}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`,
    )
    .generateAsync({ type: "uint8array" });
}

function openFile(bytes: Uint8Array): {
  session: InMemoryFileSession;
  file: PluginFile;
  dispose: () => void;
} {
  const session = new InMemoryFileSession();
  session.put("report.docx", bytes, { silent: true });
  const handle = new FileHandle(
    session,
    { cwd: "/repo", path: "report.docx" },
    "/repo/report.docx",
  );
  handle.setObserving(true);
  return { session, file: handle.file, dispose: () => handle.dispose() };
}

describe("Word viewer", () => {
  test("shows every page of a table-heavy 100 block report, whole and not limited", async () => {
    await mountViewer(await tableReport(100));

    // The details row reads "<n> pages" with no "+" once layout has finished.
    let total = 0;
    await vi.waitFor(
      () => {
        const match = /(\d+) pages · Fit to width/.exec(container.textContent ?? "");
        expect(match).not.toBeNull();
        total = Number(match?.[1]);
      },
      { timeout: 50_000 },
    );
    expect(total).toBeGreaterThan(1);
    expect(container.textContent).not.toContain("Preview limited");
    expect(container.querySelector('[role="alert"]')).toBeNull();

    // Painted before any scroll: a page that leaves the buffer gives its canvas back.
    await vi.waitFor(
      () => expect(page(1)?.querySelector("canvas")?.width ?? 0).toBeGreaterThan(0),
      {
        timeout: 30_000,
      },
    );

    const scroller = container.querySelector<HTMLElement>("[data-office-pages]");
    if (!scroller) throw new Error("The page column is not rendered");
    await vi.waitFor(
      () => expect(container.querySelectorAll('[role="group"]')).toHaveLength(total),
      {
        timeout: 30_000,
      },
    );
    scroller.scrollTop = scroller.scrollHeight;
    await vi.waitFor(() => expect(pageText(total)).toContain("report entry"), { timeout: 30_000 });
    expect(container.textContent).toContain("page 100");
  }, 120_000);

  test("opens a password-protected document after a wrong password", async () => {
    await mountViewer(await lockedDocument());

    await vi.waitFor(() => expect(byTestId("file-preview-password-input")).not.toBeNull(), {
      timeout: 30_000,
    });
    await submitPassword("wrong");
    await vi.waitFor(() =>
      expect(byTestId("file-preview-password")?.textContent).toContain("The password is incorrect"),
    );
    expect(document.activeElement).toBe(byTestId("file-preview-password-input"));

    await submitPassword("open me");
    await vi.waitFor(() => expect(pageText(1)).toContain("Unlocked Word"), { timeout: 50_000 });
  }, 120_000);

  test("a worker failure shows Try again and Download, and Try again opens the file", async () => {
    const { session, file, dispose } = openFile(new Uint8Array([1, 2, 3, 4]));
    let downloads = 0;
    await mount(
      <DocxPreview
        file={file}
        hostId="host"
        cap={50 * 1024 * 1024}
        onDownload={() => {
          downloads += 1;
        }}
      />,
    );

    await vi.waitFor(
      () =>
        expect(byTestId("file-preview-failure")?.textContent).toContain(
          "This is not a readable ZIP archive.",
        ),
      { timeout: 30_000 },
    );
    expect(byTestId("file-preview-failure-action")?.textContent).toBe("Try again");
    expect(byTestId("file-preview-download")).not.toBeNull();
    await press("file-preview-download");
    expect(downloads).toBe(1);

    // The same path now holds a document; nothing but the press reads it again.
    session.put("report.docx", await lockedDocument(), { silent: true });
    await press("file-preview-failure-action");
    await vi.waitFor(() => expect(byTestId("file-preview-password-input")).not.toBeNull(), {
      timeout: 30_000,
    });
    await submitPassword("open me");
    await vi.waitFor(() => expect(pageText(1)).toContain("Unlocked Word"), { timeout: 50_000 });
    dispose();
  }, 120_000);

  test("a file over the cap waits for Load anyway, then shows its pages", async () => {
    const bytes = await smallDocument("Small Word");
    const { file, dispose } = openFile(bytes);
    // The zip is larger than the cap below.
    expect(bytes.length).toBeGreaterThan(1024);
    await mount(<DocxPreview file={file} hostId="host" cap={1024} onDownload={() => {}} />);

    await vi.waitFor(() => expect(byTestId("file-preview-failure-action")).not.toBeNull());
    expect(byTestId("file-preview-failure-action")?.textContent).toBe("Load anyway");
    expect(byTestId("file-preview-download")).not.toBeNull();
    expect(page(1)).toBeNull();

    await press("file-preview-failure-action");
    await vi.waitFor(
      () => expect(page(1)?.querySelector("canvas")?.width ?? 0).toBeGreaterThan(0),
      {
        timeout: 50_000,
      },
    );
    await vi.waitFor(() => expect(pageText(1)).toContain("Small Word"));
    dispose();
  }, 120_000);

  test("changing the language keeps the pages painting", async () => {
    await mountViewer(
      await smallDocument("First page", "Second page", "Third page", "Fourth page", "Last page"),
    );
    await vi.waitFor(
      () => expect(page(1)?.querySelector("canvas")?.width ?? 0).toBeGreaterThan(0),
      { timeout: 50_000 },
    );

    try {
      await act(async () => {
        await i18n.changeLanguage("ja");
      });
      await vi.waitFor(() => expect(container.textContent).toContain("幅に合わせる"), {
        timeout: 30_000,
      });
      // A page that was not painted yet is painted by the engine the viewer opened first.
      const scroller = container.querySelector<HTMLElement>("[data-office-pages]");
      if (!scroller) throw new Error("The page column is not rendered");
      scroller.scrollTop = scroller.scrollHeight;
      // The page labels are translated too, so the last page is found by position.
      const lastPage = () => [...container.querySelectorAll('[role="group"]')].at(-1);
      await vi.waitFor(() => expect(lastPage()?.textContent).toContain("Last page"), {
        timeout: 30_000,
      });
      await vi.waitFor(
        () => expect(lastPage()?.querySelector("canvas")?.width ?? 0).toBeGreaterThan(0),
        { timeout: 30_000 },
      );
      expect(container.textContent).not.toContain("The preview engine was closed");
      expect(container.querySelector('[role="alert"]')).toBeNull();
    } finally {
      await i18n.changeLanguage("en");
    }
  }, 120_000);
});
