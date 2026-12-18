import type { ParsedDiffFile } from "@getpaseo/protocol/messages";
import type { DiffLine } from "@/git/use-diff-query";

type ReviewSide = "old" | "new";
type ReviewableLineType = "add" | "remove" | "context";

export interface ReviewableDiffTargetKeyInput {
  filePath: string;
  side: ReviewSide;
  lineNumber: number;
}

export interface ReviewableDiffTarget {
  key: string;
  filePath: string;
  hunkHeader: string;
  hunkIndex: number;
  lineIndex: number;
  oldLineNumber: number | null;
  newLineNumber: number | null;
  side: ReviewSide;
  lineNumber: number;
  lineType: ReviewableLineType;
  content: string;
}

export function buildReviewableDiffTargetKey(input: ReviewableDiffTargetKeyInput): string {
  return `${input.filePath}:${input.side}:${input.lineNumber}`;
}

export interface NumberedDiffCell extends ReviewableDiffTarget {
  line: DiffLine;
}

export interface NumberedDiffLine {
  key: string;
  filePath: string;
  hunkHeader: string;
  hunkIndex: number;
  lineIndex: number;
  line: DiffLine;
  oldLineNumber: number | null;
  newLineNumber: number | null;
  unifiedCell: NumberedDiffCell | null;
  oldCell: NumberedDiffCell | null;
  newCell: NumberedDiffCell | null;
}

export interface NumberedDiffHunk {
  hunkIndex: number;
  hunkHeader: string;
  lines: NumberedDiffLine[];
}

export interface SplitDiffDisplayLine {
  type: DiffLine["type"];
  content: string;
  tokens?: DiffLine["tokens"];
  lineNumber: number | null;
  reviewTarget: ReviewableDiffTarget | null;
  hunkIndex: number;
  lineIndex: number;
  side: "old" | "new";
}

export interface UnifiedDiffDisplayLine {
  key: string;
  hunkIndex: number;
  lineIndex: number;
  line: DiffLine;
  lineNumber: number | null;
  reviewTarget: ReviewableDiffTarget | null;
}

export type SplitDiffRow =
  | {
      kind: "header";
      content: string;
      hunkIndex: number;
      lineIndex: number;
    }
  | {
      kind: "pair";
      left: SplitDiffDisplayLine | null;
      right: SplitDiffDisplayLine | null;
    };

function toSplitDisplayLine(cell: NumberedDiffCell | null): SplitDiffDisplayLine | null {
  if (!cell) {
    return null;
  }

  return {
    type: cell.lineType,
    content: cell.content,
    ...(cell.line.tokens ? { tokens: cell.line.tokens } : {}),
    lineNumber: cell.lineNumber,
    reviewTarget: toReviewTarget(cell),
    hunkIndex: cell.hunkIndex,
    lineIndex: cell.lineIndex,
    side: cell.side,
  };
}

function toReviewTarget(cell: NumberedDiffCell): ReviewableDiffTarget {
  return {
    key: cell.key,
    filePath: cell.filePath,
    hunkHeader: cell.hunkHeader,
    hunkIndex: cell.hunkIndex,
    lineIndex: cell.lineIndex,
    oldLineNumber: cell.oldLineNumber,
    newLineNumber: cell.newLineNumber,
    side: cell.side,
    lineNumber: cell.lineNumber,
    lineType: cell.lineType,
    content: cell.content,
  };
}

function getHunkHeader(hunk: ParsedDiffFile["hunks"][number]): string {
  const headerLine = hunk.lines.find((line) => line.type === "header");
  return headerLine?.content ?? "@@";
}

/** First old-file line a hunk covers. A hunk with no old lines names the line it follows. */
function hunkFirstOldLine(hunk: ParsedDiffFile["hunks"][number]): number {
  return hunk.oldCount === 0 ? hunk.oldStart + 1 : hunk.oldStart;
}

/** Old-file lines the diff skips between the previous hunk (or the file start) and this hunk. */
export function unmodifiedLinesBeforeHunk(file: ParsedDiffFile, hunkIndex: number): number {
  const hunk = file.hunks[hunkIndex];
  if (!hunk) return 0;
  const previous = file.hunks[hunkIndex - 1];
  const previousEnd = previous ? hunkFirstOldLine(previous) + previous.oldCount : 1;
  return Math.max(0, hunkFirstOldLine(hunk) - previousEnd);
}

type DiffHunk = ParsedDiffFile["hunks"][number];

/** First new-file line a hunk covers. A hunk with no new lines names the line it follows. */
function hunkFirstNewLine(hunk: DiffHunk): number {
  return hunk.newCount === 0 ? hunk.newStart + 1 : hunk.newStart;
}

