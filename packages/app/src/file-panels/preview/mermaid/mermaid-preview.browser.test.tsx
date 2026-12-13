// Ported from t3code (MIT), apps/web/src/components/files/AttachmentFilePreview.browser.test.tsx @ 5769aab5. See ../LICENSE.t3code
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commands } from "vitest/browser";
import type { RecordedRequests } from "../../../../test-stubs/browser-request-recording";
import { i18n } from "@/i18n/i18next";
import { WindowLayoutProvider, WindowLayoutSurface } from "@/window-layout";
import type { TextFilePreviewProps } from "../../source/panel";
// The base file types the component as possibly undefined (native), so a bare import cannot be
// used as JSX.
import { MermaidFilePreview } from "./mermaid-preview.web";

declare module "vitest/browser" {
  interface BrowserCommands {
    startRequestRecording(origin: string): Promise<void>;
    stopRequestRecording(): Promise<RecordedRequests>;
  }
}

const insets = { top: 0, right: 0, bottom: 0, left: 0 };
const surfaceStyle = { flex: 1 };
const params = { path: "diagram.mmd" } as TextFilePreviewProps["params"];
const host = { id: "host" } as TextFilePreviewProps["host"];

let root: Root;
let container: HTMLDivElement;

async function mount(text: string) {
  await act(async () =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <SafeAreaInsetsContext.Provider value={insets}>
          <WindowLayoutProvider>
            <WindowLayoutSurface compact={false} style={surfaceStyle}>
              <MermaidFilePreview text={text} params={params} workspaceId="ws" host={host} />
            </WindowLayoutSurface>
          </WindowLayoutProvider>
        </SafeAreaInsetsContext.Provider>
      </I18nextProvider>,
    ),
  );
}

