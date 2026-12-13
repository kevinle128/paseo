// Ported from t3code (MIT), apps/web/src/components/files/PdfViewer.tsx @ 5769aab5. See ../LICENSE.t3code
/* oxlint-disable complexity, max-nested-callbacks, promise/always-return, react-perf/jsx-no-new-function-as-prop, react-perf/jsx-no-new-object-as-prop -- the viewer keeps the shape of its source: page boxes are positioned from the measured layout, page painting chains pdf.js promises, and links, zoom and find close over the open document */
import ChevronDown from "lucide-react-native/icons/chevron-down";
import ChevronUp from "lucide-react-native/icons/chevron-up";
import Minus from "lucide-react-native/icons/minus";
import Plus from "lucide-react-native/icons/plus";
import type { PDFDocumentProxy } from "pdfjs-dist";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { mutedIconColorMapping } from "@/components/ui/icon-button-chrome";
import { paneContentToolbarIconSize, ToolbarButton } from "@/components/ui/pane-content-toolbar";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { useIsCompactFormFactor } from "@/constants/layout";
import { previewEngineUrl } from "@/file-preview/engines/engine-url";
import { useStableEvent } from "@/hooks/use-stable-event";
import { hasActiveOverlay } from "@/keyboard";
import { PaneFind, findShortcutPlatform, isFindShortcut, type PaneFindHandle } from "@/pane-find";
import { usePaneFocus } from "@/panels/pane-context";
import { isImeComposingKeyboardEvent } from "@/utils/keyboard-ime";
import { openExternalUrl } from "@/utils/open-external-url";
import { FilePanelLoading } from "../../loading";
import { engineFailure } from "../engine-failure";
import { PreviewFailureView, PreviewPasswordPrompt } from "../preview-chrome";
import { createPositionMemory } from "../large-text/position-memory";
import { PreviewError, type PreviewFailure } from "../preview-failure";
import { selectRenderedContentOnSelectAll } from "../select-all.web";
import { startWorker } from "../start-worker.web";
import { WorkerClosedError } from "../worker-rpc";
import { loadPdfEngine, openPdf, portWorker, type PdfJs } from "./pdf-document.web";
import {
  currentPdfPage,
  pdfFindIncludes,
  pdfFindMatchRuns,
  pdfPageOffsets,
  pdfPageScrollTop,
  pdfPageText,
  pdfPageWidth,
  pdfResizedScrollTop,
  pdfRestoredScrollTop,
  PDF_MAX_ZOOM,
  PDF_MIN_ZOOM,
  PDF_PAGE_GAP,
  stepPdfZoom,
  visiblePdfPages,
} from "./pdf-layout";
import "./pdf-text-layer.css";

const MAX_PAGES = 2000;
const MAX_FIND_TEXT = 4 * 1024 * 1024;
/** How long opening a document may take, and again after each password, in milliseconds. */
const OPEN_TIMEOUT_MS = 30_000;

const MAX_POSITIONS = 50;
type PdfPosition = PdfViewState & { width: number; ratios: readonly number[] };
// A closed tab unmounts the viewer; retain only the most recent documents.
const positions = createPositionMemory<PdfPosition>(MAX_POSITIONS);

type PdfLink = { box: readonly [number, number, number, number] } & (
  | { url: string }
  | { page: number }
);

const ChevronUpIcon = withUnistyles(ChevronUp, mutedIconColorMapping);
const ChevronDownIcon = withUnistyles(ChevronDown, mutedIconColorMapping);
const MinusIcon = withUnistyles(Minus, mutedIconColorMapping);
const PlusIcon = withUnistyles(Plus, mutedIconColorMapping);

// Resolves a link annotation's destination, named or explicit, to a page index.
async function pdfLinkPage(pdf: PDFDocumentProxy, dest: unknown): Promise<number | null> {
  const explicit: unknown = typeof dest === "string" ? await pdf.getDestination(dest) : dest;
  if (!Array.isArray(explicit)) return null;
  const [ref] = explicit as unknown[];
  if (Number.isInteger(ref)) return ref as number;
  if (typeof ref !== "object" || ref === null) return null;
  return pdf.getPageIndex(ref as Parameters<PDFDocumentProxy["getPageIndex"]>[0]);
}

