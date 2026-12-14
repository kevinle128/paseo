import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { copyPreviewEngines } from "../../../scripts/copy-preview-engines.mjs";

const appDir = path.resolve(__dirname, "../../..");

describe("copyPreviewEngines", () => {
  let workDir: string;
  let outputRoot: string;

  beforeEach(async () => {
    // A throwaway app folder that borrows this checkout's node_modules, so no run touches the real
    // public/ folder that other tests and the dev server read.
    workDir = await mkdtemp(path.join(os.tmpdir(), "preview-engines-copy-"));
    await symlink(path.resolve(appDir, "../../node_modules"), path.join(workDir, "node_modules"));
    outputRoot = path.join(workDir, "public", "preview-engines");
  });

  afterEach(async () => {
    await rm(workDir, { recursive: true, force: true });
  });

  test("two copies that start together leave one complete folder and no work folders", async () => {
    const quiet = () => {};

    const results = await Promise.all([
      copyPreviewEngines({ appDir: workDir, log: quiet }),
      copyPreviewEngines({ appDir: workDir, log: quiet }),
    ]);

    expect(results[0].version).toBe(results[1].version);
    expect(results.filter((result) => result.copied)).toHaveLength(1);
    const entries = readdirSync(outputRoot).toSorted();
    expect(entries).toEqual([results[0].version, "loader.js"].toSorted());
    expect(readFileSync(path.join(results[0].dir, ".complete"), "utf8").trim()).toBe(
      results[0].version,
    );
    expect(readFileSync(path.join(outputRoot, "loader.js"), "utf8")).toContain(results[0].version);
    const third = await copyPreviewEngines({ appDir: workDir, log: quiet });
    expect(third.copied).toBe(false);
  }, 120_000);

  test("many copies of an already complete version all finish and leave one loader", async () => {
    const quiet = () => {};
    const first = await copyPreviewEngines({ appDir: workDir, log: quiet });

    // Each call skips the copy and only rewrites the loader, so they land in the same millisecond.
    const results = await Promise.all(
      Array.from({ length: 50 }, () => copyPreviewEngines({ appDir: workDir, log: quiet })),
    );

    expect(results.every((result) => !result.copied)).toBe(true);
    expect(readdirSync(outputRoot).toSorted()).toEqual([first.version, "loader.js"].toSorted());
  }, 120_000);

  test("the loader keeps a loaded engine and retries a failed one with a new URL", async () => {
    await copyPreviewEngines({ appDir: workDir, log: () => {} });

    const loader = readFileSync(path.join(outputRoot, "loader.js"), "utf8");

    expect(loader).toContain("?retry=");
    expect(loader).toContain("loaded[name] ??=");
    expect(loader).toContain("delete loaded[name]");
  }, 120_000);

  test("ships the preview workers and hashes them into the folder name", async () => {
    const { dir, version } = await copyPreviewEngines({ appDir: workDir, log: () => {} });

    const loader = readFileSync(path.join(outputRoot, "loader.js"), "utf8");
    for (const name of ["rtf", "notebook", "large-text", "archive"]) {
      expect(readFileSync(path.join(dir, `workers/${name}.js`), "utf8")).toContain(
        "Ported from t3code (MIT)",
      );
      expect(loader).toContain(`workers/${name}.js`);
    }
    // The worker's header points at ../LICENSE.t3code, which is the version folder's own copy.
    expect(existsSync(path.join(dir, "LICENSE.t3code"))).toBe(true);

    const otherDir = await mkdtemp(path.join(os.tmpdir(), "preview-engines-copy-other-"));
    try {
      await symlink(
        path.resolve(appDir, "../../node_modules"),
        path.join(otherDir, "node_modules"),
      );
      const entry = path.join(otherDir, "other-worker.ts");
      await writeFile(entry, 'self.postMessage("a different worker");\n');
      const other = await copyPreviewEngines({
        appDir: otherDir,
        log: () => {},
        // The loader lists every worker, so the copy needs one file per name.
        workers: [
          "rtf",
          "notebook",
          "large-text",
          "office-prepare",
          "word-document",
          "spreadsheet",
          "open-document",
          "image-decode",
          "sqlite",
          "presentation",
          "archive",
          "epub",
        ].map((name) => ({
          name,
          entry,
          licensePackages: [],
        })),
      });

      expect(other.version).not.toBe(version);
    } finally {
      await rm(otherDir, { recursive: true, force: true });
    }
  }, 120_000);

  test("ships the files a preview loads and leaves out the editor-only parts", async () => {
    const { dir } = await copyPreviewEngines({ appDir: workDir, log: () => {} });

    expect(existsSync(path.join(dir, "docx/generated/edit/docx_edit_bg.wasm"))).toBe(true);
    expect(existsSync(path.join(dir, "xlsx/generated/xlsx_wasm_bg.wasm"))).toBe(true);
    expect(existsSync(path.join(dir, "pptx/generated/pptx_wasm_bg.wasm"))).toBe(true);
    expect(existsSync(path.join(dir, "xlsx/generated/xlsx_wasm_lean_bg.wasm"))).toBe(false);
    expect(existsSync(path.join(dir, "docx/generated/parse"))).toBe(false);
    const cjkAssets = path.join(dir, "npm/@betteroffice/fonts-cjk@0.5.0/assets");
    expect(existsSync(path.join(cjkAssets, "NotoSansSC-Regular.otf.zst"))).toBe(true);
    expect(existsSync(path.join(cjkAssets, "NotoSansSC-Regular"))).toBe(false);
  }, 120_000);

  test("builds the Word worker against the copied engine files", async () => {
    const { dir } = await copyPreviewEngines({ appDir: workDir, log: () => {} });

    const worker = readFileSync(path.join(dir, "workers/word-document.js"), "utf8");

    // The engine stays one copied file set; the worker only points at it.
    const imports = [...worker.matchAll(/"(\.\.\/[^"]+)"/g)].map((match) => match[1]);
    expect(imports).toContain("../docx/yrs/index.mjs");
    expect(imports.some((url) => url.startsWith("../npm/@betteroffice/fonts@"))).toBe(true);
    for (const url of imports) expect(existsSync(path.join(dir, "workers", url))).toBe(true);
    expect(worker).not.toContain("node_modules");
    expect(worker).not.toContain("docx_edit_bg.wasm");
    expect(existsSync(path.join(dir, "workers/office-prepare.js"))).toBe(true);
  }, 120_000);

  test("builds the PowerPoint worker against the copied engine files", async () => {
    const { dir } = await copyPreviewEngines({ appDir: workDir, log: () => {} });

    const worker = readFileSync(path.join(dir, "workers/presentation.js"), "utf8");

    // The engine stays one copied file set; the worker only points at it.
    const imports = [...worker.matchAll(/"(\.\.\/[^"]+)"/g)].map((match) => match[1]);
    expect(imports).toContain("../pptx/index.js");
    expect(imports.some((url) => url.startsWith("../npm/@betteroffice/fonts@"))).toBe(true);
    for (const url of imports) expect(existsSync(path.join(dir, "workers", url))).toBe(true);
    expect(worker).not.toContain('from"@betteroffice/');
    expect(worker).not.toContain("node_modules");
    expect(readFileSync(path.join(outputRoot, "loader.js"), "utf8")).toContain(
      "presentationWorker",
    );
    expect(existsSync(path.join(dir, "pptx/index.js"))).toBe(true);
  }, 120_000);

  test("builds the OpenDocument worker against the copied engine files", async () => {
    const { dir } = await copyPreviewEngines({ appDir: workDir, log: () => {} });

    const worker = readFileSync(path.join(dir, "workers/open-document.js"), "utf8");

    // The spreadsheet copy text comes from the copied engine file, not from a bundled copy. Only
    // module imports count: the bundled zip library also holds relative `require` strings.
    const imports = [...worker.matchAll(/\bfrom\s*"(\.\.\/[^"]+)"/g)].map((match) => match[1]);
    expect(imports).toContain("../xlsx/headless.js");
    for (const url of imports) expect(existsSync(path.join(dir, "workers", url))).toBe(true);
    expect(worker).not.toContain("node_modules");
    expect(worker).toContain("See ../LICENSE.t3code");
    expect(worker).toContain("Contains code adapted from opencode (MIT)");
  }, 120_000);

  test("builds the Excel worker against the copied engine files", async () => {
    const { dir } = await copyPreviewEngines({ appDir: workDir, log: () => {} });

    const worker = readFileSync(path.join(dir, "workers/spreadsheet.js"), "utf8");
    const loader = readFileSync(path.join(outputRoot, "loader.js"), "utf8");

    const imports = [...worker.matchAll(/"(\.\.\/[^"]+)"/g)].map((match) => match[1]);
    expect(imports).toContain("../xlsx/index.js");
    expect(imports).toContain("../xlsx/headless.js");
    expect(imports.some((url) => url.startsWith("../npm/@betteroffice/fonts@"))).toBe(true);
    for (const url of imports) expect(existsSync(path.join(dir, "workers", url))).toBe(true);
    expect(worker).not.toContain("node_modules");
    expect(worker).toContain("Contains code ported from t3code (MIT). See ../LICENSE.t3code");
    expect(worker).toContain("Contains code adapted from opencode (MIT)");
    expect(loader).toContain("workers/spreadsheet.js");
  }, 120_000);

  test("ships the licence files the worker headers point at, and the licences of what they bundle", async () => {
    const { dir } = await copyPreviewEngines({ appDir: workDir, log: () => {} });

    // A worker header ends with "See ../LICENSE.<name>", relative to `workers/`.
    expect(readFileSync(path.join(dir, "LICENSE.t3code"), "utf8")).toContain("T3 Tools Inc.");
    expect(readFileSync(path.join(dir, "LICENSE.opencode"), "utf8")).toContain("MIT License");
    const prepare = readFileSync(path.join(dir, "workers/office-prepare.js"), "utf8");
    const word = readFileSync(path.join(dir, "workers/word-document.js"), "utf8");
    expect(prepare).toContain("Contains code ported from t3code (MIT). See ../LICENSE.t3code");
    expect(word).toContain("Contains code ported from t3code (MIT). See ../LICENSE.t3code");
    expect(word).toContain("Contains code adapted from opencode (MIT)");
    expect(word).toContain("See ../LICENSE.opencode");
    const presentation = readFileSync(path.join(dir, "workers/presentation.js"), "utf8");
    expect(presentation).toContain("Contains code ported from t3code (MIT). See ../LICENSE.t3code");
    expect(presentation).toContain("Contains code adapted from opencode (MIT)");
    expect(presentation).toContain("See ../LICENSE.opencode");
    expect(readdirSync(path.join(dir, "workers/licenses/zod")).length).toBeGreaterThan(0);
    for (const pkg of [
      "jszip",
      "lie",
      "immediate",
      "setimmediate",
      "readable-stream",
      "pako",
      "saxes",
    ]) {
      const folder = path.join(dir, "workers/licenses", pkg);
      expect(readdirSync(folder).length, pkg).toBeGreaterThan(0);
    }
    expect(readFileSync(path.join(dir, "workers/licenses/saxes/LICENSE"), "utf8")).toContain(
      "ISC License",
    );
  }, 120_000);

  test("ships the image decode worker and the HEIC decoder with their licences", async () => {
    const { dir } = await copyPreviewEngines({ appDir: workDir, log: () => {} });

    const worker = readFileSync(path.join(dir, "workers/image-decode.js"), "utf8");
    expect(worker).toContain("Ported from t3code (MIT)");
    // The worker imports the decoder by URL; the 3 MB library is not inside it.
    expect(worker.length).toBeLessThan(1024 * 1024);
    for (const pkg of ["tiff", "fflate", "iobuffer"]) {
      expect(readdirSync(path.join(dir, "workers/licenses", pkg)).length, pkg).toBeGreaterThan(0);
    }
    // The decoder is the package file byte for byte, so a user can swap it for another build.
    const shipped = readFileSync(path.join(dir, "heic-to/heic-to.js"));
    const packaged = readFileSync(
      path.resolve(appDir, "../../node_modules/heic-to/dist/csp/heic-to.js"),
    );
    expect(createHash("sha256").update(shipped).digest("hex")).toBe(
      createHash("sha256").update(packaged).digest("hex"),
    );
    expect(readFileSync(path.join(dir, "heic-to/LICENSE"), "utf8")).toContain(
      "GNU LESSER GENERAL PUBLIC LICENSE",
    );
    expect(readFileSync(path.join(dir, "heic-to/NOTICE"), "utf8")).toContain("heic-to 1.5.2");
    expect(readFileSync(path.join(dir, "heic-to/COPYING.GPL-3.0"), "utf8")).toContain(
      "GNU GENERAL PUBLIC LICENSE",
    );
    const loader = readFileSync(path.join(outputRoot, "loader.js"), "utf8");
    expect(loader).toContain("workers/image-decode.js");
    expect(loader).toContain("heic-to/heic-to.js");
  });

  test("ships the SQLite worker as a classic script that imports the shipped sql.js", async () => {
    const { dir } = await copyPreviewEngines({ appDir: workDir, log: () => {} });

    const text = readFileSync(path.join(dir, "workers/sqlite.js"), "utf8");

    expect(text).toContain("Ported from t3code (MIT)");
    expect(text).toContain("importScripts(");
    // A top-level `import` or `export` fails to parse as a classic script.
    expect(() => new vm.Script(text)).not.toThrow();
    expect(readFileSync(path.join(dir, "LICENSE.t3code"), "utf8")).toBe(
      readFileSync(path.join(appDir, "src/file-panels/preview/LICENSE.t3code"), "utf8"),
    );
    expect(readFileSync(path.join(dir, "sqljs/LICENSE"), "utf8")).toMatch(/^MIT license/);
    expect(existsSync(path.join(dir, "sqljs/sql-wasm.js"))).toBe(true);
    expect(existsSync(path.join(dir, "sqljs/sql-wasm.wasm"))).toBe(true);
    expect(readFileSync(path.join(outputRoot, "loader.js"), "utf8")).toContain("workers/sqlite.js");
  }, 120_000);
});