/**
 * The new-file lines the diff skips between the previous hunk (or the file start) and this hunk.
 * The lines are the same in both files, so the new side reads them from the comparison's head.
 */
export function unmodifiedNewLinesBeforeHunk(
  file: ParsedDiffFile,
  hunkIndex: number,
): { start: number; end: number } | null {
  const skipped = unmodifiedLinesBeforeHunk(file, hunkIndex);
  const hunk = file.hunks[hunkIndex];
  if (!hunk || skipped === 0) return null;
  const end = hunkFirstNewLine(hunk) - 1;
  return { start: end - skipped + 1, end };
}

function formatHunkRange(start: number, count: number): string {
  return count === 1 ? `${start}` : `${start},${count}`;
}

function withHunkRange(hunk: DiffHunk, oldStart: number, newStart: number): DiffHunk {
  const header = `@@ -${formatHunkRange(oldStart, hunk.oldCount)} +${formatHunkRange(newStart, hunk.newCount)} @@`;
  const lines = hunk.lines.map((line, index) =>
    index === 0 && line.type === "header"
      ? { ...line, content: line.content.replace(/^@@[^@]*@@/, header) }
      : line,
  );
  return { ...hunk, oldStart, newStart, lines };
}

/** The first line of the run of fetched lines that ends at the gap's last line. */
function firstExpandedLine(
  gap: { start: number; end: number },
  expanded: ReadonlyMap<number, string>,
): number {
  let first = gap.end + 1;
  while (first > gap.start && expanded.has(first - 1)) first -= 1;
  return first;
}

/**
 * Shows fetched unmodified lines as context. `expanded` maps a new-file line number to its text.
 * Lines that reach the previous hunk join the two hunks; lines that stop short extend the hunk
 * upward, so the bar keeps counting what is still hidden.
 */
export function applyExpandedLines(
  file: ParsedDiffFile,
  expanded: ReadonlyMap<number, string>,
): ParsedDiffFile {
  if (expanded.size === 0) return file;
  const hunks: DiffHunk[] = [];
  for (const [hunkIndex, hunk] of file.hunks.entries()) {
    const gap = unmodifiedNewLinesBeforeHunk(file, hunkIndex);
    const first = gap ? firstExpandedLine(gap, expanded) : 0;
    const known = gap ? gap.end + 1 - first : 0;
    if (!gap || known === 0) {
      hunks.push(hunk);
      continue;
    }
    const context = Array.from({ length: known }, (_, index) => ({
      type: "context" as const,
      content: expanded.get(first + index) ?? "",
    }));
    const hasHeader = hunk.lines[0]?.type === "header";
    const header = hasHeader ? hunk.lines.slice(0, 1) : [];
    const body = hasHeader ? hunk.lines.slice(1) : hunk.lines;
    const previous = hunks.at(-1);
    if (previous && known === gap.end - gap.start + 1) {
      hunks[hunks.length - 1] = {
        ...previous,
        oldCount: previous.oldCount + known + hunk.oldCount,
        newCount: previous.newCount + known + hunk.newCount,
        lines: [...previous.lines, ...context, ...body],
      };
      const merged = hunks[hunks.length - 1];
      hunks[hunks.length - 1] = withHunkRange(
        merged,
        hunkFirstOldLine(previous),
        hunkFirstNewLine(previous),
      );
      continue;
    }
    hunks.push(
      withHunkRange(
        {
          ...hunk,
          oldCount: hunk.oldCount + known,
          newCount: hunk.newCount + known,
          lines: [...header, ...context, ...body],
        },
        hunkFirstOldLine(hunk) - known,
        hunkFirstNewLine(hunk) - known,
      ),
    );
  }
  return { ...file, hunks };
}

