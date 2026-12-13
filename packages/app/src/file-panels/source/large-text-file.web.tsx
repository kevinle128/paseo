import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { filePanelBasename } from "../resolve";
import { filePreviewDelimiter } from "../preview/delimited/delimited";
import { LARGE_TEXT_MAX_BYTES } from "../preview/limits";
import { LargeTextViewer } from "../preview/large-text/large-text-viewer.web";
import { PreviewPositionKey, previewPositionKey } from "../preview/large-text/position-memory";
import { usePreviewReadCap } from "../preview/read-cap";
import type { LargeTextFileComponent } from "./large-text-file.types";
import { SourceDownloadButton } from "./source-download-button";
import { TextFileToolbar } from "./toolbar";

/**
 * A text file past the whole-read limit, read by range into the windowed viewer. A table panel
 * shows its Preview or Source as one viewer each, only the shown one mounted, so a toggle reads
 * the file again rather than holding it twice.
 */
function LargeTextFileView({
  file,
  params,
  revision,
  workspaceId,
  host,
  preview,
  view,
  onViewChange,
}: ComponentProps<LargeTextFileComponent>) {
  const cap = usePreviewReadCap(file, LARGE_TEXT_MAX_BYTES, host.id);
  const allowLargeFile = cap.maxBytes === Infinity;
  // Only the Table panel has a delimiter; Markdown, HTML and RTF show plain lines and no toggle.
  const delimiter = preview ? filePreviewDelimiter({ name: params.path }) : null;
  const [attempt, setAttempt] = useState(0);
  const [shown, setShown] = useState(0);
  // `latest` counts disk changes, `applied` the one the current load started with. A change that
  // arrives during a load is applied once the load succeeds; after a failure nothing reloads
  // until the user presses Try again or Load anyway, so a file that is written every second does
  // not fail, reload and flicker in a loop.
  const versions = useRef({ latest: 0, applied: 0, settled: false, failed: false, size: 0 });
  useEffect(
    () =>
      file.watch(() => {
        const state = versions.current;
        state.latest += 1;
        if (state.failed || !state.settled) return;
        setShown((n) => n + 1);
      }),
    [file],
  );
  const handleLoadStart = useCallback(() => {
    const state = versions.current;
    state.applied = state.latest;
    state.settled = false;
    state.failed = false;
  }, []);
  const handleSettled = useCallback(
    (ok: boolean) => {
      const state = versions.current;
      state.settled = true;
      if (!ok) {
        // A load refused for its size, of a file that shrank under the cap while it started, reloads
        // once with the new stat; the reload's size is under the cap, so it cannot refuse it again.
        if (
          !allowLargeFile &&
          state.latest > state.applied &&
          state.size > LARGE_TEXT_MAX_BYTES &&
          file.size <= LARGE_TEXT_MAX_BYTES
        ) {
          state.settled = false;
          setShown((n) => n + 1);
          return;
        }
        state.failed = true;
        return;
      }
      if (state.latest > state.applied) {
        state.settled = false;
        setShown((n) => n + 1);
      }
    },
    [allowLargeFile, file],
  );
  // The handle keeps one file object per tab, so each load reads the size anew: a file that shrank
  // must not keep the size it had when the tab opened. A stat between loads keeps the load's size,
  // or an appended log would restart the load without Try again.
  const loadKey = `${shown}:${attempt}:${delimiter ? view : "plain"}:${allowLargeFile}`;
  const [loaded, setLoaded] = useState(() => ({ key: loadKey, sizeBytes: file.size }));
  if (loaded.key !== loadKey) setLoaded({ key: loadKey, sizeBytes: file.size });
  const sizeBytes = loaded.key === loadKey ? loaded.sizeBytes : file.size;
  useEffect(() => {
    versions.current.size = sizeBytes;
  }, [sizeBytes]);
  const source = useMemo(() => ({ file, sizeBytes }), [file, sizeBytes]);
  const failureActions = useMemo(
    () => (
      <SourceDownloadButton file={file} params={params} workspaceId={workspaceId} host={host} />
    ),
    [file, params, workspaceId, host],
  );
  const handleRetry = useCallback(() => setAttempt((n) => n + 1), []);
  const positionKey = previewPositionKey(host.id, workspaceId, params.path);
  return (
    <View style={styles.container}>
      <TextFileToolbar
        size={file.size}
        view={delimiter ? view : undefined}
        onViewChange={delimiter ? onViewChange : undefined}
      />
      <PreviewPositionKey.Provider value={positionKey}>
        <LargeTextViewer
          key={`${shown}:${attempt}:${delimiter ? view : "plain"}`}
          name={filePanelBasename(params.path)}
          source={source}
          delimiter={view === "preview" ? delimiter : null}
          attempt={attempt}
          onRetry={handleRetry}
          allowLargeFile={allowLargeFile}
          onLoadAnyway={cap.loadAnyway}
          onLoadStart={handleLoadStart}
          onSettled={handleSettled}
          failureActions={failureActions}
          revealLine={params.lineStart ?? null}
          revealRequestId={revision}
        />
      </PreviewPositionKey.Provider>
    </View>
  );
}

const styles = StyleSheet.create({ container: { flex: 1, minHeight: 0 } });

export const LargeTextFile: LargeTextFileComponent | null = LargeTextFileView;
