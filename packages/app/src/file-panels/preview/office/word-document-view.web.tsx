// Ported from t3code (MIT), apps/web/src/components/files/office/WordDocument.tsx @ 5769aab5. See ../LICENSE.t3code
/* oxlint-disable react-perf/jsx-no-new-function-as-prop, react-perf/jsx-no-new-object-as-prop -- the viewer keeps the shape of its source: page and span handlers close over the open document, and a link lookup ends in a scroll */
import { Fragment, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useStableEvent } from "@/hooks/use-stable-event";
import { ensurePreviewEngines } from "@/file-preview/engines/preview-engines";
import { previewEngineUrl } from "@/file-preview/engines/engine-url";
import { openExternalUrl } from "@/utils/open-external-url";
import { FilePanelLoading } from "../../loading";
import { PreviewError } from "../preview-failure";
import { selectRenderedContentOnSelectAll } from "../select-all.web";
import { startWorker } from "../start-worker.web";
import { createWorkerClient } from "../worker-rpc";
import type { OfficeDocumentViewerProps } from "./open-xml-viewer.web";
import { OfficePages, type PaintPage } from "./office-pages.web";
import "./office-pages.css";
import { rasterize } from "./vector-pictures";
import {
  layerFont,
  lineHeight,
  type WordLink,
  type WordMethods,
  type WordPageSize,
  type WordSpan,
} from "./word-protocol";

interface Opened {
  pages: readonly WordPageSize[];
  paint: PaintPage;
  engine: ReturnType<typeof createWorkerClient<WordMethods>>;
}

/** What separates a span from the next one in copied text. */
function separator(after: WordSpan["after"]): ReactNode {
  if (after === "br") return <br />;
  if (after === "tab") return "\t";
  return null;
}

/** The most pages a preview lays out; a longer document is stopped with a message. */
const MAX_PAGES = 1000;

