import React, { useCallback, useMemo, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { i18n } from "@/i18n/i18next";
import { sourceFileBudgets } from "@/constants/resource-budget";
import type { PluginFile, PluginFileEvent } from "@getpaseo/plugin/client";
import { DelimitedTablePreview } from "../preview/delimited/table-preview.web";
import { LARGE_TEXT_MAX_BYTES } from "../preview/limits";
import { LargeTextFile } from "./large-text-file.web";
import { TextFilePanel, type TextFilePanelProps } from "./panel";
import type { TextFileView } from "./toolbar";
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

const COLD_WORKER_TIMEOUT = { timeout: 30_000 };
// Each case waits on a real worker, so it outlives the default test timeout.
const TEST_TIMEOUT = 90_000;

let harness: PanelHarness;

beforeEach(async () => {
  await i18n.changeLanguage("en");
  seedHostSession(true);
  harness = createHarness();
});

afterEach(() => {
  harness.unmount();
  clearHostSession();
});

function row(index: number): string | null {
  return harness.container.querySelector(`[data-preview-row="${index}"]`)?.textContent ?? null;
}

function rowVisible(index: number, text: string) {
  return vi.waitFor(() => expect(row(index)).toContain(text), COLD_WORKER_TIMEOUT);
}

/** The windowed viewer as the panel mounts it, with the view state the panel owns. */
function WindowedPanel(
  props: Omit<React.ComponentProps<NonNullable<typeof LargeTextFile>>, "view" | "onViewChange"> & {
    initialView?: TextFileView;
  },
) {
  const [view, setView] = useState<TextFileView>(props.initialView ?? "preview");
  if (!LargeTextFile) throw new Error("The web build has a windowed viewer");
  return <LargeTextFile {...props} view={view} onViewChange={setView} />;
}

describe("the windowed viewer of the text panel", () => {
  it(
    "shows a large log and follows a change after it loaded",
    async () => {
      const session = new CountingSession();
      const file = openFile(session, "a.log", logBytes(30_000));
      harness.render(<WindowedPanel {...panelProps(file, "a.log")} />);
      await rowVisible(0, "Entry 1:");

      session.put("a.log", logBytes(30_000, "Fresh"));

      await rowVisible(0, "Fresh 1:");
      expect(harness.container.querySelector('[data-testid="file-preview-failure"]')).toBeNull();
    },
    TEST_TIMEOUT,
  );

  it(
    "switches a table between Preview and Source",
    async () => {
      const session = new CountingSession();
      const file = openFile(session, "data.csv", "name,count\nAda,1\nGrace,2\n");
      harness.render(
        <WindowedPanel {...panelProps(file, "data.csv")} preview={DelimitedTablePreview} />,
      );
      await expect
        .element(page.getByRole("columnheader", { name: "name" }), COLD_WORKER_TIMEOUT)
        .toBeVisible();

      await page.getByTestId("file-mode-source").click();
      await rowVisible(0, "name,count");

      await page.getByTestId("file-mode-preview").click();
      await expect
        .element(page.getByRole("columnheader", { name: "name" }), COLD_WORKER_TIMEOUT)
        .toBeVisible();
    },
    TEST_TIMEOUT,
  );

  it(
    "opens Source at the line target",
    async () => {
      const session = new CountingSession();
      const file = openFile(session, "a.log", logBytes(30_000));
      harness.render(<WindowedPanel {...panelProps(file, "a.log", 1000)} initialView="source" />);

      await rowVisible(999, "Entry 1000:");
    },
    TEST_TIMEOUT,
  );

  it(
    "offers Download beside Try again when a windowed read fails",
    async () => {
      const session = new CountingSession();
      const content = logBytes(30_000);
      // A NUL byte after the first range, which the first screen does not read.
      content[200_000] = 0;
      const file = openFile(session, "a.log", content);
      harness.render(<WindowedPanel {...panelProps(file, "a.log")} />);

      await expect
        .element(page.getByRole("alert"), COLD_WORKER_TIMEOUT)
        .toHaveTextContent("This file contains binary data.");
      await expect.element(page.getByRole("button", { name: "Try again" })).toBeVisible();
      await expect.element(page.getByTestId("file-preview-download")).toBeVisible();
    },
    TEST_TIMEOUT,
  );

  it(
    "reloads a file refused for its size once a later stat shows it under the cap",
    async () => {
      const session = new CountingSession();
      const real = openFile(session, "big.log", logBytes(30_000));
      // The stat claims a file past the cap until the test delivers the shrink, after the refusal.
      let size = LARGE_TEXT_MAX_BYTES + 1;
      const listeners = new Set<(event: PluginFileEvent) => void>();
      const file = new Proxy(real, {
        get(target, key) {
          if (key === "size") return size;
          if (key === "watch") {
            return (listener: (event: PluginFileEvent) => void) => {
              listeners.add(listener);
              return () => listeners.delete(listener);
            };
          }
          return Reflect.get(target, key);
        },
      }) as PluginFile;
      harness.render(<WindowedPanel {...panelProps(file, "big.log")} />);

      await expect
        .element(page.getByRole("button", { name: "Load anyway" }), COLD_WORKER_TIMEOUT)
        .toBeVisible();
      expect(session.rangeReads).toBe(0);

      size = real.size;
      for (const listener of Array.from(listeners)) listener({ type: "changed" });

      await rowVisible(0, "Entry 1:");
      expect(harness.container.textContent).not.toContain("Load anyway");
    },
    TEST_TIMEOUT,
  );

  it(
    "stays failed while the file keeps changing, until Try again",
    async () => {
      const session = new CountingSession();
      const content = logBytes(120_000);
      const file = openFile(session, "live.log", content);
      let writing = true;
      const write = () => {
        if (!writing) return;
        session.put("live.log", content);
        requestAnimationFrame(write);
      };
      requestAnimationFrame(write);
      try {
        harness.render(<WindowedPanel {...panelProps(file, "live.log")} />);

        await expect
          .element(page.getByRole("alert"), COLD_WORKER_TIMEOUT)
          .toHaveTextContent("The file changed while it loaded. Try again.");
      } finally {
        // A failed assertion must not leave the writer running into later tests.
        writing = false;
      }
      // The loop may have one frame left; let it finish before counting.
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const reads = session.rangeReads;
      for (let index = 0; index < 5; index++) {
        session.put("live.log", content);
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }

      await expect.element(page.getByRole("alert")).toHaveTextContent("The file changed while");
      expect(session.rangeReads).toBe(reads);
      await expect.element(page.getByTestId("file-preview-download")).toBeVisible();

      await page.getByRole("button", { name: "Try again" }).click();
      await rowVisible(0, "Entry 1:");
    },
    TEST_TIMEOUT,
  );
});

const FIXED_CAP = { maxBytes: 1024 * 1024 + 1, loadAnyway: () => {} };

describe("the text panel past its whole-read limit", () => {
  function PanelWithCap(props: {
    file: TextFilePanelProps["file"];
    path: string;
    lifted: boolean;
    onLift: () => void;
  }) {
    const readCap = useMemo(
      () => ({ maxBytes: props.lifted ? Infinity : 1024 * 1024 + 1, loadAnyway: props.onLift }),
      [props.lifted, props.onLift],
    );
    return <TextFilePanel {...panelProps(props.file, props.path)} readCap={readCap} />;
  }

  it(
    "tells a host without range reads to update, with the size and Download",
    async () => {
      seedHostSession(false);
      const session = new CountingSession();
      const file = openFile(session, "huge.log", new Uint8Array(sourceFileBudgets.plain + 1));
      harness.render(<TextFilePanel {...panelProps(file, "huge.log")} />);

      const view = page.getByTestId("file-large-text-update-host");
      await expect
        .element(view)
        .toHaveTextContent("Update the host to preview text files larger than 64.0 MB.");
      await expect.element(view).toHaveTextContent("64.0 MB");
      await expect.element(page.getByTestId("file-preview-download")).toBeVisible();
      expect(harness.container.textContent).not.toContain("Load anyway");
      expect(harness.container.textContent).not.toContain("Try again");
      expect(session.reads).toEqual([]);
    },
    TEST_TIMEOUT,
  );

  it(
    "shows a panel's cap view between the cap and the budget, then reads under the budget cap",
    async () => {
      const session = new CountingSession();
      const file = openFile(session, "doc.rtf.txt", logBytes(21_000));
      function Host() {
        const [lifted, setLifted] = useState(false);
        const lift = useCallback(() => setLifted(true), []);
        return <PanelWithCap file={file} path="doc.rtf.txt" lifted={lifted} onLift={lift} />;
      }
      harness.render(<Host />);

      await expect
        .element(page.getByRole("button", { name: "Load anyway" }), COLD_WORKER_TIMEOUT)
        .toBeVisible();
      await expect.element(page.getByTestId("file-preview-download")).toBeVisible();
      expect(session.reads).toEqual([]);

      await page.getByRole("button", { name: "Load anyway" }).click();

      await vi.waitFor(
        () => expect(harness.container.textContent).toContain("Entry 1:"),
        COLD_WORKER_TIMEOUT,
      );
      expect(session.reads).toHaveLength(1);
      expect(session.reads[0]?.maxBytes).toBe(sourceFileBudgets.plain);
    },
    TEST_TIMEOUT,
  );

  it(
    "opens the windowed viewer for a file past the budget even with a panel cap",
    async () => {
      const session = new CountingSession();
      const bytes = new Uint8Array(sourceFileBudgets.plain + 1).fill(0x78);
      for (let index = 127; index < bytes.length; index += 128) bytes[index] = 0x0a;
      const file = openFile(session, "huge.log", bytes);
      harness.render(<TextFilePanel {...panelProps(file, "huge.log")} readCap={FIXED_CAP} />);

      await vi.waitFor(() => expect(row(0)).toContain("xxxx"), COLD_WORKER_TIMEOUT);
      expect(harness.container.textContent).not.toContain("Load anyway");
      expect(session.reads).toEqual([]);
    },
    TEST_TIMEOUT,
  );

  it(
    "shows a text-named file that is UTF-16 as binary, with Download and no Try again",
    async () => {
      const session = new CountingSession();
      const utf16 = Uint8Array.from([0x68, 0, 0x65, 0, 0x6c, 0, 0x6c, 0, 0x6f, 0]);
      const file = openFile(session, "u.txt", utf16, {
        kind: "binary",
        mimeType: "application/octet-stream",
      });
      harness.render(<TextFilePanel {...panelProps(file, "u.txt")} />);

      await expect
        .element(page.getByRole("alert"), COLD_WORKER_TIMEOUT)
        .toHaveTextContent("This file contains binary data.");
      await expect.element(page.getByTestId("file-preview-download")).toBeVisible();
      expect(harness.container.textContent).not.toContain("Try again");
    },
    TEST_TIMEOUT,
  );
});
