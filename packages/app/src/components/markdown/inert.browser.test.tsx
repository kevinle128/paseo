// Ported from t3code (MIT), apps/web/src/components/markdown/wordsHast.test.ts @ 5769aab5. See ../../file-panels/preview/LICENSE.t3code
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { preloadMarkdownParser } from "react-native-enriched-markdown";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commands } from "vitest/browser";
import { ToastApiProvider } from "@/contexts/toast-api-context";
import { i18n } from "@/i18n/i18next";
import type { RecordedRequests } from "../../../test-stubs/browser-request-recording";
import { MarkdownRenderer } from "./renderer";

declare module "vitest/browser" {
  interface BrowserCommands {
    startRequestRecording(origin: string): Promise<void>;
    stopRequestRecording(): Promise<RecordedRequests>;
  }
}

let root: Root;
let container: HTMLDivElement;

const toast = { show: () => () => {}, copied: () => {}, error: () => {} };
const queryClient = new QueryClient();

function wrapProviders(node: React.ReactNode) {
  return (
    <QueryClientProvider client={queryClient}>
      <I18nextProvider i18n={i18n}>
        <ToastApiProvider api={toast}>{node}</ToastApiProvider>
      </I18nextProvider>
    </QueryClientProvider>
  );
}

const reads: { cwd: string; path: string }[] = [];
const client = {
  async readFile(cwd: string, path: string): Promise<never> {
    reads.push({ cwd, path });
    throw new Error("a saved file must not read host files");
  },
};

const SOURCE = [
  "[a](https://x.dev) ![b](https://x.dev/i.png) `c` <img src=y>",
  "",
  "see https://x.dev and www.x.dev, or [ref][r] and <https://x.dev/auto>",
  "",
  '<a href="https://x.dev">raw</a>',
  "",
  '<svg onload="alert(1)"></svg>',
  "",
  '<iframe src="https://x.dev/frame"></iframe>',
  "",
  "```mermaid",
  "A",
  "```",
  "",
  "[r]: https://x.dev/ref",
].join("\n");

beforeEach(async () => {
  await i18n.changeLanguage("en");
  await preloadMarkdownParser();
  container = document.createElement("div");
  container.id = "root";
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  flushSync(() => root.unmount());
  container.remove();
});

describe("Markdown with no destinations", () => {
  it("renders links and images as text and loads nothing", async () => {
    reads.length = 0;
    await commands.startRequestRecording(location.origin);
    try {
      flushSync(() => {
        root.render(
          wrapProviders(
            <MarkdownRenderer
              text={SOURCE}
              destinations="none"
              client={client}
              serverId="srv"
              workspaceRoot="/repo"
              filePath="/repo/notes.md"
            />,
          ),
        );
      });
      await vi.waitFor(() => expect(container.textContent).toContain("a b"));
      // Let any image request that a regression would start leave the page.
      await new Promise((resolve) => setTimeout(resolve, 100));

      expect(container.querySelectorAll("a")).toHaveLength(0);
      expect(container.querySelector("img")).toBeNull();
      const text = container.textContent ?? "";
      expect(text).toContain("a b");
      expect(text).toContain("c");
      expect(text).toContain("raw");
      expect(text).toContain("see https://x.dev");
      expect(text).toContain("ref");
      // The fence shows its text in a code block, and no diagram is drawn.
      expect(text).toContain("A");
      expect(container.querySelector("iframe")).toBeNull();
      // The only SVG left is the icon of a copy button: no diagram, no raw SVG from the source.
      const strayVectors = [...container.querySelectorAll("svg")].filter(
        (svg) => !svg.closest('[role="button"]'),
      );
      expect(strayVectors).toHaveLength(0);
      expect(container.querySelector("[onload]")).toBeNull();
      expect(container.innerHTML).not.toContain("onload");
      expect(reads).toEqual([]);
    } finally {
      const recorded = await commands.stopRequestRecording();
      expect(recorded.external).toEqual([]);
    }
  });
});

async function renderInert(text: string): Promise<RecordedRequests> {
  reads.length = 0;
  await commands.startRequestRecording(location.origin);
  flushSync(() => {
    root.render(
      wrapProviders(<MarkdownRenderer text={text} destinations="none" client={client} />),
    );
  });
  await vi.waitFor(() => expect(container.querySelector('[role="math"]')).not.toBeNull());
  await new Promise((resolve) => setTimeout(resolve, 100));
  return commands.stopRequestRecording();
}

describe("Markdown with no destinations and display math", () => {
  it("keeps no image that sits inside a display math block", async () => {
    const recorded = await renderInert(
      "$$\n![a](https://x.dev/leak.png)\n$$\n\n$$\n[l](https://x.dev/l)\n$$",
    );

    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelectorAll("a")).toHaveLength(0);
    expect(recorded.external).toEqual([]);
    expect(reads).toEqual([]);
  });

  it("still renders an ordinary display math block", async () => {
    const recorded = await renderInert("Before\n\n$$\nx^2 + 1\n$$\n\nAfter");

    expect(container.querySelector('[role="math"]')).not.toBeNull();
    expect(container.textContent).toContain("Before");
    expect(container.textContent).toContain("After");
    expect(recorded.external).toEqual([]);
  });
});

describe("Markdown with no destinations and raw media tags", () => {
  const MEDIA = [
    '<video src="https://x.dev/v.mp4" controls></video>',
    '<video controls>\n<source src="https://x.dev/v2.mp4">\n</video>',
    '<audio src="https://x.dev/a.mp3" controls></audio>',
    '<img src="https://x.dev/block.png" alt="block">',
    "Closing text",
  ].join("\n\n");

  it("renders no media element and fetches nothing", async () => {
    reads.length = 0;
    await commands.startRequestRecording(location.origin);
    flushSync(() => {
      root.render(
        wrapProviders(<MarkdownRenderer text={MEDIA} destinations="none" client={client} />),
      );
    });
    await vi.waitFor(() => expect(container.textContent).toContain("Closing text"));
    await new Promise((resolve) => setTimeout(resolve, 150));
    const recorded = await commands.stopRequestRecording();

    for (const selector of ["video", "audio", "source", "img", "iframe"]) {
      expect(container.querySelector(selector)).toBeNull();
    }
    expect(recorded.external).toEqual([]);
    expect(reads).toEqual([]);
  });
});