interface PdfViewState {
  page: number;
  offset: number;
  zoom: number | null;
  left: number;
}

// The pdf.js nodes are DOM, painted over a canvas, so their styles are static and carry no theme.
const scrollStyle: CSSProperties = {
  position: "relative",
  flex: 1,
  minHeight: 0,
  minWidth: 0,
  width: "100%",
  overflow: "auto",
  scrollbarGutter: "stable",
};
const scrollMessageStyle: CSSProperties = {
  ...scrollStyle,
  display: "flex",
  flexDirection: "column",
};
const canvasStyle: CSSProperties = { display: "block", width: "100%", height: "100%" };
const linkLayerStyle: CSSProperties = {
  position: "absolute",
  inset: 0,
  pointerEvents: "none",
};
const linkStyle: CSSProperties = { position: "absolute", pointerEvents: "auto" };
const pageBoxStyle: CSSProperties = {
  position: "absolute",
  background: "white",
  boxShadow: "0 1px 2px rgb(0 0 0 / 0.2)",
};

function PdfPage(props: {
  pdfjs: PdfJs;
  document: PDFDocumentProxy;
  index: number;
  width: number;
  query: string;
  onSize: (index: number, ratio: number) => void;
  onError: () => void;
  onPageLink: (index: number) => void;
}) {
  const { t } = useTranslation();
  const [links, setLinks] = useState<readonly PdfLink[]>([]);
  const canvas = useRef<HTMLCanvasElement>(null);
  const text = useRef<HTMLDivElement>(null);
  const painted = useRef<PDFDocumentProxy>(null);
  const { pdfjs, document: pdf, index, width, onSize, onError } = props;
  // Render the PDF page canvas and text layer, cancelling tasks and releasing pdf.js page resources on cleanup.
  useEffect(() => {
    let cancelled = false;
    let paint: ReturnType<Awaited<ReturnType<PDFDocumentProxy["getPage"]>>["render"]> | undefined;
    let layer: InstanceType<PdfJs["TextLayer"]> | undefined;
    let loadedPage: Awaited<ReturnType<PDFDocumentProxy["getPage"]>> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void (async () => {
      // A drag changes the width every frame. CSS scales the painted page until the width settles.
      if (painted.current === pdf)
        await new Promise((resolve) => (timer = setTimeout(resolve, 150)));
      const page = await pdf.getPage(index + 1);
      loadedPage = page;
      if (cancelled || !canvas.current || !text.current) {
        page.cleanup();
        return;
      }
      const natural = page.getViewport({ scale: 1 });
      onSize(index, natural.height / natural.width);
      const viewport = page.getViewport({ scale: width / natural.width });
      const ratio = Math.min(
        2,
        window.devicePixelRatio || 1,
        Math.sqrt((8 * 1024 * 1024) / (viewport.width * viewport.height)),
      );
      // Resizing a canvas blanks it, so the page paints off screen and replaces the old one whole.
      const buffer = document.createElement("canvas");
      buffer.width = Math.ceil(viewport.width * ratio);
      buffer.height = Math.ceil(viewport.height * ratio);
      paint = page.render({
        canvas: buffer,
        viewport,
        transform: [ratio, 0, 0, ratio, 0, 0],
        background: "white",
      });
      text.current.replaceChildren();
      text.current.style.setProperty("--total-scale-factor", String(viewport.scale));
      layer = new pdfjs.TextLayer({
        container: text.current,
        viewport,
        textContentSource: page.streamTextContent(),
      });
      const shown = paint.promise.then(() => {
        if (cancelled || !canvas.current) return;
        canvas.current.width = buffer.width;
        canvas.current.height = buffer.height;
        canvas.current.getContext("2d", { alpha: false })?.drawImage(buffer, 0, 0);
        buffer.width = 0;
        painted.current = pdf;
      });
      const linked = page.getAnnotations({ intent: "display" }).then(async (annotations) => {
        const found: PdfLink[] = [];
        for (const annotation of annotations) {
          if (annotation.subtype !== "Link") continue;
          const [x1, y1] = viewport.convertToViewportPoint(annotation.rect[0], annotation.rect[1]);
          const [x2, y2] = viewport.convertToViewportPoint(annotation.rect[2], annotation.rect[3]);
          const box = [
            Math.min(x1, x2) / viewport.width,
            Math.min(y1, y2) / viewport.height,
            Math.abs(x2 - x1) / viewport.width,
            Math.abs(y2 - y1) / viewport.height,
          ] as const;
          if (typeof annotation.url === "string" && /^https?:\/\//i.test(annotation.url)) {
            found.push({ box, url: annotation.url });
            continue;
          }
          const target = await pdfLinkPage(pdf, annotation.dest).catch(() => null);
          if (target !== null && target >= 0 && target < pdf.numPages)
            found.push({ box, page: target });
        }
        if (!cancelled) setLinks(found);
      });
      // A page whose annotations cannot be read still renders, without links.
      const linkedOrNone = linked.catch(() => undefined);
      await Promise.all([shown, layer.render(), linkedOrNone]);
    })().catch(() => {
      if (!cancelled) onError();
    });
    return () => {
      cancelled = true;
      clearTimeout(timer);
      paint?.cancel();
      layer?.cancel();
      // Release operator lists when virtual pages leave the viewport.
      void Promise.allSettled([paint?.promise]).then(() => loadedPage?.cleanup());
    };
  }, [pdfjs, pdf, index, width, onSize, onError]);
  // Highlight pdf.js-owned text nodes and observe asynchronous text layer mutations for the current search query.
  useEffect(() => {
    const node = text.current;
    if (!node) return;
    // An idle Find clears the marks once and leaves the text layer unobserved.
    if (!props.query.trim()) {
      for (const element of node.querySelectorAll(".pdf-find-match"))
        element.classList.remove("pdf-find-match");
      return;
    }
    const mark = () => {
      const elements = Array.from(node.querySelectorAll('span[role="presentation"], br'));
      const hits = pdfFindMatchRuns(
        elements.map((element) => (element.tagName === "BR" ? "\n" : (element.textContent ?? ""))),
        props.query,
      );
      elements.forEach((element, position) =>
        element.classList.toggle("pdf-find-match", hits[position]),
      );
    };
    mark();
    const observer = new MutationObserver(mark);
    observer.observe(node, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [props.query]);
  return (
    <>
      <canvas
        ref={canvas}
        aria-label={t("panels.file.pdf.page", { number: index + 1 })}
        style={canvasStyle}
      />
      <div ref={text} data-pdf-text-layer />
      {links.length ? (
        <div style={linkLayerStyle}>
          {links.map((link) => {
            const [left, top, linkWidth, linkHeight] = link.box;
            const key = `${link.box.join()}:${"url" in link ? link.url : link.page}`;
            const style: CSSProperties = {
              ...linkStyle,
              left: `${left * 100}%`,
              top: `${top * 100}%`,
              width: `${linkWidth * 100}%`,
              height: `${linkHeight * 100}%`,
            };
            return "url" in link ? (
              <a
                key={key}
                href={link.url}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={link.url}
                style={style}
                onClick={(event) => {
                  event.preventDefault();
                  void openExternalUrl(link.url);
                }}
              />
            ) : (
              <a
                key={key}
                href={`#page=${link.page + 1}`}
                aria-label={t("panels.file.pdf.page", { number: link.page + 1 })}
                style={style}
                onClick={(event) => {
                  event.preventDefault();
                  props.onPageLink(link.page);
                }}
                onAuxClick={(event) => {
                  // Middle-clicking an <a> skips onClick and would open #page=N in a new app tab.
                  if (event.button === 1) event.preventDefault();
                }}
              />
            );
          })}
        </div>
      ) : null}
    </>
  );
}

export interface PdfViewerProps {
  /** One file version. A new version is a new array, so the parent remounts the viewer. */
  readonly bytes: Uint8Array;
  /** The scroll region's accessible name. */
  readonly title: string;
  /** Restores the scroll place when the viewer mounts again. */
  readonly positionKey: string;
  /** Try again count of the parent; names the worker URL, so a retry never reuses a failed one. */
  readonly attempt: number;
  readonly onRetry: () => void;
  /** Shown on every failure view, beside Try again (Download). */
  readonly failureActions: ReactNode;
}

/**
 * Shows one PDF with pdf.js on its own worker. It holds one document for its life: the caller
 * mounts a new viewer, keyed by the bytes, for each new byte array.
 */
export function PdfViewer(props: PdfViewerProps) {
  const { bytes, positionKey, attempt } = props;
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  const glyphSize = paneContentToolbarIconSize(isCompact);
  const { isInteractive } = usePaneFocus();
  const panelActive = useRetainedPanelActive();
  const [savedPosition] = useState(() => positions.get(positionKey));
  const [initialView] = useState<PdfViewState>(
    () => savedPosition ?? { page: 0, offset: 0, zoom: null, left: 0 },
  );
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [pdfjs, setPdfjs] = useState<PdfJs | null>(null);
  const [error, setError] = useState<PreviewFailure | null>(null);
  const [incorrectPassword, setIncorrectPassword] = useState<boolean | null>(null);
  const submitPassword = useRef<((password: string) => void) | null>(null);
  const [ratios, setRatios] = useState<readonly number[]>([]);
  const [zoom, setZoom] = useState(initialView.zoom);
  const [pageWidth, setPageWidth] = useState(612);
  const [viewport, setViewport] = useState({ width: 600, height: 800 });
  const [scrolled, setScrolled] = useState({ top: 0, width: 0, pdf });
  const [findOpen, setFindOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<number[]>([]);
  const [finding, setFinding] = useState(false);
  const [findError, setFindError] = useState<string | null>(null);
  const [match, setMatch] = useState(0);
  const scroll = useRef<HTMLDivElement>(null);
  const findWidget = useRef<PaneFindHandle>(null);
  const zoomAnchor = useRef<{ page: number; offset: number; width: number } | null>(null);
  const initialPage = initialView.page;
  const ready = pdf !== null && pdfjs !== null && error === null;
  const closeFind = useCallback(() => {
    scroll.current?.focus({ preventScroll: true });
    setFindOpen(false);
    setQuery("");
    setMatches([]);
    setFindError(null);
    setFinding(false);
  }, []);

  // One identity for the life of the mount: the open effect lists these, so a new one on each
  // render would restart its worker.
  const fail = useStableEvent((cause: unknown) => setError(engineFailure(cause)));
  const failOpen = useStableEvent((cause: unknown) => {
    const mapped = engineFailure(cause);
    setError(
      mapped.code === "engineUnreadable" ? mapped : { message: t("panels.file.pdf.openFailed") },
    );
  });
  const failTooManyPages = useStableEvent(() =>
    setError({ message: t("panels.file.pdf.tooManyPages") }),
  );
  const failPage = useStableEvent(() => setError({ message: t("panels.file.pdf.pageFailed") }));

  // Own the worker, its pdf.js port, the open timeout and the document task of these bytes. One
  // mount is one attempt: a retry or a new file version mounts a new viewer, so a worker is never
  // asked to open twice and a PDFWorker is never made twice on one port.
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let worker: Worker | undefined;
    let pdfWorker: ReturnType<typeof portWorker> | undefined;
    let task: ReturnType<typeof openPdf> | undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let opened = false;
    let rejectWorker: (reason: unknown) => void = () => {};
    const workerFailed = new Promise<never>((_resolve, reject) => {
      rejectWorker = reject;
    });
    workerFailed.catch(() => undefined);
    // Releases pdf.js in this order. Destroying the task waits for a request that a dead worker
    // never answers, so it is never awaited.
    const teardown = () => {
      clearTimeout(timeout);
      void task?.destroy();
      pdfWorker?.destroy();
      worker?.terminate();
      task = undefined;
      pdfWorker = undefined;
      worker = undefined;
    };
    const startTimeout = () =>
      setTimeout(() => {
        if (signal.aborted) return;
        setError({ code: "timeout", message: "timeout" });
        controller.abort();
        teardown();
      }, OPEN_TIMEOUT_MS);
    const onWorkerError = (event: Event) => {
      // The failure is shown in the viewer; it must not also surface as an uncaught window error.
      event.preventDefault();
      if (signal.aborted) return;
      if (opened) fail(new WorkerClosedError("The PDF worker stopped"));
      else rejectWorker(new PreviewError("engineStopped"));
    };
    const open = async () => {
      const engine = await loadPdfEngine();
      // A cleanup that runs while the engine loads stops a worker that would start late.
      if (signal.aborted) return;
      worker = startWorker(previewEngineUrl(engine.urls.pdfjsWorker, attempt));
      worker.addEventListener("error", onWorkerError);
      pdfWorker = portWorker(engine.pdfjs, worker);
      task = openPdf(engine, pdfWorker, bytes);
      timeout = startTimeout();
      task.onPassword = (updatePassword: (password: string) => void, reason: number) => {
        if (signal.aborted) return;
        clearTimeout(timeout);
        submitPassword.current = (password) => {
          submitPassword.current = null;
          timeout = startTimeout();
          updatePassword(password);
        };
        setIncorrectPassword(reason === engine.pdfjs.PasswordResponses.INCORRECT_PASSWORD);
      };
      const document = await Promise.race([task.promise, workerFailed]);
      if (signal.aborted) return;
      opened = true;
      clearTimeout(timeout);
      if (document.numPages > MAX_PAGES) {
        failTooManyPages();
        teardown();
        return;
      }
      const first = (await document.getPage(1)).getViewport({ scale: 1 });
      const sizes = await Promise.all(
        Array.from({ length: Math.min(initialPage + 1, document.numPages) }, async (_, index) => {
          const size = (await document.getPage(index + 1)).getViewport({ scale: 1 });
          return size.height / size.width;
        }),
      );
      if (signal.aborted) return;
      setPageWidth(first.width);
      // Pages up to the saved one are measured in this version, so its start is exact even when an
      // earlier page changed height. The pages after it keep the sizes the last mount saw.
      const saved = savedPosition?.ratios.length === document.numPages ? savedPosition.ratios : [];
      setRatios(
        Array.from(
          { length: document.numPages },
          (_, index) => sizes[index] ?? saved[index] ?? first.height / first.width,
        ),
      );
      setPdfjs(engine.pdfjs);
      setPdf(document);
    };
    open().catch((cause: unknown) => {
      // A timeout or a cleanup aborts first and destroys the task, which rejects its promise.
      if (signal.aborted) return;
      teardown();
      failOpen(cause);
    });
    return () => {
      submitPassword.current = null;
      controller.abort();
      worker?.removeEventListener("error", onWorkerError);
      teardown();
    };
  }, [bytes, attempt, initialPage, savedPosition, fail, failOpen, failTooManyPages]);

  // Measure the PDF viewport before paint and observe resizes for fit-width sizing and visible-page selection.
  useLayoutEffect(() => {
    const node = scroll.current;
    if (!node) return;
    // A retained pane hidden with display:none measures 0; keep the last real size.
    const update = () => {
      if (node.clientWidth > 0 && node.clientHeight > 0)
        setViewport({ width: node.clientWidth, height: node.clientHeight });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const { scale, width } = pdfPageWidth(viewport.width, pageWidth, zoom);
  const offsets = pdfPageOffsets(ratios, width);
  // A new page width moves every page, so the place in view has a new offset before the DOM scrolls.
  const resized = pdf !== null && scrolled.pdf === pdf && scrolled.width !== width;
  const scrollTop = resized ? pdfResizedScrollTop(ratios, scrolled, width) : scrolled.top;
  const current = currentPdfPage(offsets, ratios.length, scrollTop);
  const visible = visiblePdfPages(ratios, offsets, scrollTop, viewport.height);
  // Stable callbacks let page canvases survive scroll and find updates.
  const [onSize] = useState(
    () => (index: number, ratio: number) =>
      setRatios((old) =>
        old[index] === ratio ? old : old.map((value, i) => (i === index ? ratio : value)),
      ),
  );
  const jumpToPage = useEffectEvent((index: number) => {
    scroll.current?.scrollTo({ top: pdfPageScrollTop(offsets, index) });
  });
  // Set once the saved place is restored into a laid-out pane; nothing is saved before that.
  const restored = useRef(false);
  const saveView = (node: HTMLDivElement) => {
    // A hidden pane reads scrollTop 0, and a failure view clamps it, so either would overwrite
    // the saved place.
    if (!ready || !restored.current || node.clientHeight <= 0) return;
    const page = currentPdfPage(offsets, ratios.length, node.scrollTop);
    const view = {
      page,
      offset: Math.max(0, node.scrollTop - (offsets[page]! - PDF_PAGE_GAP)),
      zoom,
      left: node.scrollLeft,
    };
    positions.set(positionKey, { ...view, width, ratios });
  };
  const restoreView = useEffectEvent(() => {
    const node = scroll.current;
    // A hidden pane cannot scroll; the restore waits until it has a layout.
    if (!pdf || !node || node.clientHeight <= 0) return;
    // A pane shown in this commit can lay out before ResizeObserver reports its size. Pages sized
    // for a stale width would clamp the restored offset, so restore once the new size commits.
    if (node.clientWidth !== viewport.width || node.clientHeight !== viewport.height) {
      setViewport({ width: node.clientWidth, height: node.clientHeight });
      return;
    }
    restored.current = true;
    node.scrollTo({
      top: pdfRestoredScrollTop(ratios, width, initialView, savedPosition?.width),
      left: initialView.left,
    });
    setScrolled({ top: node.scrollTop, width, pdf });
    saveView(node);
  });
  // Restore the saved PDF scroll position after the loaded document's page layout commits, or
  // once a pane that was hidden then gets a size.
  useLayoutEffect(() => {
    if (pdf && !restored.current) restoreView();
  }, [pdf, viewport]);
  const showPage = (index: number) => {
    scroll.current?.scrollTo({ top: pdfPageScrollTop(offsets, index) });
  };
  const stepPage = (delta: -1 | 1) => {
    if (!pdf) return;
    const next = current + delta;
    const atLimit = delta < 0 ? next <= 0 : next + 1 >= pdf.numPages;
    if (atLimit) scroll.current?.focus({ preventScroll: true });
    showPage(next);
  };
  const changeZoom = (value: number | null) => {
    zoomAnchor.current = {
      page: current,
      offset: (scroll.current?.scrollTop ?? 0) - (offsets[current]! - PDF_PAGE_GAP),
      width,
    };
    setZoom(value);
  };
  const stepZoom = (direction: -1 | 1) => {
    const next = stepPdfZoom(scale, direction);
    const atLimit = direction < 0 ? next <= PDF_MIN_ZOOM : next >= PDF_MAX_ZOOM;
    if (atLimit) scroll.current?.focus({ preventScroll: true });
    changeZoom(next);
  };
  // Restore the DOM scroll anchor after a zoom or resize has committed the new page width.
  useLayoutEffect(() => {
    const anchor = zoomAnchor.current;
    zoomAnchor.current = null;
    const node = scroll.current;
    if (!node || !pdf) return;
    if (anchor && anchor.width !== width) {
      node.scrollTo({
        top: offsets[anchor.page]! - PDF_PAGE_GAP + (anchor.offset * width) / anchor.width,
      });
    } else if (resized) node.scrollTo({ top: scrollTop });
    saveView(node);
  });
  const firstMatch = matches[0];
  // Scroll to the first asynchronous search result after its measured page offsets have committed.
  useLayoutEffect(() => {
    if (firstMatch !== undefined) jumpToPage(firstMatch);
  }, [firstMatch]);
  // Debounce pdf.js text extraction and cancel obsolete searches when the query or document changes.
  useEffect(() => {
    if (!pdf || !query.trim()) {
      setFinding(false);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      setFinding(true);
      setFindError(null);
      setMatches([]);
      setMatch(0);
      void (async () => {
        const found: number[] = [];
        const sizes: number[] = [];
        let size = 0;
        for (let index = 0; index < pdf.numPages; index++) {
          const page = await pdf.getPage(index + 1);
          const pageSize = page.getViewport({ scale: 1 });
          sizes.push(pageSize.height / pageSize.width);
          const content = await page.getTextContent();
          if (cancelled) return;
          const text = pdfPageText(content.items);
          size += text.length;
          if (size > MAX_FIND_TEXT) throw new FindTooLargeError();
          if (!pdfFindIncludes(text, query)) continue;
          found.push(index);
          if (found.length > 1) continue;
          // Pages up to the first hit are measured, so its jump lands before the scan finishes.
          setRatios((old) => [...sizes, ...old.slice(sizes.length)]);
          setMatches([index]);
        }
        if (cancelled) return;
        setRatios(sizes);
        setMatches(found);
      })()
        .catch((cause: unknown) => {
          if (cancelled) return;
          setFindError(
            cause instanceof FindTooLargeError
              ? t("panels.file.pdf.searchTooLarge")
              : t("panels.file.pdf.searchFailed"),
          );
        })
        .finally(() => {
          if (!cancelled) setFinding(false);
        });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [pdf, query, t]);
  const handleQueryChange = useCallback((value: string) => {
    setQuery(value);
    setMatches([]);
    setFindError(null);
  }, []);
  const nextMatch = () => {
    if (!matches.length) return;
    const next = (match + 1) % matches.length;
    setMatch(next);
    showPage(matches[next]!);
  };
  const previousMatch = () => {
    if (!matches.length) return;
    const previous = (match - 1 + matches.length) % matches.length;
    setMatch(previous);
    showPage(matches[previous]!);
  };
  // Find opens from the keyboard while this pane is the focused one and the document is shown.
  const handleFindShortcut = useStableEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || hasActiveOverlay() || isImeComposingKeyboardEvent(event)) return;
    if (!isFindShortcut(event, findShortcutPlatform())) return;
    event.preventDefault();
    if (findOpen) findWidget.current?.focus();
    else setFindOpen(true);
  });
  useEffect(() => {
    if (!isInteractive || !panelActive || !ready) return;
    document.addEventListener("keydown", handleFindShortcut);
    return () => document.removeEventListener("keydown", handleFindShortcut);
  }, [handleFindShortcut, isInteractive, panelActive, ready]);

  let findStatus = "";
  if (finding) findStatus = t("paneFind.searching");
  else if (findError) findStatus = findError;
  else if (query.trim()) {
    findStatus = matches.length
      ? t("paneFind.position", { current: match + 1, total: matches.length })
      : t("paneFind.noMatches");
  }

  let content: ReactNode;
  if (error) {
    content = (
      <PreviewFailureView failure={error} onRetry={props.onRetry}>
        {props.failureActions}
      </PreviewFailureView>
    );
  } else if (incorrectPassword !== null) {
    content = (
      <PreviewPasswordPrompt
        incorrect={incorrectPassword}
        onSubmit={(password) => {
          setIncorrectPassword(null);
          submitPassword.current?.(password);
        }}
      />
    );
  } else if (!pdf || !pdfjs) {
    content = <FilePanelLoading />;
  } else {
    content = (
      <div
        style={{
          position: "relative",
          height: `max(${offsets.at(-1) ?? 0}px, calc(100% + ${(offsets.at(-2) ?? PDF_PAGE_GAP) - PDF_PAGE_GAP}px))`,
          minWidth: width + 2 * PDF_PAGE_GAP,
        }}
      >
        {visible.map(({ index, ratio }) => (
          <div
            key={index}
            style={
              {
                ...pageBoxStyle,
                top: offsets[index],
                left: Math.max(PDF_PAGE_GAP, (viewport.width - width) / 2),
                width,
                height: width * ratio,
                "--total-scale-factor": 1,
              } as CSSProperties
            }
          >
            <PdfPage
              pdfjs={pdfjs}
              document={pdf}
              index={index}
              width={width}
              query={query}
              onSize={onSize}
              onError={failPage}
              onPageLink={showPage}
            />
          </div>
        ))}
      </div>
    );
  }

  return (
    <View style={styles.root}>
      {ready ? (
        <View style={styles.toolbar}>
          <Text style={styles.counter} accessibilityLiveRegion="polite">
            {t("panels.file.pdf.pageCount", { current: current + 1, count: pdf.numPages })}
          </Text>
          <ToolbarButton
            label={t("panels.file.pdf.previousPage")}
            compact={isCompact}
            disabled={current === 0}
            onPress={() => stepPage(-1)}
          >
            <ChevronUpIcon size={glyphSize} />
          </ToolbarButton>
          <ToolbarButton
            label={t("panels.file.pdf.nextPage")}
            compact={isCompact}
            disabled={current + 1 >= pdf.numPages}
            onPress={() => stepPage(1)}
          >
            <ChevronDownIcon size={glyphSize} />
          </ToolbarButton>
          <ToolbarButton
            label={t("panels.file.pdf.zoomOut")}
            compact={isCompact}
            disabled={scale <= PDF_MIN_ZOOM}
            onPress={() => stepZoom(-1)}
          >
            <MinusIcon size={glyphSize} />
          </ToolbarButton>
          <Button
            variant="ghost"
            size="sm"
            accessibilityLabel={t("panels.file.pdf.fitWidth")}
            onPress={() => {
              changeZoom(null);
              scroll.current?.scrollTo({ left: 0 });
            }}
          >
            {zoom === null
              ? t("panels.file.pdf.fitWidth")
              : t("panels.file.pdf.zoomPercent", { percent: Math.round(scale * 100) })}
          </Button>
          <ToolbarButton
            label={t("panels.file.pdf.zoomIn")}
            compact={isCompact}
            disabled={scale >= PDF_MAX_ZOOM}
            onPress={() => stepZoom(1)}
          >
            <PlusIcon size={glyphSize} />
          </ToolbarButton>
        </View>
      ) : null}
      <View style={styles.body}>
        {ready && findOpen ? (
          <View style={styles.findOverlay} pointerEvents="box-none">
            <View style={styles.findWidget}>
              <PaneFind
                ref={findWidget}
                query={query}
                status={findStatus}
                canNavigate={matches.length > 0}
                onQueryChange={handleQueryChange}
                onNext={nextMatch}
                onPrevious={previousMatch}
                onClose={closeFind}
              />
            </View>
          </View>
        ) : null}
        <View style={styles.pages}>
          <div
            ref={scroll}
            role="region"
            aria-label={props.title}
            tabIndex={0}
            aria-keyshortcuts="Space Shift+Space"
            data-testid="pdf-file-preview"
            style={ready ? scrollStyle : scrollMessageStyle}
            onScroll={(event) => {
              setScrolled({ top: event.currentTarget.scrollTop, width, pdf });
              saveView(event.currentTarget);
            }}
            onKeyDown={ready ? selectRenderedContentOnSelectAll : undefined}
          >
            {content}
          </div>
        </View>
      </View>
    </View>
  );
}

/** The document holds more text than Find reads. */
class FindTooLargeError extends Error {}

const styles = StyleSheet.create((theme) => ({
  root: { flex: 1, minHeight: 0, minWidth: 0 },
  toolbar: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  counter: {
    marginRight: "auto",
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontVariant: ["tabular-nums"],
  },
  body: { flex: 1, minHeight: 0, minWidth: 0 },
  // The muted area behind the pages; the scroll region is transparent over it.
  pages: { flex: 1, minHeight: 0, minWidth: 0, backgroundColor: theme.colors.surface1 },
  findOverlay: {
    position: "absolute",
    top: theme.spacing[2],
    left: theme.spacing[2],
    right: theme.spacing[2],
    alignItems: "flex-end",
    zIndex: 1,
  },
  // Bounds the widget to the pane; PaneFind's own maxWidth resolves against this.
  findWidget: { maxWidth: "100%" },
}));
