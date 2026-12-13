// Ported from t3code (MIT), apps/web/src/components/files/EpubViewer.tsx @ 5769aab5. See ../LICENSE.t3code
/* oxlint-disable complexity, react-perf/jsx-no-new-function-as-prop, react-perf/jsx-no-new-object-as-prop -- the reader keeps the shape of its source: the toolbars, picker and overlays read one set of state, and press handlers close over the current location */
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import Minus from "lucide-react-native/icons/minus";
import Plus from "lucide-react-native/icons/plus";
import RotateCcw from "lucide-react-native/icons/rotate-ccw";
import { useCallback, useRef, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { SelectField, type SelectFieldOption } from "@/components/ui/select-field";
import { mutedIconColorMapping } from "@/components/ui/icon-color";
import { paneContentToolbarIconSize, ToolbarButton } from "@/components/ui/pane-content-toolbar";
import { isWeb } from "@/constants/platform";
import { useIsCompactFormFactor } from "@/constants/layout";
import { formatFileSize } from "@/utils/format-file-size";
import { FilePanelLoading } from "../../loading";
import { PreviewDownloadButton } from "../download-button";
import {
  PreviewFailureView,
  PreviewPasswordPrompt,
  usePreviewFailureText,
} from "../preview-chrome";
import type { PreviewFailure } from "../preview-failure";
import { EpubDocument } from "./epub-document";
import type { EpubDocumentEvent, EpubDocumentHandle } from "./epub-document-types";
import type { EpubBook, EpubLocation } from "./epub-protocol";

const ChevronLeftIcon = withUnistyles(ChevronLeft, mutedIconColorMapping);
const ChevronRightIcon = withUnistyles(ChevronRight, mutedIconColorMapping);
const MinusIcon = withUnistyles(Minus, mutedIconColorMapping);
const PlusIcon = withUnistyles(Plus, mutedIconColorMapping);
const ResetIcon = withUnistyles(RotateCcw, mutedIconColorMapping);

interface EpubPageState {
  readonly index: number;
  readonly title: string | undefined;
  readonly failure: PreviewFailure | undefined;
}

export interface EpubReaderProps {
  readonly bytes: Uint8Array;
  readonly name: string;
  readonly attempt: number;
  readonly onRetry: () => void;
  readonly download: () => void;
}

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 2;
const ZOOM_STEP = 0.25;

/** The reader: toolbar, chapter picker, zoom, and the document that shows the chapter. */
export function EpubReader(props: EpubReaderProps): ReactElement {
  const { t } = useTranslation();
  const failureText = usePreviewFailureText();
  const isCompact = useIsCompactFormFactor();
  const glyphSize = paneContentToolbarIconSize(isCompact);
  const [book, setBook] = useState<EpubBook | null>(null);
  const [page, setPage] = useState<EpubPageState | null>(null);
  const [location, setLocation] = useState<EpubLocation>({ index: 0 });
  const [zoom, setZoom] = useState(1);
  const [password, setPassword] = useState<{ incorrect: boolean } | null>(null);
  const [failure, setFailure] = useState<PreviewFailure | null>(null);
  const document = useRef<EpubDocumentHandle>(null);
  const reader = useRef<View>(null);

  const handle = useCallback((event: EpubDocumentEvent) => {
    switch (event.type) {
      case "book":
        setBook(event.book);
        setLocation({ index: event.book.first });
        setPassword(null);
        return;
      case "page":
        setPage({ index: event.index, title: event.title, failure: event.failure });
        return;
      case "password":
        setPassword({ incorrect: event.incorrect });
        return;
      case "failure":
        setFailure(event.failure);
        return;
      case "navigate":
        setLocation(event.location);
    }
  }, []);

  const downloadButton = <PreviewDownloadButton onPress={props.download} />;
  if (failure) {
    return (
      <PreviewFailureView failure={failure} onRetry={props.onRetry}>
        {downloadButton}
      </PreviewFailureView>
    );
  }

  const { index, anchor } = location;
  const chapterLabel = (i: number) =>
    book?.chapters[i]?.title ??
    (i === index && page?.index === index ? page.title : undefined) ??
    t("panels.file.epub.chapterNumber", { number: String(i + 1) });
  const options: (EpubLocation & { title: string })[] = book
    ? (() => {
        const named = new Set(book.contents.map((item) => item.index));
        return [
          ...book.contents,
          ...book.chapters.flatMap((_, i) =>
            named.has(i) ? [] : [{ index: i, title: chapterLabel(i) }],
          ),
        ].sort((a, b) => a.index - b.index);
      })()
    : [];
  const exact = options.findIndex((option) => option.index === index && option.anchor === anchor);
  const selected = exact < 0 ? options.findIndex((option) => option.index === index) : exact;
  const title = options[selected]?.title;
  const previous = book
    ? book.chapters.findLastIndex((chapter, i) => i < index && chapter.linear)
    : -1;
  const next = book ? book.chapters.findIndex((chapter, i) => i > index && chapter.linear) : -1;

  // A button that disables itself when pressed would drop keyboard focus out of the reader.
  const keepFocusIf = (disables: boolean) => {
    if (!isWeb || !disables) return;
    (reader.current as unknown as HTMLElement | null)?.focus({ preventScroll: true });
  };
  const stepChapter = (target: number) => {
    if (!book) return;
    const forward = target > index;
    keepFocusIf(
      !book.chapters.some((chapter, i) => chapter.linear && (forward ? i > target : i < target)),
    );
    setLocation({ index: target });
  };
  const changeZoom = (value: number, limit: number) => {
    keepFocusIf(value === limit);
    setZoom(value);
  };
  const selectOptions: SelectFieldOption<number>[] = options.map((option, i) => ({
    id: `${option.index}:${option.anchor ?? ""}`,
    value: i,
    label: option.title,
    testID: `epub-chapter-option-${i}`,
  }));
  const pageFailure = page && page.index === index ? page.failure : undefined;
  const pageReady = page !== null && page.index === index && !page.failure;
  const rtl = book?.rtl ?? false;
  const PreviousIcon = rtl ? ChevronRightIcon : ChevronLeftIcon;
  const NextIcon = rtl ? ChevronLeftIcon : ChevronRightIcon;

  return (
    <View style={styles.root}>
      {book && (book.chapters.length > 1 || book.contents.length > 1) ? (
        <View style={[styles.toolbar, rtl ? styles.rtl : null]}>
          <ToolbarButton
            label={t("panels.file.epub.previousChapter")}
            compact={isCompact}
            disabled={previous < 0}
            onPress={() => stepChapter(previous)}
          >
            <PreviousIcon size={glyphSize} />
          </ToolbarButton>
          <View style={styles.picker}>
            <SelectField
              label={t("panels.file.epub.chapter")}
              placeholder={t("panels.file.epub.chapter")}
              value={selected < 0 ? null : selected}
              selectedDisplay={{ label: title ?? chapterLabel(index) }}
              options={selectOptions}
              onChange={(value) => {
                const option = options[value];
                if (option) {
                  setLocation(
                    option.anchor
                      ? { index: option.index, anchor: option.anchor }
                      : { index: option.index },
                  );
                }
              }}
              emptyText={t("panels.file.epub.noChapters")}
              field={false}
              size="sm"
              triggerTestID="epub-chapter-picker"
            />
          </View>
          <ToolbarButton
            label={t("panels.file.epub.nextChapter")}
            compact={isCompact}
            disabled={next < 0}
            onPress={() => stepChapter(next)}
          >
            <NextIcon size={glyphSize} />
          </ToolbarButton>
        </View>
      ) : null}
      {book ? (
        <View style={styles.toolbar}>
          <Text style={styles.status} accessibilityRole="text" accessibilityLiveRegion="polite">
            {t("panels.file.epub.chapterOf", {
              page: String(index + 1),
              total: String(book.chapters.length),
            })}
            {props.bytes.byteLength ? ` · ${formatFileSize(props.bytes.byteLength)}` : ""}
          </Text>
          <ToolbarButton
            label={t("panels.file.epub.decreaseSize")}
            compact={isCompact}
            disabled={zoom <= MIN_ZOOM}
            onPress={() => changeZoom(zoom - ZOOM_STEP, MIN_ZOOM)}
          >
            <MinusIcon size={glyphSize} />
          </ToolbarButton>
          <Text style={styles.percent}>{Math.round(zoom * 100)}%</Text>
          <ToolbarButton
            label={t("panels.file.epub.increaseSize")}
            compact={isCompact}
            disabled={zoom >= MAX_ZOOM}
            onPress={() => changeZoom(zoom + ZOOM_STEP, MAX_ZOOM)}
          >
            <PlusIcon size={glyphSize} />
          </ToolbarButton>
          <ToolbarButton
            label={t("panels.file.epub.resetSize")}
            compact={isCompact}
            disabled={zoom === 1}
            onPress={() => changeZoom(1, 1)}
          >
            <ResetIcon size={glyphSize} />
          </ToolbarButton>
        </View>
      ) : null}
      <View
        ref={reader}
        style={styles.body}
        {...(isWeb ? { tabIndex: -1, role: "region", "aria-label": props.name } : {})}
      >
        <EpubDocument
          ref={document}
          bytes={props.bytes}
          attempt={props.attempt}
          location={location}
          zoom={zoom}
          frameTitle={`${props.name}: ${chapterLabel(index)}`}
          onEvent={handle}
        />
        {password ? (
          <View style={styles.overlay}>
            <PreviewPasswordPrompt
              incorrect={password.incorrect}
              onSubmit={(value) => {
                setPassword(null);
                document.current?.unlock(value);
              }}
            />
          </View>
        ) : null}
        {!password && !pageFailure && !pageReady ? (
          <View style={styles.overlay} pointerEvents="none">
            <FilePanelLoading />
          </View>
        ) : null}
        {pageFailure ? (
          <View style={styles.overlay} accessibilityRole="alert">
            <View style={styles.center}>
              <Text style={styles.noPreview}>{t("panels.file.epub.noPreview")}</Text>
              <Text style={styles.failure}>{failureText(pageFailure)}</Text>
              {downloadButton}
            </View>
          </View>
        ) : null}
      </View>
    </View>
  );
}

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
  rtl: { flexDirection: "row-reverse" },
  picker: { flex: 1, minWidth: 0 },
  status: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontVariant: ["tabular-nums"],
  },
  percent: {
    minWidth: 40,
    textAlign: "center",
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontVariant: ["tabular-nums"],
  },
  body: { flex: 1, minHeight: 0, minWidth: 0 },
  overlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: theme.colors.surface0,
  },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: theme.spacing[2],
    padding: theme.spacing[4],
  },
  noPreview: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: "500",
    textAlign: "center",
  },
  failure: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    textAlign: "center",
    maxWidth: 360,
  },
}));
