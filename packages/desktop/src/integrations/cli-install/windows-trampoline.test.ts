import { promises } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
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

it("keeps a trampoline whose previous shim still exists", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-cli-"));
  const target = join(dir, "paseo.cmd");
  const upstream = buildCmdTrampoline(String.raw`C:\Paseo\resources\bin\paseo.cmd`);
  const access = vi.spyOn(promises, "access").mockResolvedValue(undefined);
  try {
    await writeFile(target, upstream);
    await migrateWindowsTrampoline(target, String.raw`C:\Paseo MF\resources\bin\paseo.cmd`);
    expect(access).toHaveBeenCalledWith(String.raw`C:\Paseo\resources\bin\paseo.cmd`);
    expect(await readFile(target, "utf8")).toBe(upstream);
  } finally {
    access.mockRestore();
    await rm(dir, { recursive: true, force: true });
  }
});
