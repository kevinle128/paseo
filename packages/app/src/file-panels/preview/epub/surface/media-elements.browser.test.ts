import { describe, expect, it } from "vitest";
import { mediaElements } from "./reading-frame";

describe("mediaElements", () => {
  it("finds audio and video with their own source or a source child", () => {
    const doc = new DOMParser().parseFromString(
      '<audio id="own" src="blob:a"></audio><video id="child"><source src="blob:b"></video><audio id="none"></audio><video id="poster" poster="blob:c"></video>',
      "text/html",
    );
    expect(mediaElements(doc).map((element) => element.id)).toEqual(["own", "child"]);
  });
});
