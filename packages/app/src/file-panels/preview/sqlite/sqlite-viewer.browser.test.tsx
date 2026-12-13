// Ported from t3code (MIT), apps/web/src/components/files/AttachmentFilePreview.browser.test.tsx @ 5769aab5. See ../LICENSE.t3code
import { useCallback, useState } from "react";
import { cleanup, render } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commands, page, userEvent } from "vitest/browser";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { loadSqlJs } from "@/file-preview/engines/preview-engines";
import { i18n } from "@/i18n/i18next";
import { PreviewDownloadButton } from "../download-button";
import { SqliteViewer } from "./sqlite-viewer.web";

declare module "vitest/browser" {
  interface BrowserCommands {
    blockRequests(fragment: string): Promise<void>;
    unblockRequests(): Promise<void>;
  }
}

const noop = () => {};
const downloadAction = <PreviewDownloadButton onPress={noop} />;

beforeEach(async () => {
  await i18n.changeLanguage("en");
});

afterEach(async () => {
  cleanup();
  await commands.unblockRequests();
});

async function databaseBytes(sql: string): Promise<Uint8Array> {
  const SQL = await loadSqlJs();
  const database = new SQL.Database();
  database.run(sql);
  const exported = database.export();
  database.close();
  return exported;
}

function viewer(bytes: Uint8Array, attempt = 0, onRetry = noop) {
  return (
    <CoreRegistriesProvider>
      <I18nextProvider i18n={i18n}>
        <SqliteViewer
          bytes={bytes}
          name="orders.sqlite"
          attempt={attempt}
          onRetry={onRetry}
          failureActions={downloadAction}
        />
      </I18nextProvider>
    </CoreRegistriesProvider>
  );
}

/** Owns the Try again count as the panel does: the button raises it and the viewer opens again. */
function RetryHarness({ bytes, firstAttempt }: { bytes: Uint8Array; firstAttempt: number }) {
  const [attempt, setAttempt] = useState(firstAttempt);
  const retry = useCallback(() => setAttempt((count) => count + 1), []);
  return viewer(bytes, attempt, retry);
}

const texts = (container: HTMLElement, selector: string) =>
  [...container.querySelectorAll(selector)].map((node) => node.textContent);

const ORDERS = `
  CREATE TABLE sqliteData (price INTEGER, quantity INTEGER, total INTEGER GENERATED ALWAYS AS (price * quantity) STORED, doubled INTEGER GENERATED ALWAYS AS (price * 2) VIRTUAL);
  INSERT INTO sqliteData (price, quantity) VALUES (7, 3);
  CREATE TABLE zzInventory (stock INTEGER);
  INSERT INTO zzInventory VALUES (42);
`;

