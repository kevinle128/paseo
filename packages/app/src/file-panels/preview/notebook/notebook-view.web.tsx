// Ported from t3code (MIT), apps/web/src/components/files/NotebookPreview.tsx @ 5769aab5. See ../LICENSE.t3code
/* oxlint-disable react/no-array-index-key -- Notebook cells and outputs keep their saved source order. */
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement,
} from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { HighlightedCodeBlock } from "@/components/highlighted-code-block";
import { MarkdownRenderer } from "@/components/markdown/renderer";
import { Button } from "@/components/ui/button";
import type { Theme } from "@/styles/theme";
import { formatFileSize } from "@/utils/format-file-size";
import { ThemedDocumentOutputFrame } from "../document/document-pages.web";
import { createPositionMemory, PreviewPositionKey } from "../large-text/position-memory";
import { PreviewNotice } from "../preview-chrome";
import { selectRenderedContentOnSelectAll } from "../select-all.web";
import type { Notebook, NotebookCell, NotebookOutput } from "./notebook-protocol";

const CELLS_PER_PAGE = 20;
const MAX_PRELOADED_OUTPUTS = 16;
const DEFAULT_OUTPUT_HEIGHT = 80;

const savedPositions = createPositionMemory<{
  readonly visible: number;
  readonly cell: number;
  readonly offset: number;
}>();

// Each cell carries its index, so the saved position does not depend on how cells are wrapped.
const cellsOf = (root: HTMLElement) => root.querySelectorAll("[data-notebook-cell]");

interface OutputView {
  readonly mounted: ReadonlySet<string>;
  readonly heights: ReadonlyMap<string, number>;
}

const scrollStyle: CSSProperties = {
  flex: 1,
  minHeight: 0,
  overflow: "auto",
  scrollbarGutter: "stable both-edges",
};
const contentStyle: CSSProperties = { minHeight: "100%", outline: "none" };
const imageStyle: CSSProperties = {
  maxHeight: 384,
  maxWidth: "100%",
  padding: 16,
  objectFit: "contain",
};

const codeStyle = (theme: Theme) => ({
  inheritedStyles: {
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.code,
  },
  textStyle: { backgroundColor: theme.colors.surface2, padding: 12, borderRadius: 0 },
});
const ThemedCodeBlock = withUnistyles(HighlightedCodeBlock, codeStyle);

interface OutputFont {
  color: string;
  fontFamily: string;
  fontSize: number;
}

function OutputText({ font, children }: { font: OutputFont; children: string }) {
  const style = useMemo<CSSProperties>(
    () => ({
      margin: 0,
      padding: 16,
      overflowX: "auto",
      whiteSpace: "pre-wrap",
      overflowWrap: "break-word",
      ...font,
    }),
    [font],
  );
  return <pre style={style}>{children}</pre>;
}
const ThemedOutputText = withUnistyles(OutputText, (theme: Theme) => ({
  font: {
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.sm,
  },
}));

