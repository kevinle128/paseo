// Ported from t3code (MIT), apps/web/src/components/files/AttachmentFilePreview.browser.test.tsx @ 5769aab5. See ../LICENSE.t3code
import { describe, expect, it } from "vitest";
import { tarEntries } from "./tar";
import { archiveFolderRows } from "./archive-rows";
import type { ArchiveFiles } from "./archive-protocol";
import { tarBytes } from "./testing";

const encode = (value: string) => new TextEncoder().encode(value);

function rowsOf(members: Parameters<typeof tarBytes>[0], folder: string) {
  const files: ArchiveFiles = new Map();
  const entries = tarEntries(tarBytes(members), files);
  return archiveFolderRows(entries, folder);
}

describe("archiveFolderRows", () => {
  it("names archive folders whose paths have leading slashes, repeated slashes or ./", () => {
    const members = [
      { path: "/a//hello.txt", bytes: encode("nested hello") },
      { path: "a/hello.txt", bytes: encode("plain hello") },
      // `tar cf x.tar .` names every member from "./"; `tar cf x.tar a/./dot.txt` keeps the inner one.
      { path: "./a/./dot.ipynb", bytes: encode("dot hello") },
      // ...and starts with a directory member for the root itself, named ".".
      { path: ".", type: "5" },
      { path: "a/notes.rtf", bytes: encode("{\\rtf1 rtf hello}") },
    ];
    expect(rowsOf(members, "").map((row) => row.path)).toEqual(["a"]);
    const inside = rowsOf(members, "a/");
    expect(inside.map((row) => row.path.slice(2))).toEqual([
      "dot.ipynb",
      "hello.txt",
      "hello.txt",
      "notes.rtf",
    ]);
    expect(
      inside.filter((row) => row.path.endsWith("hello.txt")).map((row) => row.entryPath),
    ).toEqual(["/a//hello.txt", "a/hello.txt"]);
  });

  it("shows parent and absolute names as literal folders", () => {
    const members = [
      { path: "../escape.txt", bytes: encode("escape body") },
      { path: "/abs/root.txt", bytes: encode("root body") },
      { path: "top.txt", bytes: encode("top") },
    ];
    const root = rowsOf(members, "");
    expect(root.map((row) => [row.path, row.directory])).toEqual([
      ["..", true],
      ["abs", true],
      ["top.txt", false],
    ]);
    const parent = rowsOf(members, "../");
    expect(parent.map((row) => [row.path, row.entryPath])).toEqual([
      ["../escape.txt", "../escape.txt"],
    ]);
  });

  it("adds the size of a folder's files and keeps a folder's own date", () => {
    const rows = rowsOf(
      [
        { path: "d/", type: "5", mtime: 86400 },
        { path: "d/a.txt", bytes: encode("aaa") },
        { path: "d/b.txt", bytes: encode("bb") },
      ],
      "",
    );
    expect(rows).toEqual([
      {
        path: "d",
        entryPath: "d/",
        directory: true,
        size: 5,
        modified: "1970-01-02T00:00:00.000Z",
        link: undefined,
      },
    ]);
  });

  it("leaves the date of a folder inferred from its files blank", () => {
    const members = [
      { path: "d/a.txt", bytes: encode("a"), mtime: 86400 },
      { path: "d/b.txt", bytes: encode("b"), mtime: 172800 },
    ];
    expect(rowsOf(members, "")[0]?.modified).toBeNull();
    expect(rowsOf(members.toReversed(), "")[0]?.modified).toBeNull();
  });
});
