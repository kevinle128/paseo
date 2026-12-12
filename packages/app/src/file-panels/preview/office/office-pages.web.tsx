// Ported from t3code (MIT), apps/web/src/components/files/office/OfficePages.tsx @ 5769aab5. See ../LICENSE.t3code
/* oxlint-disable react-perf/jsx-no-new-function-as-prop, react-perf/jsx-no-new-object-as-prop -- page rows are keyed by ordinal and re-render with the page list, so their handlers and sizes are rebuilt with it */
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

export interface PageSize {
  readonly width: number;
  readonly height: number;
  readonly background?: string | undefined;
}
export type PaintPage = (
  index: number,
  canvas: HTMLCanvasElement,
  scale: number,
  signal: AbortSignal,
) => Promise<void>;

/** The room around a page: the column's horizontal padding on both sides. */
const COLUMN_PADDING = 48;

const scrollerStyle: CSSProperties = {
  position: "relative",
  minHeight: 0,
  flex: 1,
  overflow: "auto",
};
const columnStyle: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  gap: 16,
  padding: "24px 0",
};
const canvasStyle: CSSProperties = {
  position: "absolute",
  inset: 0,
  display: "block",
  width: "100%",
  height: "100%",
};

export function OfficePages(props: {
  pages: readonly PageSize[];
  paint: PaintPage;
  kind: "slide" | "page";
  overlay?: (index: number) => ReactNode;
  footer?: (index: number) => ReactNode;
  scrollRef?: RefObject<((index: number, y?: number) => void) | null>;
  onPageChange?: (index: number) => void;
  onError: (error: unknown) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const rows = useRef(new Map<number, HTMLDivElement>());
  const [width, setWidth] = useState(0);
  const [settledWidth, setSettledWidth] = useState(0);
  const [mounted, setMounted] = useState(6);
  // Measure the scroll container before paint and observe its width, debouncing raster resizing and
  // releasing the observer and timer on unmount.
  useLayoutEffect(() => {
    const root = scroller.current;
    if (!root) return;
    // Pages mount in timer batches that can run before the first resize callback; at width 0 every
    // page has zero height and early page jumps land short.
    setWidth(root.clientWidth);
    let timer: ReturnType<typeof setTimeout>;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const next = entry.contentRect.width;
      setWidth(next);
      clearTimeout(timer);
      timer = setTimeout(() => setSettledWidth(next), 150);
    });
    observer.observe(root);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  }, []);
  // Yield between page mounting batches with a timer so large documents do not block the browser.
  useEffect(() => {
    if (mounted >= props.pages.length) return;
    const timer = setTimeout(() => setMounted((n) => Math.min(props.pages.length, n + 50)), 0);
    return () => clearTimeout(timer);
  }, [mounted, props.pages.length]);
  // A page laid out or mounted after the request takes the scroll when its row mounts, unless the
  // reader moves first.
  const pendingScroll = useRef<{ index: number; y: number; top: number }>(undefined);
  // The caller already chose the page for a jump; its scroll event must not re-derive one, since a
  // jump clamped at the bottom would read as the last page.
  const programmaticScrollTop = useRef<number>(undefined);
  // Drop a scroll request for a page the new page list does not have, so a later document never
  // takes it.
  useEffect(() => {
    if ((pendingScroll.current?.index ?? 0) >= props.pages.length)
      pendingScroll.current = undefined;
  }, [props.pages]);
  const cancelPendingScroll = () => {
    pendingScroll.current = undefined;
  };
  const scrollToRow = useCallback(
    (row: HTMLDivElement, page: PageSize, y: number) => {
      const root = scroller.current;
      if (!root) return;
      const before = root.scrollTop;
      root.scrollTo({
        top: row.offsetTop + y * Math.min(1, Math.max(0, width - COLUMN_PADDING) / page.width) - 24,
      });
      if (root.scrollTop !== before) programmaticScrollTop.current = root.scrollTop;
    },
    [width],
  );
  useImperativeHandle(
    props.scrollRef,
    () =>
      (index: number, y = 0) => {
        const row = rows.current.get(index);
        const page = props.pages[index];
        pendingScroll.current =
          row && page ? undefined : { index, y, top: scroller.current?.scrollTop ?? 0 };
        if (row && page) scrollToRow(row, page, y);
      },
    [props.pages, scrollToRow],
  );
  return (
    <View style={styles.backdrop}>
      <div
        ref={scroller}
        tabIndex={0}
        aria-keyshortcuts="Space Shift+Space"
        style={scrollerStyle}
        data-office-pages
        onWheel={cancelPendingScroll}
        onPointerDown={cancelPendingScroll}
        onKeyDown={cancelPendingScroll}
        onScroll={() => {
          const root = scroller.current;
          if (!root) return;
          const programmaticTop = programmaticScrollTop.current;
          if (programmaticTop !== undefined) {
            programmaticScrollTop.current = undefined;
            if (Math.abs(root.scrollTop - programmaticTop) <= 1) return;
          }
          if (!props.onPageChange) return;
          if (
            root.scrollHeight > root.clientHeight &&
            root.scrollTop + root.clientHeight >= root.scrollHeight - 1
          ) {
            props.onPageChange(Math.min(mounted, props.pages.length) - 1);
            return;
          }
          for (const [index, row] of [...rows.current].sort(([a], [b]) => a - b)) {
            if (row.offsetTop + row.offsetHeight > root.scrollTop + 24) {
              props.onPageChange(index);
              break;
            }
          }
        }}
      >
        <div style={columnStyle}>
          {props.pages.slice(0, mounted).map((page, index) => (
            <OfficePage
              // A page keeps its ordinal throughout incremental layout.
              // oxlint-disable-next-line react/no-array-index-key
              key={index}
              page={page}
              index={index}
              root={scroller}
              register={(el) => {
                if (!el) {
                  rows.current.delete(index);
                  return;
                }
                rows.current.set(index, el);
                const pending = pendingScroll.current;
                if (pending?.index !== index) return;
                pendingScroll.current = undefined;
                if (scroller.current?.scrollTop === pending.top) scrollToRow(el, page, pending.y);
              }}
              scale={Math.min(1, Math.max(0, width - COLUMN_PADDING) / page.width)}
              rasterScale={Math.min(
                1,
                Math.max(0, (settledWidth || width) - COLUMN_PADDING) / page.width,
              )}
              paint={props.paint}
              kind={props.kind}
              overlay={props.overlay}
              footer={props.footer}
              onError={props.onError}
            />
          ))}
        </div>
      </div>
    </View>
  );
}

