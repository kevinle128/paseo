// Ported from t3code (MIT), apps/web/src/components/files/office/Spreadsheet.tsx @ 5769aab5. See ../LICENSE.t3code
/* oxlint-disable react-perf/jsx-no-new-function-as-prop, react-perf/jsx-no-new-object-as-prop, no-nested-ternary, no-shadow, max-nested-callbacks, promise/always-return -- the viewer keeps the shape of its source: sheet and tab handlers close over the open workbook, and the grid's paint, pointer and key handlers share one closure that stays line for line with it so its behavior can be compared */
import {
  cellAtPoint,
  normalizeRange,
  selectionAt,
  selectionKeyReducer,
  extendTo,
  hyperlinkAtCell,
  safeExternalHyperlink,
  parseHyperlinkLocation,
  type Selection,
  type CellAddr,
  type CellRange,
} from "@betteroffice/xlsx/headless";
import { useEffect, useId, useRef, useState, type CSSProperties, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { previewEngineUrl } from "@/file-preview/engines/engine-url";
import { ensurePreviewEngines } from "@/file-preview/engines/preview-engines";
import { useStableEvent } from "@/hooks/use-stable-event";
import { copyToClipboard } from "@/utils/copy-to-clipboard";
import { openExternalUrl } from "@/utils/open-external-url";
import { FilePanelLoading } from "../../loading";
import { PreviewNotice } from "../preview-chrome";
import { PreviewError } from "../preview-failure";
import { startWorker } from "../start-worker.web";
import { createWorkerClient, SupersededError } from "../worker-rpc";
import { externalUrl } from "./links";
import type { OfficeDocumentViewerProps } from "./open-xml-viewer.web";
import type { WorkbookView } from "./office-prepare-protocol";
import {
  coverMerges,
  contains,
  extendSelection,
  lastCell,
  selectCell,
  settleMerges,
  skipHidden,
  columnName,
} from "./sheet-cells";
import {
  paintCells,
  paintHeaders,
  paintSelection,
  shiftGrid,
  headerHeight,
  type Painted,
} from "./sheet-paint";
import type { SheetLayout, SheetMethods, SheetFrameRequest, SheetTab } from "./sheet-protocol";
import { bufferedViewport, cachedViewport, retainCachedViewport } from "./sheet-viewport";
import "./spreadsheet.css";

type Client = ReturnType<typeof createWorkerClient<SheetMethods>>;
interface Opened {
  engine: Client;
  tabs: readonly SheetTab[];
  layout: SheetLayout;
  target?: CellAddr | undefined;
  selection?: Selection | undefined;
}

/** The notices the grid shows over its cells, by the string each one reads. */
const GRID_NOTICES = {
  drawFailedScroll: "panels.file.spreadsheet.drawFailedScroll",
  drawFailed: "panels.file.spreadsheet.drawFailed",
  resizing: "panels.file.spreadsheet.resizing",
  resizeFailed: "panels.file.spreadsheet.resizeFailed",
  copyTooMany: "panels.file.spreadsheet.copyTooMany",
  copyFailed: "panels.file.spreadsheet.copyFailed",
} as const;
type GridNotice = keyof typeof GRID_NOTICES;

export interface SpreadsheetProps {
  readonly bytes: ArrayBuffer;
  readonly view: WorkbookView;
  /** Try again count from the panel; the worker URL carries it so a retry loads the engine again. */
  readonly attempt: number;
  readonly onDetails: (text: string) => void;
  readonly onError: (cause: unknown) => void;
  /** Opens a hyperlink; a link that cannot open leaves the grid as it was. */
  readonly openUrl?: (url: string) => void | Promise<void>;
}

export function Spreadsheet(props: SpreadsheetProps) {
  const { onError, bytes: source, onDetails, view, attempt } = props;
  const { t } = useTranslation();
  // Read through a stable event: a language change must not close the engine that the painted cells still use.
  const noVisibleSheets = useStableEvent(() => t("panels.file.spreadsheet.noVisibleSheets"));
  const [preview, setPreview] = useState<{ opened: Opened; error?: "sheetFailed" | undefined }>();
  // The count lives in state, not in the open effect, so the details row follows a language change.
  const [sheetCount, setSheetCount] = useState<number>();
  // The sheet switch waiting on the worker; it is cleared once the switch settles.
  const picking = useRef<AbortController | null>(null);
  // The worker a sheet switch already asked to replace, so a grid that sees it stop leaves recovery to the switch.
  const replacing = useRef<Client | null>(null);
  const sheetView = useRef<HTMLDivElement>(null);
  const selectedRef = useRef<{ sheet: number; selection: Selection }>(undefined);
  // A sheet switch that stopped the worker reopens the workbook in a new one, on the sheet to show.
  const [restart, setRestart] = useState<{
    source: ArrayBuffer;
    sheet: number;
    target?: CellAddr | undefined;
    error?: "sheetFailed" | undefined;
  }>();
  const resume = restart?.source === source ? restart : undefined;
  // Own the workbook worker and cancel workbook and sheet requests when the source changes or unmounts.
  useEffect(() => {
    const controller = new AbortController();
    let engine: Client | undefined;
    const fail = (cause: unknown) => {
      if (!controller.signal.aborted) onError(cause);
    };
    // A call that timed out leaves the worker running, so a stuck one is closed here: the client then
    // reports it as failed and the workbook reopens in a new worker.
    const closeIfTimedOut = (cause: unknown, client: Client) => {
      if (cause instanceof PreviewError && cause.code === "timeout") client.close();
    };
    // True while this worker opens the sheet a recovery asked for. If it stops there, the fallback to
    // the default sheet below must run, and a failure view would unmount the sheet before it does.
    let recoveringSheet = false;
    const open = async () => {
      // A cleanup that runs while the engines load stops a worker that would start late.
      const engines = await ensurePreviewEngines();
      if (controller.signal.aborted) return;
      const worker = startWorker(previewEngineUrl(engines.urls.spreadsheetWorker, attempt));
      const client = createWorkerClient<SheetMethods>(worker);
      engine = client;
      // Once the workbook is on screen, a sheet switch waiting on this worker, or the restart it asked
      // for, reopens the workbook where the reader was; the failure view would replace that.
      const stopped = (cause: PreviewError) => {
        if (recoveringSheet || picking.current || replacing.current === client) return;
        fail(cause);
      };
      worker.addEventListener("error", () => stopped(new PreviewError("engineStopped")));
      worker.addEventListener("messageerror", () => stopped(new PreviewError("engineUnreadable")));
      const bytes = source.slice(0);
      const value = await client.call(
        "open",
        { bytes, view },
        { transfer: [bytes], signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      if (!value) throw new Error(noVisibleSheets());
      let opened: Opened = { ...value, engine: client };
      let error = resume?.error;
      if (resume?.sheet === value.layout.info.activeSheet)
        opened = { ...opened, target: resume.target };
      else if (resume) {
        recoveringSheet = true;
        const layout = await client
          .call("show", { sheet: resume.sheet }, { signal: controller.signal })
          .catch((cause: unknown) => {
            closeIfTimedOut(cause, client);
            return undefined;
          })
          .finally(() => {
            recoveringSheet = false;
          });
        if (controller.signal.aborted) return;
        if (layout) opened = { ...opened, layout, target: resume.target };
        else {
          error = "sheetFailed";
          // The new worker stopped too: reopen once more on its default sheet, which needs no switch.
          if (client.failed()) {
            setRestart({ source, sheet: value.layout.info.activeSheet, error });
            return;
          }
        }
      }
      // A reopened workbook keeps the sheet still on screen where the reader has scrolled and selected it.
      const root = sheetView.current;
      const sheet = opened.layout.info.activeSheet;
      if (resume && !opened.target && root?.dataset.sheet === `${sheet}`)
        opened = {
          ...opened,
          selection:
            selectedRef.current?.sheet === sheet ? selectedRef.current.selection : undefined,
          layout: {
            ...opened.layout,
            info: {
              ...opened.layout.info,
              initialScrollX: root.scrollLeft,
              initialScrollY: root.scrollTop,
            },
          },
        };
      setPreview({ opened, error });
      setSheetCount(value.tabs.length);
    };
    open().catch(fail);
    return () => {
      controller.abort();
      picking.current?.abort();
      // The next worker's startup failures belong to the panel, not to a switch on this one.
      picking.current = null;
      engine?.close();
    };
  }, [source, view, attempt, onError, resume, noVisibleSheets]);
  // Own the details row: it is written again when the language changes.
  useEffect(() => {
    if (sheetCount !== undefined)
      onDetails(t("panels.file.spreadsheet.sheetCount", { count: sheetCount }));
  }, [sheetCount, t, onDetails]);
  const show = (sheet: number, target?: CellAddr) => {
    if (!preview) return;
    const { opened } = preview;
    const switching = picking.current;
    picking.current?.abort();
    picking.current = null;
    // The previous reply may have queued a state update that React has yet to commit.
    setPreview(preview);
    // A stopped worker is being replaced: the latest selection, the shown sheet too, is where it reopens.
    if (opened.engine.failed()) {
      replacing.current = opened.engine;
      setRestart({ source, sheet, target });
      return;
    }
    // Going back to the sheet on screen with a switch still pending cancels that switch, and a worker
    // that never acknowledges the cancel is stopped. The worker then shows the displayed sheet again,
    // so this switch keeps owning recovery until it confirms it can serve that sheet.
    const returning = sheet === opened.layout.info.activeSheet;
    if (returning && !switching) return;
    const controller = new AbortController();
    picking.current = controller;
    void opened.engine
      .call("show", { sheet }, { signal: controller.signal })
      .then((layout) => {
        if (controller.signal.aborted) return;
        picking.current = null;
        // The grid on screen already shows this sheet; a new layout would reset its scroll and selection.
        if (!returning) setPreview({ opened: { ...opened, layout, target, selection: undefined } });
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        picking.current = null;
        // A call that timed out leaves the worker running; closing it makes the restart below reopen the workbook.
        if (cause instanceof PreviewError && cause.code === "timeout") opened.engine.close();
        const error = returning ? preview.error : "sheetFailed";
        setPreview({ opened, error });
        if (opened.engine.failed()) {
          replacing.current = opened.engine;
          setRestart({ source, sheet: opened.layout.info.activeSheet, error });
        }
      });
  };
  if (!preview) return <FilePanelLoading />;
  const { opened, error } = preview;
  return (
    <div style={rootStyle}>
      {error ? <PreviewNotice>{t(`panels.file.spreadsheet.${error}`)}</PreviewNotice> : null}
      <SpreadsheetGrid
        key={opened.layout.info.activeSheet}
        scroller={sheetView}
        engine={opened.engine}
        layout={opened.layout}
        initialCell={opened.target}
        initialSelection={opened.selection}
        selectedRef={selectedRef}
        openUrl={props.openUrl ?? openExternalUrl}
        onNavigate={(name, cell) => {
          const tab = opened.tabs.find((tab) => tab.name.toLowerCase() === name.toLowerCase());
          if (tab) show(tab.index, cell);
        }}
        onEngineStopped={() => {
          // A switch still waiting on this worker, or the restart it asked for, reopens the workbook
          // where the reader was; the failure view would replace that.
          if (picking.current || replacing.current === opened.engine) return;
          onError(new PreviewError("engineStopped"));
        }}
      />
      <View style={styles.strip}>
        <div
          role="tablist"
          aria-label={t("panels.file.spreadsheet.sheets")}
          style={tabListStyle}
          onKeyDown={(event) => {
            if (
              event.altKey ||
              event.ctrlKey ||
              event.metaKey ||
              event.shiftKey ||
              event.nativeEvent.isComposing
            )
              return;
            // Focus moves before the worker confirms the selected sheet.
            const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]');
            const current = Array.from(buttons).findIndex((button) => button === event.target);
            const next =
              event.key === "ArrowRight"
                ? (current + 1) % opened.tabs.length
                : event.key === "ArrowLeft"
                  ? (current + opened.tabs.length - 1) % opened.tabs.length
                  : event.key === "Home"
                    ? 0
                    : event.key === "End"
                      ? opened.tabs.length - 1
                      : -1;
            if (next < 0) return;
            event.preventDefault();
            const tab = opened.tabs[next];
            if (tab) show(tab.index);
            buttons[next]?.focus();
          }}
        >
          {opened.tabs.map((tab) => {
            const selected = tab.index === opened.layout.info.activeSheet;
            return (
              <SheetTabButton
                key={tab.index}
                name={tab.name}
                selected={selected}
                onSelect={() => show(tab.index)}
              />
            );
          })}
        </div>
      </View>
    </div>
  );
}

/** One sheet tab. The label is the only child of the button, so no box sits inside it. */
function SheetTabButton(props: { name: string; selected: boolean; onSelect: () => void }) {
  const { name, selected, onSelect } = props;
  const [hovered, setHovered] = useState(false);
  return (
    <button
      type="button"
      role="tab"
      aria-selected={selected}
      tabIndex={selected ? 0 : -1}
      onClick={onSelect}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      style={tabButtonStyle}
    >
      <Text
        style={[styles.tab, selected ? styles.tabSelected : hovered ? styles.tabHovered : null]}
      >
        {name}
      </Text>
    </button>
  );
}

function SpreadsheetGrid(props: {
  scroller: RefObject<HTMLDivElement | null>;
  engine: Client;
  layout: SheetLayout;
  initialCell: CellAddr | undefined;
  initialSelection: Selection | undefined;
  selectedRef: RefObject<{ sheet: number; selection: Selection } | undefined>;
  openUrl: (url: string) => void | Promise<void>;
  onNavigate: (sheet: string, cell: CellAddr) => void;
  /** The worker stopped, so no frame can be drawn until the workbook opens again. */
  onEngineStopped: () => void;
}) {
  const { layout, engine, initialCell, initialSelection, selectedRef, scroller } = props;
  const { t } = useTranslation();
  const canvas = useRef<HTMLCanvasElement>(null);
  const spacer = useRef<HTMLDivElement>(null);
  const columnHeaderBand = useRef<HTMLDivElement>(null);
  const rowHeaderBand = useRef<HTMLDivElement>(null);
  const [notice, setNotice] = useState<GridNotice | "">("");
  const [reader, setReader] = useState<{ row: number; col: number; text: string }[]>([]);
  const [active, setActive] = useState({ row: 0, col: 0 });
  // The installed pointer listener calls the latest handler without restarting the canvas engine.
  const onNavigate = useStableEvent(props.onNavigate);
  const openUrl = useStableEvent(props.openUrl);
  const onEngineStopped = useStableEvent(props.onEngineStopped);
  // Two previews in a pinned grid show the same cells, so each grid scopes its cell ids.
  const cellIdPrefix = useId();
  // The active cell is named only while the reader grid holds it, so the reference never dangles.
  const activeShown = reader.some((cell) => cell.row === active.row && cell.col === active.col);
  // Own canvas painting, worker requests, resize observation, and native scroll, keyboard, and pointer listeners for this sheet.
  useEffect(() => {
    const root = scroller.current;
    const target = canvas.current;
    const space = spacer.current;
    const columns = columnHeaderBand.current;
    const rows = rowHeaderBand.current;
    if (!root || !target || !space || !columns || !rows) return;
    const context = target.getContext("2d");
    if (!context) return;
    const controller = new AbortController();
    let info = layout.info;
    let chartWidth = layout.chartWidth;
    let chartHeight = layout.chartHeight;
    const sheet = info.activeSheet;
    const frozen = { rows: info.frozenRows, cols: info.frozenCols };
    const headers = { width: 44, height: headerHeight };
    let selection: Selection = initialSelection ?? selectionAt(initialCell ?? { row: 0, col: 0 });
    let painted: Painted | undefined;
    let grid: ReturnType<typeof shiftGrid> | undefined;
    let raf = 0;
    let requested = "";
    let sent = 0;
    let received = 0;
    let drag = false;
    let resizing:
      | {
          axis: "row" | "column";
          pointerId: number;
          index: number;
          start: number;
          edge: number;
          delta: number;
        }
      | undefined;
    let resizingPending = false;
    let header: "row" | "column" | "all" | undefined;
    let pressed: { row: number; col: number } | undefined;
    let end: { x: number; y: number } | undefined;
    let left = info.initialScrollX;
    let top = info.initialScrollY;
    let drawn = { x: left, y: top };
    let reachX = 0;
    let reachY = 0;
    let readController: AbortController | undefined;
    let revealController: AbortController | undefined;
    // Covering merges can sweep every merge on the sheet, so each selection is covered once, not on
    // every repaint.
    let covered: { selection: Selection; range: CellRange; active: CellRange } | undefined;
    const cover = () => {
      if (covered?.selection !== selection) {
        const anchor = selection.anchor;
        covered = {
          selection,
          range: coverMerges(normalizeRange(selection), layout.merges),
          active: coverMerges(
            { top: anchor.row, left: anchor.col, bottom: anchor.row, right: anchor.col },
            layout.merges,
          ),
        };
      }
      return covered;
    };
    const range = () => cover().range;
    const at = (cell: { row: number; col: number }) =>
      selectCell(cell, layout.merges, layout.hidden);
    const extend = (from: Selection, cell: CellAddr) => extendSelection(from, cell, layout.merges);
    const schedule = () => {
      if (raf || controller.signal.aborted) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        paint();
      });
    };
    const resizeArea = () => {
      const width = Math.min(
        (end?.x ?? Infinity) + (painted?.frame.frozen.width ?? 0),
        Math.max(info.contentWidth, chartWidth, reachX, left + root.clientWidth) + root.clientWidth,
      );
      const height = Math.min(
        (end?.y ?? Infinity) + (painted?.frame.frozen.height ?? 0),
        Math.max(info.contentHeight, chartHeight, reachY, top + root.clientHeight) +
          root.clientHeight,
      );
      space.style.width = `${headers.width + width}px`;
      space.style.height = `${headers.height + height}px`;
    };
    const paint = () => {
      const ratio = window.devicePixelRatio || 1;
      const width = root.clientWidth;
      const height = root.clientHeight;
      const size = { width: width - headers.width, height: height - headers.height };
      if (size.width <= 0 || size.height <= 0) return;
      columns.style.width = `${size.width}px`;
      rows.style.height = `${size.height}px`;
      left = root.scrollLeft;
      top = root.scrollTop;
      resizeArea();
      const viewport = { x: left, y: top, ...size };
      drawn = painted ? cachedViewport(painted.frame.viewport, viewport) : viewport;
      const input: SheetFrameRequest = {
        sheet,
        x: left,
        y: top,
        ...size,
        ratio,
        offset: { x: 0, y: 0 },
        wider: bufferedViewport(viewport),
      };
      const key = JSON.stringify(input);
      const needsFrame =
        !painted ||
        requested === "" ||
        drawn.x !== left ||
        drawn.y !== top ||
        painted.request.width !== size.width ||
        painted.request.height !== size.height ||
        painted.request.ratio !== ratio;
      if (needsFrame && key !== requested) {
        requested = key;
        sent += 1;
        const order = sent;
        void engine
          .call("frame", input, { key: "frame", signal: controller.signal })
          .then((reply) => {
            if (order < received || controller.signal.aborted) {
              reply?.bitmap.close();
              return;
            }
            received = order;
            if (!reply) {
              if (requested === key) requested = "";
              setNotice("drawFailedScroll");
              return;
            }
            if (
              painted &&
              retainCachedViewport(painted.frame.viewport, reply.viewport, {
                x: root.scrollLeft,
                y: root.scrollTop,
                width: root.clientWidth - headers.width,
                height: root.clientHeight - headers.height,
              })
            ) {
              reply.bitmap.close();
              if (requested === key) requested = JSON.stringify(painted.request);
              return;
            }
            setNotice("");
            painted?.frame.bitmap.close();
            painted = { request: input, frame: reply };
            end = reply.end;
            schedule();
          })
          .catch((cause: unknown) => {
            if (!(cause instanceof SupersededError) && !controller.signal.aborted) {
              // A frame that timed out leaves a stalled worker running, and a worker the client stopped
              // (its cancel went unanswered) fails every later frame, so the preview ends in the
              // panel's failure view. A worker a sheet switch closed reopens through the switch instead.
              if (
                cause instanceof PreviewError &&
                (cause.code === "timeout" || cause.code === "engineStopped")
              ) {
                engine.close();
                onEngineStopped();
                return;
              }
              if (requested === key) requested = "";
              setNotice("drawFailed");
            }
          });
      }
      if (
        target.width !== Math.round(width * ratio) ||
        target.height !== Math.round(height * ratio)
      ) {
        target.width = Math.round(width * ratio);
        target.height = Math.round(height * ratio);
        target.style.width = `${width}px`;
        target.style.height = `${height}px`;
      }
      if (!painted) {
        context.fillStyle = "#fff";
        context.fillRect(0, 0, target.width, target.height);
        return;
      }
      paintCells(context, painted, { ratio, headers, ...drawn, ...size });
      grid =
        painted.frame.grid &&
        shiftGrid(painted.frame.grid, frozen, painted.frame.frozen, {
          x: painted.frame.viewport.x - drawn.x,
          y: painted.frame.viewport.y - drawn.y,
        });
      if (!grid) return;
      const { range: selected, active } = cover();
      paintSelection(context, { grid, ratio, headers, ...size, range: selected, active });
      paintHeaders(context, { grid, ratio, headers, width, height, selected });
      if (resizing) {
        const edge = resizing.edge + resizing.delta;
        context.save();
        context.setTransform(ratio, 0, 0, ratio, 0, 0);
        context.strokeStyle = "#217346";
        context.lineWidth = 1;
        context.setLineDash([4, 3]);
        context.beginPath();
        if (resizing.axis === "column") {
          context.moveTo(edge + headers.width, 0);
          context.lineTo(edge + headers.width, height);
        } else {
          context.moveTo(0, edge + headers.height);
          context.lineTo(width, edge + headers.height);
        }
        context.stroke();
        context.restore();
      }
    };
    const read = () => {
      selectedRef.current = { sheet, selection };
      const focus = selection.focus;
      setActive(focus);
      readController?.abort();
      const reading = new AbortController();
      readController = reading;
      const top = Math.max(0, focus.row - 5);
      const left = Math.max(0, focus.col - 3);
      const range = {
        top,
        left,
        bottom: Math.min(lastCell.row, top + 10),
        right: Math.min(lastCell.col, left + 6),
      };
      void engine
        .call("cells", { sheet, range }, { key: "reader", signal: reading.signal })
        .then((rows) => {
          if (!controller.signal.aborted && !reading.signal.aborted)
            setReader(
              rows.flatMap((row, r) =>
                row.map((text, c) => ({ row: top + r, col: left + c, text })),
              ),
            );
        })
        .catch(() => {
          // Cells left from an earlier read would be announced at the wrong place, and blank ones as
          // empty, so the reader grid shows nothing until a read succeeds. A read a newer selection
          // cancelled leaves the cells to that newer read.
          if (!controller.signal.aborted && !reading.signal.aborted) setReader([]);
        });
    };
    const select = (next: Selection) => {
      // A newer selection replaces any jump still waiting for its cell position.
      revealController?.abort();
      selection = next;
      read();
      schedule();
    };
    const reveal = () => {
      const cell = selection.focus;
      const revealing = new AbortController();
      revealController = revealing;
      void engine
        .call("position", { sheet, cell }, { key: "position", signal: revealing.signal })
        .then((position) => {
          if (!position || revealing.signal.aborted) return;
          const panes = painted?.frame.frozen ?? { width: 0, height: 0 };
          const place = (start: number, next: number, current: number, visible: number) =>
            start < current ? start : next > current + visible ? next - visible : current;
          const x =
            cell.col < info.frozenCols
              ? left
              : place(
                  position.start.x,
                  position.next.x,
                  left,
                  root.clientWidth - headers.width - panes.width,
                );
          const y =
            cell.row < info.frozenRows
              ? top
              : place(
                  position.start.y,
                  position.next.y,
                  top,
                  root.clientHeight - headers.height - panes.height,
                );
          reachX = Math.max(reachX, x + root.clientWidth);
          reachY = Math.max(reachY, y + root.clientHeight);
          resizeArea();
          root.scrollTo({ left: Math.max(0, x), top: Math.max(0, y) });
          schedule();
        })
        .catch(() => undefined);
    };
    const hit = (event: PointerEvent) => {
      if (!grid) return;
      const rect = target.getBoundingClientRect();
      const x = event.clientX - rect.left - headers.width;
      const y = event.clientY - rect.top - headers.height;
      const frame = painted?.frame;
      if (
        frame &&
        ((x >= frame.frozen.width && x < frame.frozen.width + frame.viewport.x - drawn.x) ||
          (y >= frame.frozen.height && y < frame.frozen.height + frame.viewport.y - drawn.y))
      )
        return;
      const cell = cellAtPoint(
        grid,
        Math.max(0, Math.min(x, root.clientWidth - headers.width - 1)),
        Math.max(0, Math.min(y, root.clientHeight - headers.height - 1)),
      );
      return cell ? { cell, x, y } : undefined;
    };
    // `hit` clamps a captured pointer to the edge cell, so a release over a scrollbar or outside the
    // grid must not count as a click on that cell.
    const insideCells = ({ x, y }: { x: number; y: number }) =>
      x >= 0 &&
      y >= 0 &&
      x < root.clientWidth - headers.width &&
      y < root.clientHeight - headers.height;
    const resizeHit = (event: PointerEvent) => {
      if (!grid || resizingPending) return;
      const rect = target.getBoundingClientRect();
      const x = event.clientX - rect.left - headers.width;
      const y = event.clientY - rect.top - headers.height;
      const axis: "row" | "column" | undefined =
        x >= 0 && y < 0 ? "column" : y >= 0 && x < 0 ? "row" : undefined;
      if (!axis) return;
      const offsets = axis === "column" ? grid.colOffsets : grid.rowOffsets;
      const indices = axis === "column" ? grid.colIndices : grid.rowIndices;
      const start = axis === "column" ? grid.startCol : grid.startRow;
      const point = axis === "column" ? x : y;
      for (let i = 1; i < offsets.length; i++) {
        const edge = offsets[i]!;
        const size = edge - offsets[i - 1]!;
        if (edge > 0 && size > 0 && Math.abs(point - edge) <= 4)
          return {
            axis,
            pointerId: event.pointerId,
            index: indices?.[i - 1] ?? start + i - 1,
            start: axis === "column" ? event.clientX : event.clientY,
            delta: 0,
            edge,
          } satisfies NonNullable<typeof resizing>;
      }
    };
    const pointerDown = (event: PointerEvent) => {
      if (event.button !== 0 || resizingPending || resizing) return;
      const rect = target.getBoundingClientRect();
      // Native scrollbars sit outside the client box; their presses belong to the browser.
      if (
        event.clientX >= rect.left + root.clientWidth ||
        event.clientY >= rect.top + root.clientHeight
      )
        return;
      const track = resizeHit(event);
      if (track) {
        event.preventDefault();
        root.focus({ preventScroll: true });
        root.setPointerCapture(event.pointerId);
        resizing = track;
        pressed = undefined;
        schedule();
        return;
      }
      const found = hit(event);
      if (!found) return;
      root.focus({ preventScroll: true });
      root.setPointerCapture(event.pointerId);
      drag = true;
      header = found.x < 0 ? (found.y < 0 ? "all" : "row") : found.y < 0 ? "column" : undefined;
      pressed = header || event.shiftKey ? undefined : found.cell;
      if (found.x < 0 && found.y < 0)
        select({ anchor: { row: lastCell.row, col: lastCell.col }, focus: { row: 0, col: 0 } });
      else if (found.x < 0)
        select({
          anchor: { row: found.cell.row, col: lastCell.col },
          focus: { row: found.cell.row, col: 0 },
        });
      else if (found.y < 0)
        select({
          anchor: { row: lastCell.row, col: found.cell.col },
          focus: { row: 0, col: found.cell.col },
        });
      else select(event.shiftKey ? extend(selection, found.cell) : at(found.cell));
    };
    const pointerMove = (event: PointerEvent) => {
      if (resizing) {
        if (event.pointerId !== resizing.pointerId) return;
        const point = resizing.axis === "column" ? event.clientX : event.clientY;
        resizing.delta = Math.round(point - resizing.start);
        schedule();
        return;
      }
      const hovered = resizeHit(event);
      root.style.cursor = hovered ? (hovered.axis === "column" ? "col-resize" : "row-resize") : "";
      if (!drag) return;
      const found = hit(event);
      if (found && header !== "all")
        select(
          (header ? extendTo : extend)(selection, {
            row: header === "column" ? 0 : found.cell.row,
            col: header === "row" ? 0 : found.cell.col,
          }),
        );
    };
    const pointerUp = (event: PointerEvent) => {
      if (resizing) {
        if (event.pointerId !== resizing.pointerId) return;
        const track = resizing;
        resizing = undefined;
        root.style.cursor = "";
        root.releasePointerCapture(event.pointerId);
        schedule();
        if (track.delta === 0) return;
        resizingPending = true;
        setNotice("resizing");
        void engine
          .call(
            "resize",
            { sheet, axis: track.axis, index: track.index, delta: track.delta },
            { signal: controller.signal },
          )
          .then((nextLayout) => {
            if (controller.signal.aborted) return;
            info = nextLayout.info;
            chartWidth = nextLayout.chartWidth;
            chartHeight = nextLayout.chartHeight;
            painted?.frame.bitmap.close();
            painted = undefined;
            grid = undefined;
            sent += 1;
            received = sent;
            requested = "";
            end = undefined;
            schedule();
          })
          .catch(() => {
            if (!controller.signal.aborted) setNotice("resizeFailed");
          })
          .finally(() => {
            resizingPending = false;
          });
        return;
      }
      drag = false;
      const start = pressed;
      pressed = undefined;
      const found = hit(event);
      if (!found || !start || found.cell.row !== start.row || found.cell.col !== start.col) return;
      if (!insideCells(found)) return;
      const merge = layout.merges.find((item) => contains(item, found.cell));
      const cell = merge ? { row: merge.top, col: merge.left } : found.cell;
      const list = painted?.frame;
      if (!list) return;
      const link = hyperlinkAtCell(
        { width: 0, height: 0, commands: [], hyperlinks: [...list.hyperlinks] },
        cell.row,
        cell.col,
      );
      if (!link) return;
      const url = safeExternalHyperlink(link);
      const safe = url && externalUrl(url);
      if (safe) {
        // The opener can reject, and a link that cannot open leaves the grid as it was.
        void Promise.resolve(openUrl(safe)).catch(() => undefined);
        return;
      }
      const internal =
        link.location && parseHyperlinkLocation(link.location, info.sheetNames[sheet] ?? "");
      if (!internal) return;
      if (internal.sheetName.toLowerCase() !== (info.sheetNames[sheet] ?? "").toLowerCase())
        onNavigate(internal.sheetName, { row: internal.row, col: internal.col });
      else {
        select(at({ row: internal.row, col: internal.col }));
        reveal();
      }
    };
    const copy = () => {
      const used = layout.used;
      const selected = range();
      const clipped = {
        ...selected,
        bottom: Math.min(selected.bottom, Math.max(selected.top, used?.bottom ?? 0)),
        right: Math.min(selected.right, Math.max(selected.left, used?.right ?? 0)),
      };
      if ((clipped.bottom - clipped.top + 1) * (clipped.right - clipped.left + 1) > 200_000) {
        setNotice("copyTooMany");
        return;
      }
      void engine
        .call("copy", { sheet, range: clipped }, { signal: controller.signal })
        .then((text) => {
          if (text === undefined) throw new Error("No cells");
          return copyToClipboard(text);
        })
        .catch(() => {
          if (!controller.signal.aborted) setNotice("copyFailed");
        });
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape" && (resizing || event.repeat)) {
        event.preventDefault();
        event.stopPropagation();
        if (!resizing) return;
        root.releasePointerCapture(resizing.pointerId);
        resizing = undefined;
        root.style.cursor = "";
        schedule();
        return;
      }
      if (event.key === "Tab" || event.altKey || event.isComposing) return;
      const command = event.ctrlKey || event.metaKey;
      if (command && !event.shiftKey && event.key.toLowerCase() === "c") {
        event.preventDefault();
        copy();
        return;
      }
      const action = selectionKeyReducer(selection, event, {
        rows: Math.max((layout.used?.bottom ?? 0) + 1, selection.focus.row + 1),
        cols: Math.max((layout.used?.right ?? 0) + 1, selection.focus.col + 1),
        rowsPerPage: Math.max(1, Math.floor((root.clientHeight - headerHeight) / 20)),
      });
      if (action.type !== "move") return;
      event.preventDefault();
      select(
        skipHidden(
          selection.focus,
          settleMerges(selection, action.selection, layout.merges, layout.hidden, !command),
          layout.hidden,
          layout.merges,
        ),
      );
      reveal();
    };
    const cancel = (event: PointerEvent) => {
      if (resizing && event.pointerId !== resizing.pointerId) return;
      drag = false;
      pressed = undefined;
      resizing = undefined;
      root.style.cursor = "";
      schedule();
    };
    const leave = () => {
      if (!drag && !resizing) root.style.cursor = "";
    };
    root.addEventListener("scroll", schedule);
    root.addEventListener("keydown", key);
    root.addEventListener("pointerdown", pointerDown);
    root.addEventListener("pointermove", pointerMove);
    root.addEventListener("pointerup", pointerUp);
    root.addEventListener("pointercancel", cancel);
    root.addEventListener("lostpointercapture", cancel);
    root.addEventListener("pointerleave", leave);
    const observer = new ResizeObserver(schedule);
    observer.observe(root);
    window.addEventListener("resize", schedule);
    resizeArea();
    root.scrollTo({ left, top });
    if (initialCell) {
      selection = at(initialCell);
      reveal();
      // A link to another sheet was followed from the grid that just unmounted, which drops focus to
      // the body. A switch from the tab strip keeps focus on its tab and is left alone.
      if (document.activeElement === null || document.activeElement === document.body)
        root.focus({ preventScroll: true });
    }
    read();
    schedule();
    return () => {
      controller.abort();
      readController?.abort();
      revealController?.abort();
      cancelAnimationFrame(raf);
      observer.disconnect();
      window.removeEventListener("resize", schedule);
      painted?.frame.bitmap.close();
      root.removeEventListener("scroll", schedule);
      root.removeEventListener("keydown", key);
      root.removeEventListener("pointerdown", pointerDown);
      root.removeEventListener("pointermove", pointerMove);
      root.removeEventListener("pointerup", pointerUp);
      root.removeEventListener("pointercancel", cancel);
      root.removeEventListener("lostpointercapture", cancel);
      root.removeEventListener("pointerleave", leave);
    };
  }, [
    engine,
    layout,
    initialCell,
    initialSelection,
    selectedRef,
    scroller,
    onNavigate,
    openUrl,
    onEngineStopped,
  ]);
  return (
    <div style={gridFrameStyle}>
      <div
        ref={scroller}
        dir="ltr"
        tabIndex={0}
        aria-keyshortcuts="Space Shift+Space"
        role="grid"
        aria-label={layout.info.sheetNames[layout.info.activeSheet]}
        data-sheet={layout.info.activeSheet}
        data-spreadsheet-grid
        aria-readonly="true"
        aria-multiselectable="true"
        aria-rowcount={lastCell.row + 1}
        aria-colcount={lastCell.col + 1}
        aria-activedescendant={
          activeShown ? `${cellIdPrefix}-office-cell-${active.row}-${active.col}` : undefined
        }
        style={gridStyle}
      >
        <div ref={spacer} aria-hidden="true" style={spacerStyle} />
        <div aria-hidden="true" style={stickyStyle}>
          <canvas ref={canvas} style={canvasStyle} />
          <div ref={columnHeaderBand} style={columnBandStyle} />
          <div ref={rowHeaderBand} style={rowBandStyle} />
        </div>
        <div style={readerStyle}>
          {[...new Set(reader.map((cell) => cell.row))].map((row) => (
            <div key={row} role="row" aria-rowindex={row + 1}>
              {reader
                .filter((cell) => cell.row === row)
                .map((cell) => (
                  <span
                    key={cell.col}
                    role="gridcell"
                    id={`${cellIdPrefix}-office-cell-${cell.row}-${cell.col}`}
                    aria-colindex={cell.col + 1}
                    aria-label={`${columnName(cell.col)}${cell.row + 1}`}
                  >
                    {cell.text}
                  </span>
                ))}
            </div>
          ))}
        </div>
      </div>
      {notice ? (
        <div role="status" style={noticeStyle}>
          <View style={styles.notice}>
            <Text style={styles.noticeText}>{t(GRID_NOTICES[notice])}</Text>
          </View>
        </div>
      ) : null}
    </div>
  );
}