export function buildNumberedDiffHunks(file: ParsedDiffFile): NumberedDiffHunk[] {
  const numberedHunks: NumberedDiffHunk[] = [];
  for (const [hunkIndex, hunk] of file.hunks.entries()) {
    let oldLineNo = hunk.oldStart;
    let newLineNo = hunk.newStart;
    const hunkHeader = getHunkHeader(hunk);
    const lines: NumberedDiffLine[] = [];

    for (const [lineIndex, line] of hunk.lines.entries()) {
      let oldLineNumber: number | null = null;
      let newLineNumber: number | null = null;

      if (line.type === "remove") {
        oldLineNumber = oldLineNo;
        oldLineNo += 1;
      } else if (line.type === "add") {
        newLineNumber = newLineNo;
        newLineNo += 1;
      } else if (line.type === "context") {
        oldLineNumber = oldLineNo;
        newLineNumber = newLineNo;
        oldLineNo += 1;
        newLineNo += 1;
      }

      const oldCell = buildNumberedCell({
        filePath: file.path,
        hunkHeader,
        hunkIndex,
        lineIndex,
        line,
        oldLineNumber,
        newLineNumber,
        side: "old",
      });
      const newCell = buildNumberedCell({
        filePath: file.path,
        hunkHeader,
        hunkIndex,
        lineIndex,
        line,
        oldLineNumber,
        newLineNumber,
        side: "new",
      });

      lines.push({
        key: `${hunkIndex}-${lineIndex}`,
        filePath: file.path,
        hunkHeader,
        hunkIndex,
        lineIndex,
        line,
        oldLineNumber,
        newLineNumber,
        unifiedCell: line.type === "remove" ? oldCell : newCell,
        oldCell,
        newCell,
      });
    }

    numberedHunks.push({ hunkIndex, hunkHeader, lines });
  }

  return numberedHunks;
}

function buildNumberedCell(input: {
  filePath: string;
  hunkHeader: string;
  hunkIndex: number;
  lineIndex: number;
  line: DiffLine;
  oldLineNumber: number | null;
  newLineNumber: number | null;
  side: ReviewSide;
}): NumberedDiffCell | null {
  if (input.line.type === "header") {
    return null;
  }
  if (input.line.type === "remove" && input.side !== "old") {
    return null;
  }
  if (input.line.type === "add" && input.side !== "new") {
    return null;
  }

  const lineNumber = input.side === "old" ? input.oldLineNumber : input.newLineNumber;
  if (lineNumber === null) {
    return null;
  }

  return {
    key: buildReviewableDiffTargetKey({
      filePath: input.filePath,
      side: input.side,
      lineNumber,
    }),
    filePath: input.filePath,
    hunkHeader: input.hunkHeader,
    hunkIndex: input.hunkIndex,
    lineIndex: input.lineIndex,
    oldLineNumber: input.oldLineNumber,
    newLineNumber: input.newLineNumber,
    side: input.side,
    lineNumber,
    lineType: input.line.type,
    content: input.line.content,
    line: input.line,
  };
}

export function buildUnifiedDiffLines(file: ParsedDiffFile): UnifiedDiffDisplayLine[] {
  return buildNumberedDiffHunks(file).flatMap((hunk) =>
    hunk.lines.map((numberedLine) => ({
      key: numberedLine.key,
      hunkIndex: numberedLine.hunkIndex,
      lineIndex: numberedLine.lineIndex,
      line: numberedLine.line,
      lineNumber: numberedLine.unifiedCell?.lineNumber ?? null,
      reviewTarget: numberedLine.unifiedCell ? toReviewTarget(numberedLine.unifiedCell) : null,
    })),
  );
}

export function buildSplitDiffRows(file: ParsedDiffFile): SplitDiffRow[] {
  const rows: SplitDiffRow[] = [];

  for (const hunk of buildNumberedDiffHunks(file)) {
    const headerLine = hunk.lines.find((line) => line.line.type === "header");
    rows.push({
      kind: "header",
      content: hunk.hunkHeader,
      hunkIndex: hunk.hunkIndex,
      lineIndex: headerLine?.lineIndex ?? 0,
    });

    let pendingRemovals: NumberedDiffCell[] = [];
    let pendingAdditions: NumberedDiffCell[] = [];

    const flushPendingRows = () => {
      const pairCount = Math.max(pendingRemovals.length, pendingAdditions.length);
      for (let index = 0; index < pairCount; index += 1) {
        const removal = pendingRemovals[index] ?? null;
        const addition = pendingAdditions[index] ?? null;
        rows.push({
          kind: "pair",
          left: toSplitDisplayLine(removal),
          right: toSplitDisplayLine(addition),
        });
      }
      pendingRemovals = [];
      pendingAdditions = [];
    };

    for (const numberedLine of hunk.lines) {
      if (numberedLine.line.type === "header") {
        continue;
      }

      if (numberedLine.line.type === "remove") {
        if (numberedLine.oldCell) {
          pendingRemovals.push(numberedLine.oldCell);
        }
        continue;
      }

      if (numberedLine.line.type === "add") {
        if (numberedLine.newCell) {
          pendingAdditions.push(numberedLine.newCell);
        }
        continue;
      }

      flushPendingRows();

      if (numberedLine.line.type === "context") {
        rows.push({
          kind: "pair",
          left: toSplitDisplayLine(numberedLine.oldCell),
          right: toSplitDisplayLine(numberedLine.newCell),
        });
      }
    }

    flushPendingRows();
  }

  return rows;
}
