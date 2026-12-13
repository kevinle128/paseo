import { initWasm, inspectPresentation, openPresentation } from "@betteroffice/pptx";
import { beforeAll, describe, expect, test } from "vitest";
import { ensurePreviewEngines } from "../../../file-preview/engines/preview-engines";
import { deckText, parseInspected } from "./slide-text";
import { buildDeck } from "./test-fixtures/deck";

// `slide-text` imports the engine as a module of the test bundle, so this file starts that instance's
// WASM from the copied file, as the slide worker does.
beforeAll(async () => {
  const engines = await ensurePreviewEngines();
  await initWasm(engines.urls.pptxWasm);
});

describe("slide text", () => {
  test("reads families, scripts and hidden slides", async () => {
    const bytes = await buildDeck();
    const deck = openPresentation(bytes);
    try {
      const text = deckText(bytes, deck.snapshot());

      // The theme's body font ranks first.
      expect(text.families[0]?.name).toBe("Calibri");
      // Kana is present, so the Japanese face covers the Chinese characters and no Chinese face is asked for.
      expect(text.scripts).toEqual(["cjk-jp"]);
      expect(text.hidden).toEqual([false, true]);
    } finally {
      deck.dispose();
    }
  });

  test("a deck without a theme font scheme keeps its hidden-slide flags", async () => {
    const bytes = await buildDeck({ fontScheme: false });
    expect(parseInspected(inspectPresentation(bytes))).toBeDefined();
    const deck = openPresentation(bytes);
    try {
      const text = deckText(bytes, deck.snapshot());

      expect(text.hidden).toEqual([false, true]);
      expect(text.families[0]?.name).toBe("Calibri");
    } finally {
      deck.dispose();
    }
  });

  test("accepts the engine output and rejects another shape", async () => {
    expect(parseInspected(inspectPresentation(await buildDeck()))).toBeDefined();
    expect(parseInspected({ slides: [{ shapes: "x" }] })).toBeUndefined();
  });
});
