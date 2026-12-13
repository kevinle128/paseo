import { describe, expect, it } from "vitest";
import {
  buildZipTree,
  flattenZipTree,
  zipFolderLabel,
  zipTreeNodeKey,
  type ZipEntry,
} from "./zip-tree";

function file(path: string): ZipEntry {
  return {
    path,
    name: path.split("/").findLast(Boolean) ?? path,
    isDirectory: false,
    sizeBytes: 1,
    bytes: new Uint8Array(1),
  };
}

const tree = buildZipTree(
  ["a/b/c.txt", "a/b/d.txt", "top.txt", "../up.txt"].map((path) => file(path)),
);

describe("buildZipTree", () => {
  it("lists folders first, collapses a single-child chain and keeps .. as a literal folder", () => {
    expect(tree.map((node) => node.label)).toEqual(["..", "a/b", "top.txt"]);
    const folder = tree.find((node) => node.label === "a/b");
    expect(folder?.children.map((node) => node.label)).toEqual(["c.txt", "d.txt"]);
    expect(folder?.fileCount).toBe(2);
  });
});

describe("flattenZipTree", () => {
  it("shows every row with no filter and no collapsed folder", () => {
    expect(flattenZipTree(tree, new Set(), "").map((row) => row.node.label)).toEqual([
      "..",
      "up.txt",
      "a/b",
      "c.txt",
      "d.txt",
      "top.txt",
    ]);
  });

  it("keeps only the matching branch for a filter", () => {
    expect(flattenZipTree(tree, new Set(), "C.TXT").map((row) => row.node.label)).toEqual([
      "a/b",
      "c.txt",
    ]);
  });

  it("hides the children of a collapsed folder", () => {
    expect(flattenZipTree(tree, new Set(["a/b"]), "").map((row) => row.node.label)).toEqual([
      "..",
      "up.txt",
      "a/b",
      "top.txt",
    ]);
  });
});

describe("zipFolderLabel", () => {
  it("shortens a deep folder label", () => {
    expect(zipFolderLabel("a/b/c/d")).toEqual({ prefix: "a/…/c/", name: "d" });
    expect(zipFolderLabel("a/b")).toEqual({ prefix: "a/", name: "b" });
    expect(zipFolderLabel("a")).toEqual({ prefix: "", name: "a" });
  });
});

describe("zipTreeNodeKey", () => {
  it("keeps a file apart from the folder its name implies and from an absolute twin", () => {
    const nodes = buildZipTree(
      ["assets", "assets/logo.png", "/abs/root.txt", "abs/root.txt"].map(file),
    );
    const rows = flattenZipTree(nodes, new Set(), "");
    const keys = rows.map((row) => zipTreeNodeKey(row.node));
    expect(new Set(keys).size).toBe(keys.length);
    const opened = rows.flatMap((row) => (row.node.entry ? [row.node.entry.path] : []));
    expect(opened.sort()).toEqual(["/abs/root.txt", "abs/root.txt", "assets", "assets/logo.png"]);
  });

  it("builds full folder paths for a deeply nested listing", () => {
    const deep = `${Array.from({ length: 200 }, (_, index) => `d${index}`).join("/")}/leaf.txt`;
    const [folder] = buildZipTree([file(deep)]);
    expect(folder?.path).toBe(deep.slice(0, -"/leaf.txt".length));
    expect(folder?.children[0]?.entry?.path).toBe(deep);
  });
});
