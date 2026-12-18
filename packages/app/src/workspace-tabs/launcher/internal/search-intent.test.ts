import { describe, expect, it } from "vitest";
import { classifyLauncherSearch } from "./search-intent";

const browser = { browserAvailable: true };

describe("classifyLauncherSearch", () => {
  it.each([
    ["https://example.com/docs", "https://example.com/docs"],
    ["localhost", "http://localhost"],
    ["localhost:3000/login", "http://localhost:3000/login"],
    ["127.0.0.1:8080", "http://127.0.0.1:8080"],
    ["devbox:8080", "http://devbox:8080"],
    ["dev.example.com:8080", "http://dev.example.com:8080"],
    ["app.internal.example.com:3000/login", "http://app.internal.example.com:3000/login"],
    ["example.com", "https://example.com"],
    ["docs.example.co.uk/guide?x=1", "https://docs.example.co.uk/guide?x=1"],
  ])("opens %s in the browser", (typed, url) => {
    expect(classifyLauncherSearch(typed, browser)).toEqual({ kind: "url", url });
  });

  it.each([
    "README.md",
    "package.json",
    "src/app.ts",
    "src/app.ts:12",
    "logo.svg",
    "screenshot.png",
    "report.pdf",
    "assets/photo.JPG",
    ".env",
    "Makefile",
    "notes about the plan",
  ])("looks %s up as a file", (typed) => {
    expect(classifyLauncherSearch(typed, browser)).toEqual({ kind: "file", query: typed });
  });

  it("looks a web address up as a file when the browser is not available", () => {
    expect(classifyLauncherSearch("localhost:3000", { browserAvailable: false })).toEqual({
      kind: "file",
      query: "localhost:3000",
    });
  });

  it("ignores an empty box and trims what was typed", () => {
    expect(classifyLauncherSearch("   ", browser)).toBeNull();
    expect(classifyLauncherSearch("  app.ts ", browser)).toEqual({ kind: "file", query: "app.ts" });
  });
});
