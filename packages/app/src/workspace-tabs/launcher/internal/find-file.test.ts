import { describe, expect, it, vi } from "vitest";
import { findWorkspaceFileByName } from "./find-file";

describe("findWorkspaceFileByName", () => {
  it("asks for one file whose path ends with the typed name", async () => {
    const getDirectorySuggestions = vi.fn(async () => ({
      entries: [
        { path: "src", kind: "directory" as const },
        { path: "packages/app/src/index.ts", kind: "file" as const },
      ],
      error: null,
    }));

    await expect(
      findWorkspaceFileByName({ getDirectorySuggestions, cwd: "/repo", query: "index.ts" }),
    ).resolves.toBe("packages/app/src/index.ts");
    expect(getDirectorySuggestions).toHaveBeenCalledWith({
      query: "index.ts",
      cwd: "/repo",
      includeFiles: true,
      includeDirectories: false,
      matchMode: "suffix",
      limit: 1,
    });
  });

  it("returns null when nothing matches, the daemon reports an error, or the request fails", async () => {
    const none = async () => ({ entries: [], error: null });
    const failed = async () => ({ entries: [{ path: "a.ts", kind: "file" as const }], error: "x" });
    const rejected = async () => {
      throw new Error("offline");
    };

    for (const getDirectorySuggestions of [none, failed, rejected]) {
      await expect(
        findWorkspaceFileByName({ getDirectorySuggestions, cwd: "/repo", query: "a.ts" }),
      ).resolves.toBeNull();
    }
  });
});
