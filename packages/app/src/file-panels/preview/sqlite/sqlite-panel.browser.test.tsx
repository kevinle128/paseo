import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { loadSqlJs } from "@/file-preview/engines/preview-engines";
import { i18n } from "@/i18n/i18next";
import { formatFileSize } from "@/utils/format-file-size";
import { FileHandle } from "../../file/handle";
import { InMemoryFileSession } from "../../file/testing";
import { SqliteCappedRead } from "./sqlite-panel.web";

const PATH = "orders.sqlite";
const CAP = 1024;
const noop = () => {};

let queryClient: QueryClient;
let handle: FileHandle | null = null;

beforeEach(async () => {
  await i18n.changeLanguage("en");
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(() => {
  cleanup();
  handle?.dispose();
  handle = null;
  queryClient.clear();
});

async function databaseBytes(value: string): Promise<Uint8Array> {
  const SQL = await loadSqlJs();
  const database = new SQL.Database();
  database.run(`CREATE TABLE notes (body TEXT); INSERT INTO notes VALUES ('${value}');`);
  const exported = database.export();
  database.close();
  return exported;
}

async function openFile(bytes: Uint8Array) {
  const session = new InMemoryFileSession();
  session.put(PATH, bytes);
  const opened = new FileHandle(session, { cwd: "/repo", path: PATH }, `/repo/${PATH}`);
  opened.setObserving(true);
  await vi.waitFor(() => expect(opened.getSnapshot().status).toBe("ready"));
  handle = opened;
  return { session, file: opened.file };
}

const byTestId = (container: HTMLElement, testID: string) =>
  container.querySelector<HTMLElement>(`[data-testid="${testID}"]`);

it("waits for Load anyway before reading a database over the cap", async () => {
  const first = await databaseBytes("first");
  // A one-table export is a few KiB, so it is over the cap.
  expect(first.byteLength).toBeGreaterThan(CAP);
  const { session, file } = await openFile(first);

  const { container } = render(
    <QueryClientProvider client={queryClient}>
      <I18nextProvider i18n={i18n}>
        <CoreRegistriesProvider>
          <SqliteCappedRead file={file} hostId="host" cap={CAP} onDownload={noop} />
        </CoreRegistriesProvider>
      </I18nextProvider>
    </QueryClientProvider>,
  );

  await vi.waitFor(() => expect(byTestId(container, "file-preview-failure")).not.toBeNull());
  const failure = byTestId(container, "file-preview-failure");
  expect(failure?.textContent).toContain("This file is too large to preview");
  expect(failure?.textContent).toContain(formatFileSize(first.byteLength));
  expect(failure?.textContent).toContain("Load anyway");
  expect(byTestId(container, "file-preview-download")).not.toBeNull();
  expect(session.reads).toHaveLength(0);

  byTestId(container, "file-preview-failure-action")?.click();
  await vi.waitFor(
    () =>
      expect([...container.querySelectorAll("td")].map((cell) => cell.textContent)).toEqual([
        "first",
      ]),
    { timeout: 10_000 },
  );
  expect(session.reads).toHaveLength(1);
  expect(session.reads[0]?.maxBytes).toBe(Infinity);

  // A new version of the file is read with the lifted cap, and Load anyway never comes back.
  session.put(PATH, await databaseBytes("second"));
  await vi.waitFor(
    () =>
      expect([...container.querySelectorAll("td")].map((cell) => cell.textContent)).toEqual([
        "second",
      ]),
    { timeout: 10_000 },
  );
  expect(session.reads).toHaveLength(2);
  expect(session.reads[1]?.maxBytes).toBe(Infinity);
  expect(container.textContent).not.toContain("Load anyway");
}, 60_000);
