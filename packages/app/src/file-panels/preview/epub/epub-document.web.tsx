// Ported from t3code (MIT), apps/web/src/components/files/OfficeViewer.tsx @ 5769aab5. See ../LICENSE.t3code
/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- the frame takes the reader's handlers, which read the latest props through a ref */
import { useEffect, useImperativeHandle, useRef, useState, type ReactElement } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { previewEngineUrl } from "@/file-preview/engines/engine-url";
import { ensurePreviewEngines } from "@/file-preview/engines/preview-engines";
import { openExternalUrl } from "@/utils/open-external-url";
import { engineFailure } from "../engine-failure";
import { PreviewError } from "../preview-failure";
import { startWorker } from "../start-worker.web";
import { createEpubDeadlines, type EpubDeadlines } from "./epub-deadlines";
import type { EpubDocumentProps } from "./epub-document-types";
import type { EpubBook, EpubPage, EpubRequest, EpubResult } from "./epub-protocol";
import { ReadingFrame } from "./surface/reading-frame";
import { EpubPaletteSource, useEpubLabels } from "./epub-surface";
import type { EpubSurfacePalette } from "./surface/surface-types";

/** Opens one byte array in a long-lived worker and shows the chapter the reader asks for. */
export function EpubDocument(props: EpubDocumentProps): ReactElement | null {
  const { bytes, attempt, location, zoom, frameTitle } = props;
  const labels = useEpubLabels();
  const [palette, setPalette] = useState<EpubSurfacePalette | null>(null);
  const [book, setBook] = useState<EpubBook | null>(null);
  const [page, setPage] = useState<{ index: number; page: EpubPage } | null>(null);
  const worker = useRef<Worker | null>(null);
  const deadlines = useRef<EpubDeadlines | null>(null);
  const awaitedPage = useRef<number | null>(null);
  const onEvent = useRef(props.onEvent);
  onEvent.current = props.onEvent;

  useImperativeHandle(
    props.ref,
    () => ({
      unlock(password) {
        deadlines.current?.arm("unlock");
        worker.current?.postMessage({ type: "unlock", password } satisfies EpubRequest, []);
      },
    }),
    [],
  );

  // Owns the worker and the deadlines for these bytes and releases both on cleanup, so a late
  // reply, a worker that would start after the engines load and a pending deadline are dropped.
  useEffect(() => {
    const controller = new AbortController();
    const timers = createEpubDeadlines({
      onTimeout: () => fail(new PreviewError("timeout")),
    });
    deadlines.current = timers;
    const stop = () => {
      controller.abort();
      timers.dispose();
      worker.current?.terminate();
      worker.current = null;
    };
    function fail(cause: unknown) {
      if (!controller.signal.aborted) {
        onEvent.current({ type: "failure", failure: engineFailure(cause) });
      }
      stop();
    }
    const start = async () => {
      timers.arm("startup");
      const engines = await ensurePreviewEngines();
      if (controller.signal.aborted) return;
      const created = startWorker(previewEngineUrl(engines.urls.epubWorker, attempt));
      worker.current = created;
      created.addEventListener("error", () => fail(new PreviewError("engineStopped")));
      created.addEventListener("messageerror", () => fail(new PreviewError("engineUnreadable")));
      created.addEventListener("message", (event: MessageEvent<EpubResult>) => {
        if (controller.signal.aborted) return;
        const result = event.data;
        if (result.type === "password") {
          timers.clear();
          onEvent.current({ type: "password", incorrect: result.incorrect });
        } else if (result.type === "error") {
          const { type: _type, ...failure } = result;
          onEvent.current({ type: "failure", failure });
          stop();
        } else if (result.type === "epub") {
          timers.clear();
          const { type: _type, ...openedBook } = result;
          setBook(openedBook);
          onEvent.current({ type: "book", book: openedBook });
        } else if (result.type === "epub-page") {
          if (result.index === awaitedPage.current) timers.clear();
          if ("html" in result.result) {
            setPage({ index: result.index, page: result.result });
            onEvent.current({
              type: "page",
              index: result.index,
              title: result.result.title,
              failure: undefined,
            });
          } else {
            setPage(null);
            onEvent.current({
              type: "page",
              index: result.index,
              title: undefined,
              failure: result.result,
            });
          }
        }
      });
      // The bounded read keeps its own buffer; the worker takes a copy.
      const copy = bytes.slice();
      timers.arm("open");
      created.postMessage({ type: "open", bytes: copy.buffer } satisfies EpubRequest, [
        copy.buffer,
      ]);
    };
    start().catch((cause: unknown) => fail(cause));
    return stop;
  }, [bytes, attempt]);

  // Ask for a chapter only when the reader moves to another one: a zoom or an anchor change is not
  // a page request and must not start a deadline.
  const index = location.index;
  useEffect(() => {
    if (!book || !worker.current) return;
    awaitedPage.current = index;
    deadlines.current?.arm("page");
    worker.current.postMessage({ type: "epub-page", index } satisfies EpubRequest, []);
  }, [book, index]);

  const current = page !== null && page.index === index ? page : null;
  return (
    <View style={styles.root}>
      <EpubPaletteSource onPalette={setPalette} />
      {current && palette ? (
        <ReadingFrame
          key={current.index}
          page={current.page}
          name={frameTitle}
          location={location}
          zoom={zoom}
          navigate={(next) => onEvent.current({ type: "navigate", location: next })}
          openExternal={(url) => void openExternalUrl(url)}
          labels={labels}
          palette={palette}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({ root: { flex: 1, minHeight: 0 } });