function OfficePage(props: {
  page: PageSize;
  index: number;
  root: RefObject<HTMLDivElement | null>;
  register: (element: HTMLDivElement | null) => void;
  scale: number;
  rasterScale: number;
  paint: PaintPage;
  kind: "slide" | "page";
  overlay?: ((index: number) => ReactNode) | undefined;
  footer?: ((index: number) => ReactNode) | undefined;
  onError: (error: unknown) => void;
}) {
  const { root, rasterScale, index, onError, page, paint, scale, register, kind, overlay, footer } =
    props;
  const { t } = useTranslation();
  const row = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [near, setNear] = useState(false);
  const [ratio, setRatio] = useState(window.devicePixelRatio || 1);
  // Observe the page's viewport proximity to limit painting and text layers to nearby pages.
  useEffect(() => {
    if (!row.current) return;
    const observer = new IntersectionObserver(
      ([entry]) => setNear(entry?.isIntersecting ?? false),
      { root: root.current, rootMargin: "100% 0px" },
    );
    observer.observe(row.current);
    return () => observer.disconnect();
  }, [root]);
  // Subscribe to display density changes so canvas rasters match the current screen.
  useEffect(() => {
    const query = matchMedia(`(resolution: ${ratio}dppx)`);
    const change = () => setRatio(window.devicePixelRatio || 1);
    query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  }, [ratio]);
  // Paint the visible page canvas at the current raster scale and cancel obsolete paint requests.
  useEffect(() => {
    const target = canvas.current;
    if (!target || !page || !near || ratio <= 0 || rasterScale <= 0) return;
    const controller = new AbortController();
    void paint(index, target, rasterScale, controller.signal).catch((cause: unknown) => {
      if (!controller.signal.aborted) onError(cause);
    });
    return () => controller.abort();
  }, [near, index, page, paint, rasterScale, onError, ratio]);
  // Release the canvas backing store when its page moves away from the viewport.
  useEffect(() => {
    const target = canvas.current;
    if (!near && target) {
      target.width = 0;
      target.height = 0;
    }
  }, [near]);
  const number = String(index + 1);
  return (
    <div
      style={{
        display: "flex",
        flexShrink: 0,
        flexDirection: "column",
        gap: 12,
        width: page.width * scale,
      }}
    >
      <div
        ref={(el) => {
          row.current = el;
          register(el);
        }}
        role="group"
        aria-label={
          kind === "slide"
            ? t("panels.file.office.slide", { number })
            : t("panels.file.office.page", { number })
        }
        style={{
          position: "relative",
          flexShrink: 0,
          boxShadow: "0 2px 8px rgba(0, 0, 0, 0.25)",
          width: page.width * scale,
          height: page.height * scale,
          background: page.background ?? "#fff",
        }}
      >
        <canvas ref={canvas} aria-hidden="true" style={canvasStyle} />
        {near ? overlay?.(index) : null}
      </div>
      {footer?.(index)}
    </div>
  );
}

const styles = StyleSheet.create((theme) => ({
  backdrop: { flex: 1, minHeight: 0, backgroundColor: theme.colors.surface1 },
}));