/** The cells of a parsed notebook with their saved outputs. Nothing in it runs or loads. */
export function NotebookView(props: {
  readonly notebook: Notebook;
  readonly sizeBytes: number;
}): ReactElement {
  const { notebook } = props;
  const { t } = useTranslation();
  const positionKey = useContext(PreviewPositionKey);
  const [saved] = useState(() => savedPositions.get(positionKey));
  const [visible, setVisible] = useState(saved?.visible ?? CELLS_PER_PAGE);
  const scroll = useRef<HTMLDivElement>(null);
  const savePosition = useCallback(
    (root: HTMLElement, expanded: number) => {
      const top = root.getBoundingClientRect().top;
      const cells = Array.from(cellsOf(root));
      const cell = Math.max(
        0,
        cells.findIndex((node) => node.getBoundingClientRect().bottom > top),
      );
      savedPositions.set(positionKey, {
        visible: expanded,
        cell,
        offset: top - (cells[cell]?.getBoundingClientRect().top ?? top),
      });
    },
    [positionKey],
  );
  // Return a reopened notebook to its saved cell once the cells have laid out.
  useLayoutEffect(() => {
    const root = scroll.current;
    const cell = saved && root ? cellsOf(root)[saved.cell] : undefined;
    if (!root || !saved || !cell) return;
    root.scrollTop +=
      cell.getBoundingClientRect().top - root.getBoundingClientRect().top + saved.offset;
  }, [saved]);
  const [outputView, setOutputView] = useState<OutputView>(() => ({
    mounted: new Set<string>(),
    heights: new Map<string, number>(),
  }));
  const outputCount = notebook.cells
    .slice(0, visible)
    .reduce(
      (count, cell) => count + cell.outputs.filter((output) => output.kind === "html").length,
      0,
    );
  // Observe output visibility and measure departing outputs, so frames stay bounded while the
  // scroll height is kept.
  useEffect(() => {
    const root = scroll.current;
    if (!root || !outputCount) return;
    const inView = new Set<Element>();
    const nearby = new Set<Element>();
    let active = new Set<Element>();
    const outputKey = (node: Element) => node.getAttribute("data-notebook-output")!;
    const track = (candidates: Set<Element>) => (entries: IntersectionObserverEntry[]) => {
      for (const entry of entries) {
        if (entry.isIntersecting) candidates.add(entry.target);
        else candidates.delete(entry.target);
      }
      // Mount every visible output. Only preload while the total is below the limit.
      const next = new Set(inView);
      for (const node of nearby) {
        if (next.size >= MAX_PRELOADED_OUTPUTS) break;
        next.add(node);
      }
      const departing = [...active].filter((node) => !next.has(node));
      if (active.size === next.size && departing.length === 0) return;
      const measured = departing
        .map((node) => [outputKey(node), node.clientHeight] as const)
        .filter(([, height]) => height > 0);
      active = next;
      setOutputView((old) => ({
        mounted: new Set(Array.from(next, outputKey)),
        heights: new Map([...old.heights, ...measured]),
      }));
    };
    const viewportObserver = new IntersectionObserver(track(inView), { root });
    const preloadObserver = new IntersectionObserver(track(nearby), { root, rootMargin: "160px" });
    for (const node of root.querySelectorAll("[data-notebook-output]")) {
      viewportObserver.observe(node);
      preloadObserver.observe(node);
    }
    return () => {
      viewportObserver.disconnect();
      preloadObserver.disconnect();
    };
  }, [outputCount]);
  const handleScroll = useCallback(
    (event: React.UIEvent<HTMLDivElement>) => savePosition(event.currentTarget, visible),
    [savePosition, visible],
  );
  const handleShowMore = useCallback(() => {
    if (scroll.current) savePosition(scroll.current, visible + CELLS_PER_PAGE);
    setVisible(visible + CELLS_PER_PAGE);
  }, [savePosition, visible]);
  const remaining = notebook.cells.length - visible;
  return (
    <View style={styles.container}>
      <Text role="status" testID="notebook-status" style={styles.status}>
        {`${t("panels.file.preview.notebook.status", { count: notebook.cells.length, language: notebook.language })} · ${formatFileSize(props.sizeBytes)}`}
      </Text>
      <PreviewNotice>{t("panels.file.preview.notebook.savedOnly")}</PreviewNotice>
      <div
        ref={scroll}
        data-testid="notebook-preview-viewport"
        style={scrollStyle}
        onKeyDown={selectRenderedContentOnSelectAll}
        onScroll={handleScroll}
      >
        <div tabIndex={-1} aria-keyshortcuts="Space Shift+Space" style={contentStyle}>
          <View style={styles.cells}>
            {notebook.cells.slice(0, visible).map((cell, index) => (
              <CellSection
                key={index}
                cell={cell}
                index={index}
                language={notebook.language}
                outputView={outputView}
              />
            ))}
            {notebook.cells.length === 0 ? (
              <Text style={styles.empty}>{t("panels.file.preview.notebook.empty")}</Text>
            ) : null}
            {remaining > 0 ? (
              <View style={styles.showMore}>
                <Button
                  variant="outline"
                  size="sm"
                  onPress={handleShowMore}
                  testID="notebook-show-more"
                >
                  {t("panels.file.preview.notebook.showMore", { count: remaining })}
                </Button>
              </View>
            ) : null}
          </View>
        </div>
      </div>
    </View>
  );
}

