import { describe, expect, it } from "vitest";
import {
  buildReviewableDiffTargetKey,
  buildSplitDiffRows,
  buildUnifiedDiffLines,
  applyExpandedLines,
  unmodifiedLinesBeforeHunk,
  unmodifiedNewLinesBeforeHunk,
} from "./diff-layout";
import type { ParsedDiffFile } from "@/git/use-diff-query";
import type { ReviewableDiffTarget } from "./diff-layout";

function makeFile(
  lines: ParsedDiffFile["hunks"][number]["lines"],
  options: { oldStart?: number; newStart?: number } = {},
): ParsedDiffFile {
  const oldStart = options.oldStart ?? 10;
  const newStart = options.newStart ?? 10;
  return {
    path: "example.ts",
    isNew: false,
    isDeleted: false,
    additions: lines.filter((line) => line.type === "add").length,
    deletions: lines.filter((line) => line.type === "remove").length,
    status: "ok",
    hunks: [
      {
        oldStart,
        oldCount: 4,
        newStart,
        newCount: 5,
        lines,
      },
    ],
  };
}

function expectReviewTarget(
  target: ReviewableDiffTarget | null | undefined,
  expected: Omit<ReviewableDiffTarget, "key" | "filePath">,
) {
  expect(target).toMatchObject({
    filePath: "example.ts",
    ...expected,
  });
  expect(target?.key).toBe(
    buildReviewableDiffTargetKey({
      filePath: "example.ts",
      side: expected.side,
      lineNumber: expected.lineNumber,
    }),
  );
}

describe("buildSplitDiffRows", () => {
  it("uses one canonical persisted key for rendered review targets", () => {
    const rows = buildSplitDiffRows(
      makeFile([
        { type: "header", content: "@@ -10,1 +20,1 @@" },
        { type: "context", content: "same line" },
      ]),
    );

    if (rows[1]?.kind !== "pair") {
      throw new Error("Expected split pair row");
    }
    expect(rows[1].left?.reviewTarget?.key).toBe("example.ts:old:10");
    expect(rows[1].right?.reviewTarget?.key).toBe("example.ts:new:10");
  });

  it("pairs replacement runs by index", () => {
    const rows = buildSplitDiffRows(
      makeFile([
        { type: "header", content: "@@ -10,2 +10,2 @@" },
        { type: "remove", content: "before one" },
        { type: "remove", content: "before two" },
        { type: "add", content: "after one" },
        { type: "add", content: "after two" },
      ]),
    );

    expect(rows).toHaveLength(3);
    expect(rows[1]).toMatchObject({
      kind: "pair",
      left: { type: "remove", content: "before one", lineNumber: 10 },
      right: { type: "add", content: "after one", lineNumber: 10 },
    });
    expect(rows[2]).toMatchObject({
      kind: "pair",
      left: { type: "remove", content: "before two", lineNumber: 11 },
      right: { type: "add", content: "after two", lineNumber: 11 },
    });
  });

  it("keeps unmatched additions on the right side only", () => {
    const rows = buildSplitDiffRows(
      makeFile([
        { type: "header", content: "@@ -10,1 +10,2 @@" },
        { type: "remove", content: "before" },
        { type: "add", content: "after one" },
        { type: "add", content: "after two" },
      ]),
    );

    expect(rows[2]).toMatchObject({
      kind: "pair",
      left: null,
      right: { type: "add", content: "after two", lineNumber: 11 },
    });
  });

  it("duplicates context rows on both sides", () => {
    const rows = buildSplitDiffRows(
      makeFile([
        { type: "header", content: "@@ -10,1 +10,1 @@" },
        { type: "context", content: "same line" },
      ]),
    );

    expect(rows[1]).toMatchObject({
      kind: "pair",
      left: { type: "context", content: "same line", lineNumber: 10 },
      right: { type: "context", content: "same line", lineNumber: 10 },
    });
  });

  it("emits old and new review targets for split context cells", () => {
    const rows = buildSplitDiffRows(
      makeFile(
        [
          { type: "header", content: "@@ -10,1 +20,1 @@" },
          { type: "context", content: "same line" },
        ],
        { newStart: 20 },
      ),
    );

    expect(rows[0]).toEqual({
      kind: "header",
      content: "@@ -10,1 +20,1 @@",
      hunkIndex: 0,
      lineIndex: 0,
    });
    expect(rows[1]).toMatchObject({
      kind: "pair",
      left: { type: "context", content: "same line", lineNumber: 10 },
      right: { type: "context", content: "same line", lineNumber: 20 },
    });
    if (rows[1]?.kind !== "pair") {
      throw new Error("Expected split pair row");
    }
    expectReviewTarget(rows[1].left?.reviewTarget, {
      hunkHeader: "@@ -10,1 +20,1 @@",
      hunkIndex: 0,
      lineIndex: 1,
      oldLineNumber: 10,
      newLineNumber: 20,
      side: "old",
      lineNumber: 10,
      lineType: "context",
      content: "same line",
    });
    expectReviewTarget(rows[1].right?.reviewTarget, {
      hunkHeader: "@@ -10,1 +20,1 @@",
      hunkIndex: 0,
      lineIndex: 1,
      oldLineNumber: 10,
      newLineNumber: 20,
      side: "new",
      lineNumber: 20,
      lineType: "context",
      content: "same line",
    });
  });

  it("does not emit review targets for split headers or empty cells", () => {
    const rows = buildSplitDiffRows(
      makeFile([
        { type: "header", content: "@@ -10,1 +10,2 @@" },
        { type: "add", content: "after" },
      ]),
    );

    expect(rows[0]).toEqual({
      kind: "header",
      content: "@@ -10,1 +10,2 @@",
      hunkIndex: 0,
      lineIndex: 0,
    });
    expect(rows[1]).toMatchObject({
      kind: "pair",
      left: null,
      right: { type: "add", content: "after", lineNumber: 10 },
    });
    if (rows[1]?.kind !== "pair") {
      throw new Error("Expected split pair row");
    }
    expectReviewTarget(rows[1].right?.reviewTarget, {
      hunkHeader: "@@ -10,1 +10,2 @@",
      hunkIndex: 0,
      lineIndex: 1,
      oldLineNumber: null,
      newLineNumber: 10,
      side: "new",
      lineNumber: 10,
      lineType: "add",
      content: "after",
    });
  });
});

