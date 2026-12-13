// Vitest browser mode runs each test file in its own document. The engine host installs once per
// document, so a stalled first load is only observable in a file where nothing loaded it yet.
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { commands } from "vitest/browser";
import type { RecordedRequests } from "../../../test-stubs/browser-request-recording";
import { EngineLoadError } from "./engine-load-error";
import { ensurePreviewEngines } from "./preview-engines";

declare module "vitest/browser" {
  interface BrowserCommands {
    startRequestRecording(origin: string): Promise<void>;
    stopRequestRecording(): Promise<RecordedRequests>;
    stallRequests(fragment: string): Promise<void>;
    unstallRequests(): Promise<void>;
  }
}

describe("preview engine host that stalls", () => {
  let recorded: RecordedRequests | null = null;

  beforeEach(async () => {
    await commands.startRequestRecording(location.origin);
  });

  afterEach(async () => {
    await commands.unstallRequests();
    recorded ??= await commands.stopRequestRecording().catch(() => null);
    recorded = null;
  });

  test("a load that never answers is dropped and the next call issues a fresh load", async () => {
    await commands.stallRequests("/preview-engines/loader.js");

    const stalled = ensurePreviewEngines({ timeoutMs: 300 });
    await expect(stalled).rejects.toBeInstanceOf(EngineLoadError);
    await expect(stalled).rejects.toThrow("Timed out");
    expect(document.querySelectorAll('script[src^="/preview-engines/loader.js"]')).toHaveLength(0);

    await commands.unstallRequests();
    const host = await ensurePreviewEngines({ timeoutMs: 5000 });
    recorded = await commands.stopRequestRecording();

    expect(host).toBe(globalThis.__previewEngines);
    const loads = recorded.sameOrigin.filter((url) => url.includes("/preview-engines/loader.js"));
    expect(loads.some((url) => url.endsWith("loader.js"))).toBe(true);
    expect(loads.some((url) => url.endsWith("loader.js?retry=1"))).toBe(true);
  });
});
