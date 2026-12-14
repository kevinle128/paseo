import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const run = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));

describe("the committed EPUB runtime page", () => {
  it("matches a fresh build of its sources", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "epub-runtime-"));
    try {
      const rebuilt = path.join(directory, "html.gen.ts");
      await run(process.execPath, [path.join(here, "build-runtime.mjs"), rebuilt]);
      const committed = await readFile(path.join(here, "html.gen.ts"), "utf8");
      // A mismatch means a source of the page changed without `npm run build:epub-runtime`.
      expect(await readFile(rebuilt, "utf8")).toBe(committed);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 60_000);
});