describe("buildUnifiedDiffLines", () => {
  it("computes line numbers per line type within a hunk", () => {
    const lines = buildUnifiedDiffLines(
      makeFile([
        { type: "header", content: "@@ -10,3 +10,4 @@" },
        { type: "context", content: "before" },
        { type: "add", content: "inserted" },
        { type: "remove", content: "removed" },
        { type: "context", content: "after" },
      ]),
    );

    expect(
      lines.map(({ line, lineNumber }) => ({
        type: line.type,
        lineNumber,
        content: line.content,
      })),
    ).toEqual([
      { type: "header", lineNumber: null, content: "@@ -10,3 +10,4 @@" },
      { type: "context", lineNumber: 10, content: "before" },
      { type: "add", lineNumber: 11, content: "inserted" },
      { type: "remove", lineNumber: 11, content: "removed" },
      { type: "context", lineNumber: 12, content: "after" },
    ]);
  });

  it("restarts numbering at each hunk boundary", () => {
    const file: ParsedDiffFile = {
      path: "example.ts",
      isNew: false,
      isDeleted: false,
      additions: 1,
      deletions: 0,
      status: "ok",
      hunks: [
        {
          oldStart: 75,
          oldCount: 2,
          newStart: 75,
          newCount: 3,
          lines: [
            { type: "header", content: "@@ -75,2 +75,3 @@" },
            { type: "context", content: "first" },
            { type: "add", content: "inserted" },
            { type: "context", content: "second" },
          ],
        },
        {
          oldStart: 165,
          oldCount: 2,
          newStart: 166,
          newCount: 2,
          lines: [
            { type: "header", content: "@@ -165,2 +166,2 @@" },
            { type: "context", content: "third" },
            { type: "context", content: "fourth" },
          ],
        },
      ],
    };

    const lines = buildUnifiedDiffLines(file);

    expect(lines[0]?.lineNumber).toBeNull();
    expect(lines[1]?.lineNumber).toBe(75);
    expect(lines[3]?.lineNumber).toBe(77);
    expect(lines[4]?.lineNumber).toBeNull();
    expect(lines[5]?.lineNumber).toBe(166);
    expect(lines[6]?.lineNumber).toBe(167);
  });

  it("emits canonical review targets for unified add, remove, and context lines", () => {
    const lines = buildUnifiedDiffLines(
      makeFile(
        [
          { type: "header", content: "@@ -10,2 +20,2 @@" },
          { type: "context", content: "before" },
          { type: "remove", content: "removed" },
          { type: "add", content: "inserted" },
        ],
        { newStart: 20 },
      ),
    );

    expect(lines[0]?.reviewTarget).toBeNull();
    expectReviewTarget(lines[1]?.reviewTarget, {
      hunkHeader: "@@ -10,2 +20,2 @@",
      hunkIndex: 0,
      lineIndex: 1,
      oldLineNumber: 10,
      newLineNumber: 20,
      side: "new",
      lineNumber: 20,
      lineType: "context",
      content: "before",
    });
    expectReviewTarget(lines[2]?.reviewTarget, {
      hunkHeader: "@@ -10,2 +20,2 @@",
      hunkIndex: 0,
      lineIndex: 2,
      oldLineNumber: 11,
      newLineNumber: null,
      side: "old",
      lineNumber: 11,
      lineType: "remove",
      content: "removed",
    });
    expectReviewTarget(lines[3]?.reviewTarget, {
      hunkHeader: "@@ -10,2 +20,2 @@",
      hunkIndex: 0,
      lineIndex: 3,
      oldLineNumber: null,
      newLineNumber: 21,
      side: "new",
      lineNumber: 21,
      lineType: "add",
      content: "inserted",
    });
  });
});