/** `OpenXmlViewer`'s viewer for a workbook. */
export function SpreadsheetView(props: OfficeDocumentViewerProps) {
  const { view, onError } = props;
  const missing = view === undefined;
  // The prepare worker sets the view of every workbook, so a missing one is a failure, not an empty sheet.
  useEffect(() => {
    if (missing) onError(new PreviewError("previewFailed"));
  }, [missing, onError]);
  if (!view) return null;
  return (
    <Spreadsheet
      bytes={props.bytes}
      view={view}
      attempt={props.attempt}
      onDetails={props.onDetails}
      onError={onError}
    />
  );
}

// The sheet is white in every theme, so these colors stay fixed.
const rootStyle: CSSProperties = {
  display: "flex",
  flex: 1,
  minHeight: 0,
  flexDirection: "column",
};
const tabListStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 4,
  height: "100%",
  padding: "0 8px",
  overflowX: "auto",
};
const tabButtonStyle: CSSProperties = {
  flexShrink: 0,
  padding: 0,
  border: "none",
  background: "transparent",
  cursor: "pointer",
};
const gridFrameStyle: CSSProperties = {
  position: "relative",
  display: "flex",
  flex: 1,
  minHeight: 0,
};
const gridStyle: CSSProperties = {
  position: "relative",
  flex: 1,
  minHeight: 0,
  minWidth: 0,
  overflow: "auto",
  userSelect: "none",
  background: "#ffffff",
  colorScheme: "light",
  scrollbarColor: "#d9d9d9 #ffffff",
};
const spacerStyle: CSSProperties = { position: "absolute", left: 0, top: 0, pointerEvents: "none" };
const stickyStyle: CSSProperties = { position: "sticky", left: 0, top: 0, width: 0, height: 0 };
const canvasStyle: CSSProperties = { position: "absolute", left: 0, top: 0, display: "block" };
const columnBandStyle: CSSProperties = {
  position: "absolute",
  left: 44,
  top: 0,
  height: headerHeight,
  touchAction: "none",
};
const rowBandStyle: CSSProperties = {
  position: "absolute",
  left: 0,
  top: headerHeight,
  width: 44,
  touchAction: "none",
};
const readerStyle: CSSProperties = {
  position: "absolute",
  width: 1,
  height: 1,
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  whiteSpace: "nowrap",
};
const noticeStyle: CSSProperties = { position: "absolute", left: 12, right: 12, bottom: 12 };

const styles = StyleSheet.create((theme) => ({
  strip: {
    flexShrink: 0,
    height: 36,
    backgroundColor: theme.colors.surface0,
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  tab: {
    height: 28,
    lineHeight: 28,
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  tabSelected: { color: theme.colors.foreground, backgroundColor: theme.colors.surface2 },
  tabHovered: { color: theme.colors.foreground, backgroundColor: theme.colors.surface1 },
  notice: {
    padding: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface2,
  },
  noticeText: { color: theme.colors.foreground, fontSize: theme.fontSize.sm },
}));
