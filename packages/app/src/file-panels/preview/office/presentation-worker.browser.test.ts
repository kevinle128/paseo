/* oxlint-disable eslint/max-nested-callbacks -- each case runs its body against a worker opened by `withDeck` */
import { afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { commands } from "vitest/browser";
import type { RecordedRequests } from "../../../../test-stubs/browser-request-recording";
import { ensurePreviewEngines } from "../../../file-preview/engines/preview-engines";
import { CallAbortedError, createWorkerClient } from "../worker-rpc";
import type { OfficePrepareRequest, OfficePrepareResult } from "./office-prepare-protocol";
import type { SlideMethods, SlidePainted } from "./slide-protocol";
import { darkPixels } from "./test-fixtures/dark-pixels";
import { buildDeck } from "./test-fixtures/deck";
import { rasterize } from "./vector-pictures";

declare module "vitest/browser" {
  interface BrowserCommands {
    startRequestRecording(origin: string): Promise<void>;
    stopRequestRecording(): Promise<RecordedRequests>;
  }
}

/** The deck as the prepare worker hands it to a viewer. */
async function prepareDeck(): Promise<ArrayBuffer> {
  const engines = await ensurePreviewEngines();
  const worker = new Worker(engines.urls.officePrepareWorker, { type: "module" });
  try {
    const copy = (await buildDeck()).slice();
    const reply = await new Promise<OfficePrepareResult>((resolve, reject) => {
      worker.addEventListener("message", (event: MessageEvent<OfficePrepareResult>) =>
        resolve(event.data),
      );
      worker.addEventListener("error", () => reject(new Error("The prepare worker stopped")));
      worker.postMessage(
        { type: "open", kind: "pptx", bytes: copy.buffer } satisfies OfficePrepareRequest,
        [copy.buffer],
      );
    });
    // A bad fixture reports its own error code.
    if (reply.type === "error")
      throw new Error(`The deck did not prepare: ${reply.code ?? reply.message}`);
    if (reply.type !== "prepared") throw new Error(`The deck did not prepare: ${reply.type}`);
    return reply.bytes;
  } finally {
    worker.terminate();
  }
}

function painted(result: SlidePainted) {
  if (result.kind !== "painted") throw new Error(`The slide did not paint: ${result.kind}`);
  return result;
}

describe("presentation worker", () => {
  let prepared: ArrayBuffer;
  let recorded: RecordedRequests | null = null;

  beforeAll(async () => {
    prepared = await prepareDeck();
  }, 120_000);

  beforeEach(async () => {
    await commands.startRequestRecording(location.origin);
  });

  afterEach(async () => {
    // A failing test still has to release the context-wide route.
    recorded ??= await commands.stopRequestRecording().catch(() => null);
    recorded = null;
  });

  async function stopRecording(): Promise<RecordedRequests> {
    recorded = await commands.stopRequestRecording();
    return recorded;
  }

  /** Runs `body` against a fresh worker that has opened the deck. Every open transfers its own copy. */
  async function withDeck<T>(
    body: (engine: ReturnType<typeof createWorkerClient<SlideMethods>>) => Promise<T>,
  ) {
    const engines = await ensurePreviewEngines();
    const worker = new Worker(engines.urls.presentationWorker, { type: "module" });
    const engine = createWorkerClient<SlideMethods>(worker, { timeoutMs: 60_000 });
    try {
      const bytes = prepared.slice(0);
      const slides = await engine.call(
        "open",
        { bytes, wasmUrl: new URL(engines.urls.pptxWasm, location.href).href },
        { transfer: [bytes] },
      );
      return await body(engine).then((value) => ({ value, slides }));
    } finally {
      engine.close();
    }
  }

  test("opens the deck with its notes and hidden slides", async () => {
    const { slides } = await withDeck(async () => undefined);

    expect(slides).toHaveLength(2);
    expect(slides.map((slide) => [slide.width, slide.height])).toEqual([
      [960, 540],
      [960, 540],
    ]);
    expect(slides.map((slide) => slide.hidden)).toEqual([false, true]);
    expect(slides.map((slide) => slide.notes)).toEqual(["Say hello first", undefined]);
  }, 120_000);

  test("paints a slide and asks for its SVG picture once", async () => {
    // The picture is a black square at 576, 48 and 192 by 192 pixels, clear of the dark box, so the
    // pixels in this region are drawn by the SVG alone.
    const picture = { x: 576, y: 48, width: 192, height: 192 };
    const { value } = await withDeck(async (engine) => {
      const first = painted(await engine.call("paint", { index: 0, density: 1 }));
      const size = [first.bitmap.width, first.bitmap.height];
      const dark = darkPixels(first.bitmap);
      const pictureBefore = darkPixels(first.bitmap, picture);
      const vectors = first.vectors.map((vector) => vector.asset);
      first.bitmap.close();
      const bitmaps = await Promise.all(first.vectors.map(rasterize));
      const rasterized = bitmaps.every((entry) => entry.bitmap !== undefined);
      await engine.call("vectors", bitmaps, {
        transfer: bitmaps.flatMap((bitmap) => (bitmap.bitmap ? [bitmap.bitmap] : [])),
      });
      const again = painted(await engine.call("paint", { index: 0, density: 1 }));
      const remaining = again.vectors.length;
      const pictureAfter = darkPixels(again.bitmap, picture);
      again.bitmap.close();
      return { size, dark, vectors, remaining, rasterized, pictureBefore, pictureAfter };
    });

    expect(value.size).toEqual([960, 540]);
    expect(value.dark).toBeGreaterThan(20_000);
    expect(value.vectors).toEqual(["ppt/media/image1.svg"]);
    expect(value.rasterized).toBe(true);
    // Without its rasterized bitmap the picture draws nothing; with it, the whole square is black.
    expect(value.pictureBefore).toBe(0);
    expect(value.pictureAfter).toBeGreaterThan(30_000);
    expect(value.remaining).toBe(0);
  }, 120_000);

  test("caps a slide bitmap at about a 4K screen", async () => {
    const { value } = await withDeck(async (engine) => {
      const result = painted(await engine.call("paint", { index: 0, density: 8 }));
      const size = [result.bitmap.width, result.bitmap.height];
      result.bitmap.close();
      return size;
    });

    // The scale is min(8, sqrt(3840 * 2160 / (960 * 540)) = 4, 16384 / 960).
    expect(value).toEqual([3840, 2160]);
  }, 120_000);

  test("loads a CJK face only for CJK text and stays on this origin", async () => {
    const result = await withDeck(async (engine) => {
      const slide = painted(await engine.call("paint", { index: 1, density: 1 }));
      slide.bitmap.close();
    });
    expect(result.slides).toHaveLength(2);
    const { sameOrigin, external, failed } = await stopRecording();

    expect(sameOrigin.some((url) => url.includes("/npm/@betteroffice/fonts-cjk@"))).toBe(true);
    expect(sameOrigin.some((url) => /\/c\d{3}\.zst$/.test(url))).toBe(false);
    expect(external).toEqual([]);
    expect(failed.filter((url) => url.includes("/preview-engines/"))).toEqual([]);
  }, 120_000);

  test("an aborted paint rejects and the next paint works", async () => {
    const { value } = await withDeck(async (engine) => {
      const controller = new AbortController();
      const aborted = engine.call("paint", { index: 0, density: 1 }, { signal: controller.signal });
      controller.abort();
      const rejection = await aborted.then(
        () => undefined,
        (cause: unknown) => cause,
      );
      const next = painted(await engine.call("paint", { index: 0, density: 1 }));
      next.bitmap.close();
      return rejection;
    });

    expect(value).toBeInstanceOf(CallAbortedError);
  }, 120_000);

  test("a second open in one worker fails", async () => {
    const engines = await ensurePreviewEngines();
    const worker = new Worker(engines.urls.presentationWorker, { type: "module" });
    const engine = createWorkerClient<SlideMethods>(worker, { timeoutMs: 60_000 });
    const wasmUrl = new URL(engines.urls.pptxWasm, location.href).href;
    try {
      const first = prepared.slice(0);
      await engine.call("open", { bytes: first, wasmUrl }, { transfer: [first] });
      const second = prepared.slice(0);
      await expect(
        engine.call("open", { bytes: second, wasmUrl }, { transfer: [second] }),
      ).rejects.toThrow("The worker already holds a deck");
    } finally {
      engine.close();
    }
  }, 120_000);
});