describe("the SQLite viewer", () => {
  it.each([1280])(
    "shows generated SQLite columns and retains picker focus at %i px",
    async (width) => {
      await page.viewport(width, 800);
      try {
        const { container } = render(viewer(await databaseBytes(ORDERS)));

        await vi.waitFor(
          () => expect(texts(container, "th")).toEqual(["price", "quantity", "total", "doubled"]),
          { timeout: 10_000 },
        );
        expect(texts(container, "td")).toEqual(["7", "3", "21", "14"]);
        const trigger = container.querySelector<HTMLElement>('[data-testid="sqlite-table-picker"]');
        if (!trigger) throw new Error("The table picker is not rendered");
        expect(trigger.getAttribute("aria-label")).toBe("Table (sqliteData (1 row))");
        trigger.focus();
        await userEvent.keyboard("{Enter}");
        await expect
          .element(page.getByRole("option", { name: "zzInventory (1 row)" }))
          .toBeVisible();
        await userEvent.keyboard("{ArrowDown}{Enter}");
        await vi.waitFor(() => expect(texts(container, "td")).toEqual(["42"]));
        await vi.waitFor(() => expect(document.activeElement).toBe(trigger));
        await userEvent.keyboard("{Enter}");
        await expect
          .element(page.getByRole("option", { name: "zzInventory (1 row)" }))
          .toBeVisible();
        await userEvent.keyboard("{Escape}");
      } finally {
        await page.viewport(1280, 800);
      }
    },
    30_000,
  );

  it("pages rows, keeps the table across a reload, and recovers with Try again", async () => {
    const { container, rerender } = render(
      viewer(
        await databaseBytes(`
          CREATE TABLE t (n INTEGER);
          WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < 120)
          INSERT INTO t SELECT n FROM seq;
          CREATE TABLE u (n INTEGER);
          INSERT INTO u VALUES (1);
        `),
      ),
    );
    const byLabel = (label: string) =>
      container.querySelector<HTMLElement>(`[aria-label="${label}"]`);
    const rangeText = () => container.querySelector('[aria-live="polite"]')?.textContent;

    await vi.waitFor(() => expect(rangeText()).toBe("1–50 of 120"), { timeout: 10_000 });
    expect(byLabel("Previous rows")?.getAttribute("aria-disabled")).toBe("true");
    // Next stays disabled until the page's rows arrive, so wait for them before advancing.
    await vi.waitFor(() => expect(texts(container, "td")[0]).toBe("1"));
    await vi.waitFor(() =>
      expect(byLabel("Next rows")?.getAttribute("aria-disabled")).not.toBe("true"),
    );
    byLabel("Next rows")?.click();
    await vi.waitFor(() => expect(rangeText()).toBe("51–100 of 120"));
    await vi.waitFor(() => expect(texts(container, "td")[0]).toBe("51"));
    expect(byLabel("Previous rows")?.getAttribute("aria-disabled")).not.toBe("true");

    // A reload keeps the table the user picked, and drops the page that no longer exists.
    const picker = container.querySelector<HTMLElement>('[data-testid="sqlite-table-picker"]');
    picker?.focus();
    await userEvent.keyboard("{Enter}");
    await userEvent.click(page.getByRole("option", { name: "u (1 row)" }));
    await vi.waitFor(() => expect(texts(container, "td")).toEqual(["1"]));
    rerender(
      viewer(
        await databaseBytes(`
          CREATE TABLE t (n INTEGER);
          CREATE TABLE u (n INTEGER);
          INSERT INTO u VALUES (1), (2);
        `),
      ),
    );
    await vi.waitFor(() => expect(texts(container, "td")).toEqual(["1", "2"]));
    expect(container.querySelector('[data-testid="sqlite-table-picker"]')?.textContent).toContain(
      "u (2 rows)",
    );

    rerender(viewer(await databaseBytes("CREATE VIEW v AS SELECT 1;")));
    await vi.waitFor(() =>
      expect(container.textContent).toContain("This database has no readable tables."),
    );
    expect(container.querySelector("table")).toBeNull();
  }, 60_000);

  it("shows the engine failure with Try again and Download, then recovers", async () => {
    const bytes = await databaseBytes("CREATE TABLE t (n INTEGER); INSERT INTO t VALUES (7);");
    await commands.blockRequests("workers/sqlite.js?retry=5");
    const { container } = render(<RetryHarness bytes={bytes} firstAttempt={5} />);

    await vi.waitFor(
      () =>
        expect(
          container.querySelector('[data-testid="file-preview-failure"]')?.textContent,
        ).toContain("The preview engine could not be loaded"),
      { timeout: 10_000 },
    );
    expect(container.querySelector('[data-testid="file-preview-download"]')).not.toBeNull();
    await commands.unblockRequests();
    const retry = container.querySelector<HTMLElement>(
      '[data-testid="file-preview-failure-action"]',
    );
    expect(retry?.textContent).toBe("Try again");

    // The retry opens the database again with a new engine URL, which the earlier block does not match.
    retry?.click();
    await vi.waitFor(() => expect(texts(container, "td")).toEqual(["7"]), { timeout: 10_000 });
    expect(container.querySelector('[data-testid="file-preview-failure"]')).toBeNull();
  }, 60_000);

  it("shows the library message for bytes that are not a database, with Try again and Download", async () => {
    const { container } = render(viewer(crypto.getRandomValues(new Uint8Array(4096))));

    await vi.waitFor(
      () =>
        expect(
          container.querySelector('[data-testid="file-preview-failure"]')?.textContent,
        ).toMatch(/not a database/),
      { timeout: 10_000 },
    );
    expect(
      container.querySelector('[data-testid="file-preview-failure-action"]')?.textContent,
    ).toBe("Try again");
    expect(container.querySelector('[data-testid="file-preview-download"]')).not.toBeNull();
  }, 30_000);

  it("cuts long table and column names for display and still reads the table", async () => {
    const longName = "n".repeat(2000);
    const { container } = render(
      viewer(
        await databaseBytes(
          `CREATE TABLE "${longName}" ("${longName}" TEXT); INSERT INTO "${longName}" VALUES ('cell');`,
        ),
      ),
    );

    await vi.waitFor(() => expect(texts(container, "td")).toEqual(["cell"]), { timeout: 10_000 });
    expect(texts(container, "th")).toEqual(["n".repeat(1024)]);
    expect(container.querySelector("table")?.getAttribute("aria-label")).toBe(
      `orders.sqlite: ${"n".repeat(1024)}`,
    );
    const trigger = container.querySelector('[data-testid="sqlite-table-picker"]');
    expect(trigger?.textContent).toBe(`${"n".repeat(1024)} (1 row)`);
  }, 30_000);

  it("shows an unknown row count for a table that cannot be counted and keeps the others", async () => {
    const { container } = render(
      viewer(
        await databaseBytes(`
          CREATE TABLE good (n INTEGER);
          INSERT INTO good VALUES (1);
          CREATE TABLE zbad (n INTEGER);
          INSERT INTO zbad VALUES (1);
          CREATE INDEX zbad_index ON zbad (n);
          PRAGMA writable_schema=ON;
          UPDATE sqlite_schema SET rootpage = (SELECT rootpage FROM sqlite_schema WHERE name = 'zbad_index') WHERE name = 'zbad';
          PRAGMA writable_schema=OFF;
        `),
      ),
    );

    await vi.waitFor(() => expect(texts(container, "td")).toEqual(["1"]), { timeout: 10_000 });
    expect(container.querySelector('[role="status"]')?.textContent).toMatch(/^1 row · /);
    const trigger = container.querySelector<HTMLElement>('[data-testid="sqlite-table-picker"]');
    trigger?.focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("option", { name: "zbad (? rows)" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
  }, 30_000);

  it("stops the worker when the file changes and when the viewer unmounts", async () => {
    const terminate = vi.spyOn(Worker.prototype, "terminate");
    try {
      const { container, rerender, unmount } = render(
        viewer(await databaseBytes("CREATE TABLE t (n INTEGER); INSERT INTO t VALUES (1);")),
      );
      await vi.waitFor(() => expect(texts(container, "td")).toEqual(["1"]), { timeout: 10_000 });
      expect(terminate).not.toHaveBeenCalled();

      rerender(
        viewer(await databaseBytes("CREATE TABLE t (n INTEGER); INSERT INTO t VALUES (2);")),
      );
      await vi.waitFor(() => expect(texts(container, "td")).toEqual(["2"]), { timeout: 10_000 });
      expect(terminate).toHaveBeenCalledTimes(1);

      unmount();
      expect(terminate).toHaveBeenCalledTimes(2);
    } finally {
      terminate.mockRestore();
    }
  }, 30_000);

  it("does not bring back a page that a shrunk table dropped when the table grows again", async () => {
    const rows = (count: number) =>
      databaseBytes(`
        CREATE TABLE t (n INTEGER);
        WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < ${count})
        INSERT INTO t SELECT n FROM seq;
      `);
    const { container, rerender } = render(viewer(await rows(120)));
    const rangeText = () => container.querySelector('[aria-live="polite"]')?.textContent;
    await vi.waitFor(() => expect(rangeText()).toBe("1–50 of 120"), { timeout: 10_000 });
    const nextRows = () => {
      const button = container.querySelector<HTMLElement>('[aria-label="Next rows"]');
      if (!button) throw new Error("Next rows is not rendered");
      return button;
    };
    await userEvent.click(nextRows());
    await vi.waitFor(() => expect(rangeText()).toBe("51–100 of 120"));
    // Next stays disabled until the page's rows arrive, so wait for them before advancing.
    await vi.waitFor(() => expect(texts(container, "td")[0]).toBe("51"));
    await vi.waitFor(() => expect(nextRows().getAttribute("aria-disabled")).not.toBe("true"));
    await userEvent.click(nextRows());
    await vi.waitFor(() => expect(rangeText()).toBe("101–120 of 120"));
    await vi.waitFor(() => expect(texts(container, "td")[0]).toBe("101"));

    rerender(viewer(await rows(10)));
    await vi.waitFor(() => expect(rangeText()).toBe("1–10 of 10"));
    rerender(viewer(await rows(120)));

    await vi.waitFor(() => expect(rangeText()).toBe("1–50 of 120"));
    await vi.waitFor(() => expect(texts(container, "td")[0]).toBe("1"));
  }, 60_000);
});