describe("unmodifiedLinesBeforeHunk", () => {
  function fileWithHunks(hunks: Array<[oldStart: number, oldCount: number]>): ParsedDiffFile {
    return {
      path: "a.ts",
      isNew: false,
      isDeleted: false,
      additions: 0,
      deletions: 0,
      hunks: hunks.map(([oldStart, oldCount]) => ({
        oldStart,
        oldCount,
        newStart: oldStart,
        newCount: oldCount,
        lines: [],
      })),
    };
  }

  it("counts the old lines above the first hunk", () => {
    expect(unmodifiedLinesBeforeHunk(fileWithHunks([[10, 3]]), 0)).toBe(9);
    expect(unmodifiedLinesBeforeHunk(fileWithHunks([[1, 3]]), 0)).toBe(0);
  });

  it("counts the old lines between two hunks", () => {
    expect(
      unmodifiedLinesBeforeHunk(
        fileWithHunks([
          [10, 3],
          [20, 2],
        ]),
        1,
      ),
    ).toBe(7);
    expect(
      unmodifiedLinesBeforeHunk(
        fileWithHunks([
          [10, 3],
          [13, 2],
        ]),
        1,
      ),
    ).toBe(0);
  });

  it("treats a hunk without old lines as sitting after the line it names", () => {
    expect(unmodifiedLinesBeforeHunk(fileWithHunks([[5, 0]]), 0)).toBe(5);
    expect(unmodifiedLinesBeforeHunk(fileWithHunks([[0, 0]]), 0)).toBe(0);
    expect(
      unmodifiedLinesBeforeHunk(
        fileWithHunks([
          [5, 0],
          [9, 2],
        ]),
        1,
      ),
    ).toBe(3);
  });

  it("returns zero for a missing hunk", () => {
    expect(unmodifiedLinesBeforeHunk(fileWithHunks([]), 0)).toBe(0);
  });
});

