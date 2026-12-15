import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { signInChangedAt, signInTokenPath } from "./sign-in.js";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

async function home(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "paseo-agy-sign-in-"));
  directories.push(directory);
  return directory;
}

describe("sign-in file", () => {
  it("lives in the antigravity home when one is set, and under the user's home otherwise", () => {
    expect(signInTokenPath({ ANTIGRAVITY_HOME: "/store" })).toBe("/store/antigravity-oauth-token");
    expect(signInTokenPath({ HOME: "/home/someone" })).toBe(
      "/home/someone/.gemini/antigravity-cli/antigravity-oauth-token",
    );
  });

  it("reports when the file last changed without reading it", async () => {
    const directory = await home();
    const file = path.join(directory, "antigravity-oauth-token");
    await writeFile(file, "placeholder");
    const changed = new Date(1_700_000_000_000);
    await utimes(file, changed, changed);
    expect(await signInChangedAt({ ANTIGRAVITY_HOME: directory })).toBe(1_700_000_000_000);
  });

  it("reports no time when there is no file", async () => {
    expect(await signInChangedAt({ ANTIGRAVITY_HOME: await home() })).toBeNull();
  });
});
