import { expect, it } from "vitest";
import { graphemeCutIndex } from "./grapheme-cut";

it("moves a cut before a prepend character so it stays with the character after it", () => {
  const characters = Array.from("ab؀c");
  expect(graphemeCutIndex(characters, 3)).toBe(2);
});

it("keeps a prepend character at the end of text that needs no cut", () => {
  const characters = Array.from("ab؀");
  expect(graphemeCutIndex(characters, characters.length)).toBe(3);
});
