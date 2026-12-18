import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ParsedDiffFile } from "@getpaseo/protocol/messages";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { applyExpandedLines, unmodifiedNewLinesBeforeHunk } from "@/utils/diff-layout";
import {
  resolveWorkingDiffEndpoints,
  type WorkingDiffComparison,
} from "./working-diff-comparison/state";

// Matches the daemon's per-request cap. A longer gap expands from the hunk outward.
const MAX_LINES_PER_EXPANSION = 2000;

interface ExpandedFile {
  /** Expansions apply to the exact diff file they were fetched for; a new diff drops them. */
  source: ParsedDiffFile;
  lines: Map<number, string>;
}

interface UseExpandedDiffFilesInput {
  serverId: string;
  cwd: string;
  mode: WorkingDiffComparison;
  baseRef?: string;
  files: ParsedDiffFile[];
  /** The host serves `diff.file_lines.get.request`. Without it the bars stay plain text. */
  enabled: boolean;
}

interface ExpandedState {
  key: string;
  files: Map<string, ExpandedFile>;
}

function mergeExpandedLines(
  previous: ExpandedState,
  fetched: {
    key: string;
    path: string;
    source: ParsedDiffFile;
    startLine: number;
    lines: string[];
  },
): ExpandedState {
  const files = previous.key === fetched.key ? previous.files : new Map<string, ExpandedFile>();
  const entry = files.get(fetched.path);
  const merged = new Map(entry?.source === fetched.source ? entry.lines : undefined);
  fetched.lines.forEach((line, index) => merged.set(fetched.startLine + index, line));
  return {
    key: fetched.key,
    files: new Map(files).set(fetched.path, { source: fetched.source, lines: merged }),
  };
}

/**
 * Lets the "N unmodified lines" bars expand. The lines come from the comparison's own head
 * revision, so a commit or the index never shows the working file.
 */
export function useExpandedDiffFiles({
  serverId,
  cwd,
  mode,
  baseRef,
  files,
  enabled,
}: UseExpandedDiffFilesInput): {
  files: ParsedDiffFile[];
  onExpandUnmodified: ((path: string, hunkIndex: number) => void) | undefined;
} {
  const client = useHostRuntimeClient(serverId);
  const comparisonKey = `${serverId}\u0000${cwd}\u0000${mode}\u0000${baseRef ?? ""}`;
  const [expanded, setExpanded] = useState<ExpandedState>({
    key: comparisonKey,
    files: new Map(),
  });
  const current = expanded.key === comparisonKey ? expanded.files : null;
  const displayedRef = useRef<ParsedDiffFile[]>(files);
  const sourceRef = useRef<ParsedDiffFile[]>(files);
  const pendingRef = useRef(new Set<string>());
  const comparisonKeyRef = useRef(comparisonKey);
  useEffect(() => {
    sourceRef.current = files;
  }, [files]);
  useEffect(() => {
    comparisonKeyRef.current = comparisonKey;
  }, [comparisonKey]);

  const displayed = useMemo(
    () =>
      !current || current.size === 0
        ? files
        : files.map((file) => {
            const entry = current?.get(file.path);
            return entry && entry.source === file ? applyExpandedLines(file, entry.lines) : file;
          }),
    [current, files],
  );
  useEffect(() => {
    displayedRef.current = displayed;
  }, [displayed]);

  const head = useMemo(() => resolveWorkingDiffEndpoints({ mode, baseRef })?.head, [mode, baseRef]);
  const onExpandUnmodified = useCallback(
    (path: string, hunkIndex: number) => {
      const shown = displayedRef.current.find((file) => file.path === path);
      const source = sourceRef.current.find((file) => file.path === path);
      const gap = shown ? unmodifiedNewLinesBeforeHunk(shown, hunkIndex) : null;
      if (!client || !head || !source || !gap) return;
      const requestKey = `${comparisonKey}\u0000${path}\u0000${gap.end}`;
      if (pendingRef.current.has(requestKey)) return;
      pendingRef.current.add(requestKey);
      const startLine = Math.max(gap.start, gap.end - MAX_LINES_PER_EXPANSION + 1);
      void (async () => {
        try {
          const lines = await client.readDiffFileLines({
            cwd,
            endpoint: head,
            path,
            startLine,
            endLine: gap.end,
          });
          // A response for a comparison or diff file the user has moved on from is stale.
          const stillCurrent =
            comparisonKeyRef.current === comparisonKey &&
            sourceRef.current.find((file) => file.path === path) === source;
          if (!stillCurrent) return;
          setExpanded((previous) =>
            mergeExpandedLines(previous, { key: comparisonKey, path, source, startLine, lines }),
          );
        } catch (error) {
          console.error("[diff] expanding unmodified lines failed", { path, error });
        } finally {
          pendingRef.current.delete(requestKey);
        }
      })();
    },
    [client, comparisonKey, cwd, head],
  );

  return {
    files: displayed,
    onExpandUnmodified: enabled && client && head ? onExpandUnmodified : undefined,
  };
}
