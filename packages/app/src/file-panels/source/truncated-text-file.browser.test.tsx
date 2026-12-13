import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { i18n } from "@/i18n/i18next";
import { TruncatedTextFile } from "./panel";
import {
  clearHostSession,
  CountingSession,
  createHarness,
  logBytes,
  openFile,
  panelProps,
  seedHostSession,
  type PanelHarness,
} from "./panel-testing";

const IGNORE_VIEW = () => {};
const TIMEOUT = { timeout: 15_000 };

let harness: PanelHarness;

beforeEach(async () => {
  // The panel reads only while the window has focus, and the test page is not focused by default.
  await userEvent.click(document.body);
  await i18n.changeLanguage("en");
  seedHostSession(true);
  harness = createHarness();
});

afterEach(() => {
  harness.unmount();
  clearHostSession();
});

function mount(file: ReturnType<typeof openFile>, path: string) {
  harness.render(
    <TruncatedTextFile {...panelProps(file, path)} view="source" onViewChange={IGNORE_VIEW} />,
  );
}

function shownText(): string {
  return harness.container.textContent ?? "";
}

describe("the first MiB of a large text file", () => {
  it("shows the first MiB with the notice and Download, and follows a change", async () => {
    const session = new CountingSession();
    const file = openFile(session, "a.log", logBytes(30_000));
    mount(file, "a.log");

    await vi.waitFor(() => expect(shownText()).toContain("Entry 1:"), TIMEOUT);
    expect(shownText()).toContain("Preview limited to the first 1 MB of a 2.9 MB file.");
    expect(shownText()).not.toContain("Entry 30000:");
    await expect.element(page.getByTestId("file-preview-download")).toBeVisible();

    session.put("a.log", logBytes(30_000, "Fresh"));

    await vi.waitFor(() => expect(shownText()).toContain("Fresh 1:"), TIMEOUT);
  });

  it("shows a GBK file as its text", async () => {
    const session = new CountingSession();
    const file = openFile(
      session,
      "a.txt",
      Uint8Array.from([0x2f, 0x2f, 0x20, 0xd6, 0xd0, 0xce, 0xc4, 0x0a]),
      { kind: "binary", mimeType: "application/octet-stream" },
    );
    mount(file, "a.txt");

    await vi.waitFor(() => expect(shownText()).toContain("// 中文"), TIMEOUT);
    // The range held the whole file, so nothing was cut off.
    expect(shownText()).not.toContain("Preview limited");
  });

  it("offers Download when the read fails", async () => {
    const session = new CountingSession();
    const file = openFile(session, "a.log", logBytes(30_000));
    session.failNextRangeRead("boom");
    mount(file, "a.log");

    await expect.element(page.getByText("boom")).toBeVisible();
    await expect.element(page.getByTestId("file-preview-download")).toBeVisible();
  });

  it("shows a UTF-16 text file as binary, with Download and no Try again", async () => {
    const session = new CountingSession();
    const utf16 = Uint8Array.from([0x68, 0, 0x65, 0, 0x6c, 0, 0x6c, 0, 0x6f, 0]);
    const file = openFile(session, "u.txt", utf16, {
      kind: "binary",
      mimeType: "application/octet-stream",
    });
    mount(file, "u.txt");

    await expect
      .element(page.getByRole("alert"), TIMEOUT)
      .toHaveTextContent("This file contains binary data.");
    await expect.element(page.getByTestId("file-preview-download")).toBeVisible();
    expect(shownText()).not.toContain("Try again");
  });
});
