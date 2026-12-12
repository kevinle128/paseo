// Ported from t3code (MIT), apps/web/src/components/files/AttachmentFilePreview.browser.test.tsx @ 5769aab5. See ../LICENSE.t3code
import React, { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commands, page } from "vitest/browser";
import { i18n } from "@/i18n/i18next";
import { DelimitedTablePreview } from "./table-preview.web";

declare module "vitest/browser" {
  interface BrowserCommands {
    blockRequests(fragment: string): Promise<void>;
    unblockRequests(): Promise<void>;
  }
}

let root: Root;
let container: HTMLDivElement;

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.stubGlobal("React", React);
  // The worker updates the table on its own schedule, so the test waits for what the user sees.
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
  container = document.createElement("div");
  container.style.cssText = "display:flex;flex-direction:column;width:800px;height:480px";
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  root.unmount();
  container.remove();
  vi.unstubAllGlobals();
});

const HOST = { id: "host-1", label: "Host" };

function renderTable(path: string, text: string) {
  root.render(
    createElement(DelimitedTablePreview, {
      text,
      params: { path },
      workspaceId: "workspace-1",
      host: HOST,
    }),
  );
}

const COLD_WORKER_TIMEOUT = { timeout: 10_000 };

describe("DelimitedTablePreview", () => {
  it("labels the counts of two.csv in the status line", async () => {
    renderTable("two.csv", "name,count\nAda,1\nGrace,2\n");

    const status = page.getByTestId("table-preview-status");
    await expect.element(status, COLD_WORKER_TIMEOUT).toHaveTextContent(/ [KM]?B$/);
    await expect.element(status).toHaveTextContent("2 rows · 2 columns ·");
    await expect.element(page.getByRole("cell", { name: "Grace", exact: true })).toBeVisible();
  });

  it("shows the engine failure when the worker cannot load, and the table after Try again", async () => {
    await commands.blockRequests("workers/large-text.js");
    try {
      renderTable("two.csv", "name,count\nAda,1\nGrace,2\n");

      await expect
        .element(page.getByRole("alert"), COLD_WORKER_TIMEOUT)
        .toHaveTextContent("The preview engine could not be loaded");
      await expect.element(page.getByRole("button", { name: "Download" })).toBeVisible();
    } finally {
      await commands.unblockRequests();
    }

    await page.getByRole("button", { name: "Try again" }).click();

    await expect
      .element(page.getByRole("cell", { name: "Grace", exact: true }), COLD_WORKER_TIMEOUT)
      .toBeVisible();
    await expect
      .element(page.getByTestId("table-preview-status"), COLD_WORKER_TIMEOUT)
      .toHaveTextContent("2 rows · 2 columns ·");
  });

  it("says that an empty file is empty", async () => {
    renderTable("empty.csv", "");

    await expect
      .element(page.getByTestId("table-preview-status"), COLD_WORKER_TIMEOUT)
      .toHaveTextContent("0 rows · 0 columns · 0 bytes");
    await expect.element(page.getByText("This file is empty.")).toBeVisible();
  });
});
