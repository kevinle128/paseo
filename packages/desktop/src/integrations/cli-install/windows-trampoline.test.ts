import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { buildCmdTrampoline, migrateWindowsTrampoline } from "./windows-trampoline";

it("repairs only a missing Paseo shim and leaves custom commands intact", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-cli-"));
  const target = join(dir, "paseo.cmd");
  const old = buildCmdTrampoline(String.raw`C:\Paseo-removed\resources\bin\paseo.cmd`);
  const shim = String.raw`C:\Paseo MF\resources\bin\paseo.cmd`;
  try {
    await migrateWindowsTrampoline(target, shim);
    await expect(readFile(target)).rejects.toMatchObject({ code: "ENOENT" });
    await writeFile(target, old + "\r\necho custom");
    await migrateWindowsTrampoline(target, shim);
    expect(await readFile(target, "utf8")).toBe(old + "\r\necho custom");
    await writeFile(target, old);
    await migrateWindowsTrampoline(target, shim);
    await migrateWindowsTrampoline(target, shim);
    expect(await readFile(target, "utf8")).toBe(buildCmdTrampoline(shim));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
