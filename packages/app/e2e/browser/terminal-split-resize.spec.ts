import type { Page } from "@playwright/test";
import { test, expect } from "../support/fixtures";
import { TerminalE2EHarness, withTerminalInApp } from "../support/helpers/terminal-dsl";
import { waitForTerminalContent } from "../support/helpers/terminal-perf";
import { dragSidePanelHandle, widenSidePanel } from "../support/helpers/workspace-tabs";

interface TerminalSize {
  rows: number | null;
  cols: number | null;
}

// The xterm/client view resizes immediately on split, so it is not enough to
// prove the bug. It is the misleading symptom.
async function readXtermSize(page: Page): Promise<TerminalSize> {
  return page.evaluate(() => {
    const term = (window as Window & { __paseoTerminal?: { rows?: number; cols?: number } })
      .__paseoTerminal;
    return {
      rows: typeof term?.rows === "number" ? term.rows : null,
      cols: typeof term?.cols === "number" ? term.cols : null,
    };
  });
}

// The PTY's own view of its size, reported by an `stty size` loop running in the
// shell. This needs no focus or click, so it observes whether the daemon-side PTY
// actually received the resize frame after the split.
async function readLatestPtySize(
  harness: TerminalE2EHarness,
  terminalId: string,
): Promise<TerminalSize | null> {
  const capture = await harness.client.captureTerminal(terminalId, { stripAnsi: true });
  const text = capture.lines.join("\n");
  const matches = [...text.matchAll(/PTYSIZE (\d+) (\d+)/g)];
  const last = matches.at(-1);
  if (!last) {
    return null;
  }
  return { rows: Number(last[1]), cols: Number(last[2]) };
}

function hasPtySizeReport(text: string): boolean {
  return /PTYSIZE \d+ \d+/.test(text);
}

async function ptyColsMatchXtermCols(
  page: Page,
  harness: TerminalE2EHarness,
  terminalId: string,
): Promise<boolean> {
  const xterm = await readXtermSize(page);
  const pty = await readLatestPtySize(harness, terminalId);
  return pty?.cols === xterm.cols;
}

// Terminals live in the Side panel, which never splits. Its width is what changes the terminal
// size while another panel holds the focus.
async function verifyNarrowingSidePanelResizesPty(
  page: Page,
  harness: TerminalE2EHarness,
): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 900 });

  await withTerminalInApp(page, harness, { name: "split-resize" }, async (terminalInstance) => {
    await widenSidePanel(page, 560);
    await harness.setupPrompt(page);

    const terminal = harness.terminalSurface(page);
    // Continuously echo the PTY's own size. `stty size` prints "rows cols" and
    // reads the controlling tty, so this keeps reporting the real PTY size
    // without the test ever clicking the terminal back into focus.
    await terminal.pressSequentially(
      'while true; do echo "PTYSIZE $(stty size)"; sleep 0.3; done\n',
      { delay: 0 },
    );
    await waitForTerminalContent(page, hasPtySizeReport, 10_000);

    const beforeXterm = await readXtermSize(page);
    expect(beforeXterm.cols, "xterm should report its column count before resizing").not.toBeNull();
    await expect
      .poll(() => ptyColsMatchXtermCols(page, harness, terminalInstance.id), {
        message: "while focused, the PTY size should already match the xterm size",
        timeout: 8_000,
      })
      .toBe(true);

    // Move the focus out of the terminal into the Main panel, so the terminal is unfocused at the
    // exact moment its container shrinks.
    await page.getByTestId("workspace-pane-main").click({ position: { x: 40, y: 200 } });

    await dragSidePanelHandle(page, 220);

    // The local xterm renderer shrinks immediately - the part of the behaviour that already
    // works and that makes the bug look like nothing changed.
    await expect
      .poll(async () => (await readXtermSize(page)).cols, {
        message: "xterm should shrink after narrowing the Side panel",
        timeout: 8_000,
      })
      .toBeLessThan(beforeXterm.cols ?? Number.POSITIVE_INFINITY);

    // The PTY must follow the shrunken terminal, even though focus is in another panel. Today it
    // stays stuck at the old size until the terminal is clicked back into focus.
    await expect
      .poll(() => ptyColsMatchXtermCols(page, harness, terminalInstance.id), {
        message: "the PTY columns should match the resized terminal after narrowing the Side panel",
        timeout: 8_000,
      })
      .toBe(true);
  });
}

test.describe("Terminal resize", () => {
  test.describe.configure({ timeout: 120_000 });

  let harness: TerminalE2EHarness;

  test.beforeAll(async () => {
    harness = await TerminalE2EHarness.create({ tempPrefix: "terminal-split-resize-" });
  });

  test.afterAll(async () => {
    await harness?.cleanup();
  });

  test("narrowing the Side panel resizes the PTY even though focus is in another panel", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await verifyNarrowingSidePanelResizesPty(page, harness);
  });
});