function byTestId(testID: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[data-testid="${testID}"]`);
}

function buttonNames(): string[] {
  return [...container.querySelectorAll('[role="button"], button')].map(
    (button) => button.textContent?.trim() ?? "",
  );
}

function hasButton(name: string): boolean {
  return buttonNames().includes(name);
}

/** The shared preview Download action, found by its testID and its label. */
function hasDownload(): boolean {
  return byTestId("file-preview-download")?.textContent?.trim() === "Download";
}

beforeEach(async () => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await i18n.changeLanguage("en");
  container = document.createElement("div");
  container.style.width = "600px";
  container.style.height = "400px";
  container.style.display = "flex";
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("refused files", () => {
  it.each([
    'A@{ "img": "//attacker.invalid/pixel.png" }',
    'A["<img src=//attacker.invalid/pixel.png>"]',
  ])("refuses resource syntax before Mermaid lays out %s", async (node) => {
    await commands.startRequestRecording(location.origin);
    try {
      await mount(`flowchart LR\n${node}`);
      // The first case loads the Mermaid chunk, which can take over a second on a slow runner.
      await vi.waitFor(
        () =>
          expect(byTestId("mermaid-file-refused")?.textContent).toContain(
            "Open Source to inspect it safely",
          ),
        { timeout: 10_000 },
      );
      expect(hasDownload()).toBe(true);
      expect(container.querySelector("iframe")).toBeNull();
      expect(byTestId("mermaid-file-viewport")).toBeNull();
    } finally {
      const recorded = await commands.stopRequestRecording();
      expect(recorded.external).toEqual([]);
    }
  });

  it("refuses an entity-encoded tag that only Paseo's policy catches", async () => {
    await mount('graph TD\n A["&#60;img src=x&#62;"]');

    await vi.waitFor(
      () =>
        expect(byTestId("mermaid-file-refused")?.textContent).toContain(
          "Open Source to inspect it safely",
        ),
      { timeout: 10_000 },
    );
    expect(hasDownload()).toBe(true);
    expect(container.querySelector("iframe")).toBeNull();
  });
});

describe("rendering", () => {
  it("renders a diagram", async () => {
    await mount("flowchart LR\n  Start --> Ship");

    await vi.waitFor(
      () => {
        expect(byTestId("mermaid-file-viewport")).not.toBeNull();
        expect(container.querySelector('[role="img"][aria-label="Diagram"] iframe')).not.toBeNull();
        expect(byTestId("file-preview-loading")).toBeNull();
      },
      { timeout: 10_000 },
    );
    expect(byTestId("mermaid-file-failure")).toBeNull();
  });

  it("shows the failure with Try again for invalid syntax, and Try again mounts a new frame", async () => {
    await mount("not a mermaid diagram");

    await vi.waitFor(
      () => {
        expect(byTestId("mermaid-file-failure")?.textContent).toContain(
          "The diagram could not be rendered",
        );
        expect(container.querySelector("iframe")).toBeNull();
      },
      { timeout: 10_000 },
    );
    expect(hasButton("Try again")).toBe(true);
    expect(hasDownload()).toBe(true);
    const firstFailure = byTestId("mermaid-file-failure");
    let addedFrames = 0;
    // React inserts the whole subtree at once, so the frame can arrive inside another node.
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node.nodeName === "IFRAME" || (node as Element).querySelector?.("iframe")) {
            addedFrames += 1;
          }
        }
      }
    });
    observer.observe(container, { childList: true, subtree: true });
    try {
      await act(async () => byTestId("mermaid-file-failure-action")?.click());
      await vi.waitFor(
        () => {
          const failure = byTestId("mermaid-file-failure");
          expect(failure).not.toBeNull();
          expect(failure).not.toBe(firstFailure);
          expect(addedFrames).toBeGreaterThanOrEqual(1);
        },
        { timeout: 10_000 },
      );
    } finally {
      observer.disconnect();
    }
  });
});

describe("limits", () => {
  function paddedWithComments(head: string, length: number): string {
    const lines = Math.floor((length - head.length) / "%% x\n".length);
    const text = `${head}${"%% x\n".repeat(lines)}`;
    return text + " ".repeat(length - text.length);
  }

  it("shows too long past Paseo's raw-text limit", async () => {
    await mount(paddedWithComments("flowchart LR\n", 50_001));

    await vi.waitFor(() =>
      expect(byTestId("mermaid-file-too-long")?.textContent).toContain(
        "This diagram is too long to render",
      ),
    );
    expect(hasDownload()).toBe(true);
    expect(hasButton("Try again")).toBe(false);
    expect(container.querySelector("iframe")).toBeNull();
  });

  it("renders a source of exactly 50,000 characters", async () => {
    await mount(paddedWithComments("flowchart LR\n  A --> B\n", 50_000));

    await vi.waitFor(
      () => {
        expect(container.querySelector("iframe")).not.toBeNull();
        expect(byTestId("file-preview-loading")).toBeNull();
      },
      { timeout: 10_000 },
    );
    expect(byTestId("mermaid-file-failure")).toBeNull();
    expect(byTestId("mermaid-file-too-long")).toBeNull();
  });

  it("shows t3code's notice over a file past 1 MiB", async () => {
    await mount(`${"a".repeat(1_048_575)}€`);

    await vi.waitFor(() =>
      expect(byTestId("mermaid-file-limited")?.textContent).toBe(
        "Preview limited to the first 1 MB of a 1,048,578 byte file.",
      ),
    );
    expect(byTestId("mermaid-file-too-long")?.textContent).toContain(
      "This diagram is too long to render",
    );
    expect(buttonNames()).toEqual(["Download"]);
    expect(container.querySelector("iframe")).toBeNull();
  });

  it("shows no notice for a text of exactly 1 MiB", async () => {
    await mount("a".repeat(1_048_576));

    await vi.waitFor(() => expect(byTestId("mermaid-file-too-long")).not.toBeNull());
    expect(byTestId("mermaid-file-limited")).toBeNull();
  });
});