export function WordDocumentView(props: OfficeDocumentViewerProps) {
  const { onError, bytes, onDetails, attempt } = props;
  const { t } = useTranslation();
  // Read through stable events: a language change must not close the engine that the painted pages still use.
  const pagesLabel = useStableEvent((count: number, loading: boolean) =>
    t(loading ? "panels.file.office.pagesLoading" : "panels.file.office.pageCount", { count }),
  );
  const tooManyPages = useStableEvent(() => t("panels.file.office.tooManyPages"));
  const [opened, setOpened] = useState<Opened>();
  const scroll = useRef<((index: number, y?: number) => void) | null>(null);
  const view = useRef<HTMLDivElement>(null);
  // The latest followed bookmark; one followed before layout reaches its page is retried once layout finishes,
  // unless the reader moves from where they followed it (`top`), even if they later return there.
  const following = useRef<{
    request: number;
    laidOut: boolean;
    pending?: string | undefined;
    top?: number | undefined;
  }>({ request: 0, laidOut: false });
  // Own the document worker and cancel its layout and painting requests when the document changes or unmounts.
  useEffect(() => {
    const controller = new AbortController();
    const bookmarks = following.current;
    bookmarks.request++;
    bookmarks.laidOut = false;
    bookmarks.pending = undefined;
    let engine: Opened["engine"] | undefined;
    const fail = (error: unknown) => {
      if (!controller.signal.aborted) onError(error);
    };
    const open = async () => {
      // A cleanup that runs while the engines load stops a worker that would start late.
      const engines = await ensurePreviewEngines();
      if (controller.signal.aborted) return;
      const worker = startWorker(previewEngineUrl(engines.urls.wordDocumentWorker, attempt));
      const client = createWorkerClient<WordMethods>(worker);
      engine = client;
      worker.addEventListener("error", () => fail(new PreviewError("engineStopped")));
      worker.addEventListener("messageerror", () => fail(new PreviewError("engineUnreadable")));
      const buffer = bytes.slice(0);
      const paint = async (
        index: number,
        canvas: HTMLCanvasElement,
        scale: number,
        signal: AbortSignal,
        again = false,
      ): Promise<void> => {
        const painted = await client.call(
          "paint",
          { index, scale, ratio: window.devicePixelRatio || 1 },
          { key: `paint:${index}`, signal },
        );
        void client
          .call("build", { index: index + 1 }, { key: "build", signal })
          .catch(() => undefined);
        if (!painted) return;
        const context = canvas.getContext("bitmaprenderer");
        if (!context || signal.aborted) {
          painted.bitmap.close();
          return;
        }
        canvas.width = painted.bitmap.width;
        canvas.height = painted.bitmap.height;
        context.transferFromImageBitmap(painted.bitmap);
        if (again || !painted.vectors.length) return;
        const bitmaps = await Promise.all(painted.vectors.map(rasterize));
        if (signal.aborted) {
          bitmaps.forEach((value) => value.bitmap?.close());
          return;
        }
        await client.call("vectors", bitmaps, {
          transfer: bitmaps.flatMap((value) => (value.bitmap ? [value.bitmap] : [])),
          signal,
        });
        if (!signal.aborted) await paint(index, canvas, scale, signal, true);
      };
      const first = await client.call(
        "open",
        { bytes: buffer },
        { transfer: [buffer], signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      setOpened({ pages: first.pages, paint, engine: client });
      onDetails(pagesLabel(first.pages.length, first.loading));
      bookmarks.laidOut = !first.loading;
      if (!first.loading) return;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      while (!controller.signal.aborted) {
        const step = await client.call("layout", undefined, { signal: controller.signal });
        if (!step.done) continue;
        if (step.pages.length > MAX_PAGES) throw new Error(tooManyPages());
        setOpened({ pages: step.pages, paint, engine: client });
        onDetails(pagesLabel(step.pages.length, false));
        bookmarks.laidOut = true;
        const { pending, request } = bookmarks;
        bookmarks.pending = undefined;
        if (pending === undefined) break;
        const target = await client.call("bookmark", { name: pending });
        if (target && request === bookmarks.request && bookmarks.top === scrollTop(view.current))
          scroll.current?.(target.index, target.y);
        break;
      }
    };
    open().catch(fail);
    return () => {
      controller.abort();
      engine?.close();
    };
  }, [bytes, onDetails, onError, attempt, pagesLabel, tooManyPages]);
  if (!opened) return <FilePanelLoading />;
  const follow = (link: WordLink) => {
    if (link.kind === "external") {
      void openExternalUrl(link.url);
      return;
    }
    const bookmarks = following.current;
    const request = ++bookmarks.request;
    bookmarks.pending = undefined;
    bookmarks.top = scrollTop(view.current);
    const find = () => opened.engine.call("bookmark", { name: link.bookmark });
    const laidOut = bookmarks.laidOut;
    void find()
      // oxlint-disable-next-line promise/always-return -- a link lookup ends in a scroll
      .then(async (found) => {
        if (request !== bookmarks.request) return;
        if (!found && !bookmarks.laidOut) {
          bookmarks.pending = link.bookmark;
          return;
        }
        // Layout finished while this lookup waited, so the destination may be laid out now.
        const target = found ?? (laidOut ? undefined : await find());
        if (target && request === bookmarks.request && bookmarks.top === scrollTop(view.current))
          scroll.current?.(target.index, target.y);
      })
      .catch(onError);
  };
  // Scroll events reach this capture listener from the pages scroller, including native scrollbar drags.
  const cancelFollowingOnMove = () => {
    const bookmarks = following.current;
    if (scrollTop(view.current) === bookmarks.top) return;
    bookmarks.request++;
    bookmarks.pending = undefined;
  };
  return (
    <div
      ref={view}
      tabIndex={-1}
      style={viewStyle}
      onKeyDown={selectRenderedContentOnSelectAll}
      onScrollCapture={cancelFollowingOnMove}
    >
      <OfficePages
        pages={opened.pages}
        paint={opened.paint}
        kind="page"
        scrollRef={scroll}
        onError={onError}
        overlay={(index) => (
          <WordTextLayer
            engine={opened.engine}
            index={index}
            page={opened.pages[index]}
            follow={follow}
          />
        )}
      />
    </div>
  );
}

const viewStyle: CSSProperties = {
  display: "flex",
  flex: 1,
  minHeight: 0,
  flexDirection: "column",
  outline: "none",
};

const scrollTop = (view: HTMLElement | null) =>
  view?.querySelector("[data-office-pages]")?.scrollTop;

const textLayerStyle: CSSProperties = {
  position: "absolute",
  inset: 0,
  userSelect: "text",
  overflow: "hidden",
  whiteSpace: "pre",
  color: "transparent",
  containerType: "inline-size",
  fontFamily: layerFont,
  fontSize: 0,
  lineHeight,
};

function WordTextLayer(props: {
  engine: Opened["engine"];
  index: number;
  page: WordPageSize | undefined;
  follow: (link: WordLink) => void;
}) {
  const { engine, index, page, follow } = props;
  const [spans, setSpans] = useState<readonly WordSpan[]>([]);
  // Request selectable text from the document worker and cancel the request when its page leaves the viewport.
  useEffect(() => {
    if (!page) return;
    const controller = new AbortController();
    void engine
      .call("text", { index }, { signal: controller.signal })
      .then(setSpans)
      .catch(() => undefined);
    return () => controller.abort();
  }, [engine, index, page]);
  return (
    <div data-office-text-layer style={textLayerStyle}>
      {spans.map((span, spanIndex) => (
        // Text spans retain their order within an immutable page.
        // oxlint-disable-next-line react/no-array-index-key
        <Fragment key={spanIndex}>
          <span
            dir={span.dir}
            role={span.link ? "link" : undefined}
            tabIndex={span.link ? 0 : undefined}
            aria-label={span.title}
            title={span.title}
            style={{
              position: "absolute",
              transformOrigin: "top left",
              left: `${span.left * 100}%`,
              top: `${span.top * 100}%`,
              fontSize: `${span.size * 100}cqw`,
              transform: span.transform,
              cursor: span.link ? "pointer" : "text",
            }}
            onClick={(event) => {
              if (span.link && event.button === 0 && (getSelection()?.isCollapsed ?? true))
                follow(span.link);
            }}
            onKeyDown={(event) => {
              if (span.link && event.key === "Enter") {
                event.preventDefault();
                follow(span.link);
              }
            }}
          >
            {span.text}
          </span>
          {separator(span.after)}
        </Fragment>
      ))}
    </div>
  );
}