function CellSection({
  cell,
  index,
  language,
  outputView,
}: {
  cell: NotebookCell;
  index: number;
  language: string;
  outputView: OutputView;
}): ReactElement {
  const { t } = useTranslation();
  const number = index + 1;
  const dataSet = useMemo(() => ({ notebookCell: String(index) }), [index]);
  return (
    <View
      role="region"
      aria-label={t("panels.file.preview.notebook.cell", { number })}
      dataSet={dataSet}
      style={styles.cell}
    >
      <View style={styles.cellHeader}>
        <Text style={styles.cellHeaderText}>
          {`${cell.kind === "code" ? language : cell.kind} · ${number}`}
        </Text>
      </View>
      <CellSource cell={cell} language={language} />
      {cell.outputs.map((output, outputIndex) => (
        <OutputBlock
          key={outputIndex}
          output={output}
          number={number}
          outputKey={`${index}-${outputIndex}`}
          outputView={outputView}
        />
      ))}
    </View>
  );
}

function CellSource({ cell, language }: { cell: NotebookCell; language: string }) {
  if (cell.kind === "markdown") {
    return (
      <View style={styles.markdown}>
        <MarkdownRenderer text={cell.source} destinations="none" forgeShorthand={false} />
      </View>
    );
  }
  if (!cell.source.trim()) return null;
  return (
    <ScrollView style={styles.source} testID="notebook-cell-source" nestedScrollEnabled>
      <ThemedCodeBlock code={cell.source} language={cell.kind === "code" ? language : null} />
    </ScrollView>
  );
}

function OutputBlock({
  output,
  number,
  outputKey,
  outputView,
}: {
  output: NotebookOutput;
  number: number;
  outputKey: string;
  outputView: OutputView;
}): ReactElement {
  const isHtml = output.kind === "html";
  const mounted = outputView.mounted.has(outputKey);
  const estimatedHeight = outputView.heights.get(outputKey) ?? DEFAULT_OUTPUT_HEIGHT;
  const dataSet = useMemo(
    () => (isHtml ? { notebookOutput: outputKey } : undefined),
    [isHtml, outputKey],
  );
  const style = useMemo(
    () => [styles.output, isHtml && !mounted ? { minHeight: estimatedHeight } : null],
    [isHtml, mounted, estimatedHeight],
  );
  return (
    <View dataSet={dataSet} style={style}>
      <OutputContent
        output={output}
        number={number}
        mounted={mounted}
        estimatedHeight={estimatedHeight}
      />
    </View>
  );
}

function OutputContent({
  output,
  number,
  mounted,
  estimatedHeight,
}: {
  output: NotebookOutput;
  number: number;
  mounted: boolean;
  estimatedHeight: number;
}) {
  const { t } = useTranslation();
  if (output.kind === "html") {
    if (!mounted) return null;
    return (
      <ThemedDocumentOutputFrame
        html={output.text}
        name={t("panels.file.preview.notebook.cellHtmlOutput", { number })}
        estimatedHeight={estimatedHeight}
      />
    );
  }
  if (output.kind === "image") {
    return (
      <img
        src={output.text}
        alt={t("panels.file.preview.notebook.cellOutput", { number })}
        loading="lazy"
        style={imageStyle}
      />
    );
  }
  return <ThemedOutputText>{output.text}</ThemedOutputText>;
}

const styles = StyleSheet.create((theme) => ({
  container: { flex: 1, minHeight: 0 },
  status: {
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontVariant: ["tabular-nums"],
  },
  cells: {
    width: "100%",
    maxWidth: 896,
    alignSelf: "center",
    gap: theme.spacing[4],
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[6],
  },
  cell: {
    minWidth: 0,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.md,
  },
  cellHeader: {
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[1],
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
  },
  cellHeaderText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  markdown: {
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[3],
  },
  source: { maxHeight: 360 },
  output: {
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  empty: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  showMore: { alignItems: "flex-start" },
}));