describe("expanding unmodified lines", () => {
  const source: ParsedDiffFile = {
    path: "a.ts",
    isNew: false,
    isDeleted: false,
    additions: 2,
    deletions: 2,
    hunks: [
      {
        oldStart: 4,
        oldCount: 3,
        newStart: 4,
        newCount: 3,
        lines: [
          { type: "header", content: "@@ -4,3 +4,3 @@ fn" },
          { type: "context", content: "l4" },
          { type: "remove", content: "old5" },
          { type: "add", content: "new5" },
          { type: "context", content: "l6" },
        ],
      },
      {
        oldStart: 14,
        oldCount: 3,
        newStart: 14,
        newCount: 3,
        lines: [
          { type: "header", content: "@@ -14,3 +14,3 @@" },
          { type: "context", content: "l14" },
          { type: "remove", content: "old15" },
          { type: "add", content: "new15" },
          { type: "context", content: "l16" },
        ],
      },
    ],
  };
  const lines = (from: number, to: number) =>
    new Map(
      Array.from({ length: to - from + 1 }, (_, index) => [from + index, `l${from + index}`]),
    );

  it("names the new-file lines each bar stands for", () => {
    expect(unmodifiedNewLinesBeforeHunk(source, 0)).toEqual({ start: 1, end: 3 });
    expect(unmodifiedNewLinesBeforeHunk(source, 1)).toEqual({ start: 7, end: 13 });
  });

  it("leaves the file untouched until lines are fetched", () => {
    expect(applyExpandedLines(source, new Map())).toBe(source);
  });

  it("extends the first hunk upward and removes its bar once the lines arrive", () => {
    const expanded = applyExpandedLines(source, lines(1, 3));
    expect(expanded.hunks).toHaveLength(2);
    expect(expanded.hunks[0]).toMatchObject({ oldStart: 1, oldCount: 6, newStart: 1, newCount: 6 });
    expect(expanded.hunks[0].lines.slice(0, 5).map((line) => line.content)).toEqual([
      "@@ -1,6 +1,6 @@ fn",
      "l1",
      "l2",
      "l3",
      "l4",
    ]);
    expect(unmodifiedLinesBeforeHunk(expanded, 0)).toBe(0);
    expect(unmodifiedLinesBeforeHunk(expanded, 1)).toBe(7);
  });

  it("keeps a bar for the lines that were not fetched", () => {
    const expanded = applyExpandedLines(source, lines(11, 13));
    expect(expanded.hunks[1]).toMatchObject({
      oldStart: 11,
      oldCount: 6,
      newStart: 11,
      newCount: 6,
    });
    expect(unmodifiedLinesBeforeHunk(expanded, 1)).toBe(4);
  });

  it("joins two hunks when every line between them is fetched", () => {
    const expanded = applyExpandedLines(source, lines(7, 13));
    expect(expanded.hunks).toHaveLength(1);
    expect(expanded.hunks[0]).toMatchObject({
      oldStart: 4,
      oldCount: 13,
      newStart: 4,
      newCount: 13,
    });
    expect(expanded.hunks[0].lines.filter((line) => line.type === "header")).toEqual([
      { type: "header", content: "@@ -4,13 +4,13 @@ fn" },
    ]);
    expect(expanded.hunks[0].lines.map((line) => line.content).slice(4, 12)).toEqual([
      "l6",
      "l7",
      "l8",
      "l9",
      "l10",
      "l11",
      "l12",
      "l13",
    ]);
  });

  it("does not move a hunk that adds lines at its own start", () => {
    const added: ParsedDiffFile = {
      ...source,
      hunks: [
        {
          oldStart: 4,
          oldCount: 0,
          newStart: 5,
          newCount: 2,
          lines: [
            { type: "header", content: "@@ -4,0 +5,2 @@" },
            { type: "add", content: "x" },
            { type: "add", content: "y" },
          ],
        },
      ],
    };
    expect(unmodifiedNewLinesBeforeHunk(added, 0)).toEqual({ start: 1, end: 4 });
    const expanded = applyExpandedLines(added, lines(1, 4));
    expect(expanded.hunks[0]).toMatchObject({ oldStart: 1, oldCount: 4, newStart: 1, newCount: 6 });
  });
});
