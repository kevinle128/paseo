// Ported from t3code (MIT), apps/web/src/components/files/office/Presentation.tsx @ 5769aab5. See ../LICENSE.t3code
/* oxlint-disable react-perf/jsx-no-new-function-as-prop, react-perf/jsx-no-new-object-as-prop -- slide rows keep the shape of their source: overlays and footers are render functions over the open deck */
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { Text, View, type TextStyle } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { previewEngineUrl } from "@/file-preview/engines/engine-url";
import { ensurePreviewEngines } from "@/file-preview/engines/preview-engines";
import { useStableEvent } from "@/hooks/use-stable-event";
import { FilePanelLoading } from "../../loading";
import { PreviewError } from "../preview-failure";
import { selectRenderedContentOnSelectAll } from "../select-all.web";
import { startWorker } from "../start-worker.web";
import { createWorkerClient } from "../worker-rpc";
import { OfficePages, type PaintPage } from "./office-pages.web";
import type { OfficeDocumentViewerProps } from "./open-xml-viewer.web";
import type { SlideMethods, SlideSummary } from "./slide-protocol";
import { rasterize } from "./vector-pictures";

/** The most slides a preview lays out; a longer deck is stopped with a message. */
const MAX_SLIDES = 500;

interface Opened {
  slides: readonly SlideSummary[];
  paint: PaintPage;
}

const viewStyle: CSSProperties = {
  display: "flex",
  flex: 1,
  minHeight: 0,
  flexDirection: "column",
  outline: "none",
};
const veilStyle: CSSProperties = {
  position: "absolute",
  inset: 0,
  pointerEvents: "none",
  background: "rgba(255, 255, 255, 0.5)",
};
const failedStyle: CSSProperties = {
  position: "absolute",
  inset: 0,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  padding: 16,
  margin: 0,
  fontSize: 12,
  background: "rgba(255, 255, 255, 0.85)",
  color: "#111",
};
// SAFETY: React Native Web passes these CSS members to the DOM; the native `TextStyle` type does not list them.
const notesStyle = { whiteSpace: "pre-wrap", overflowWrap: "anywhere" } as unknown as TextStyle;

/** PowerPoint: the deck's slides, laid out and painted by the engine in a worker. */
export function PresentationView(props: OfficeDocumentViewerProps) {
  const { onError, bytes: source, onDetails, attempt } = props;
  const { t } = useTranslation();
  // Read through stable events: a language change must not close the engine that the painted slides still use.
  const countLabel = useStableEvent((count: number) =>
    t("panels.file.office.slideCount", { count }),
  );
  const tooManySlides = useStableEvent(() => t("panels.file.office.tooManySlides"));
  const cannotDraw = useStableEvent(() => t("panels.file.office.cannotDrawSlides"));
  const [opened, setOpened] = useState<Opened>();
  const [page, setPage] = useState(0);
  const [failed, setFailed] = useState<Record<number, boolean>>({});
  const scroll = useRef<((index: number, y?: number) => void) | null>(null);
  // Own the slide worker and cancel its open and paint requests when the deck changes or unmounts.
  useEffect(() => {
    const controller = new AbortController();
    let engine: ReturnType<typeof createWorkerClient<SlideMethods>> | undefined;
    const fail = (cause: unknown) => {
      if (!controller.signal.aborted) onError(cause);
    };
    const open = async () => {
      // A cleanup that runs while the engines load stops a worker that would start late.
      const engines = await ensurePreviewEngines();
      if (controller.signal.aborted) return;
      const worker = startWorker(previewEngineUrl(engines.urls.presentationWorker, attempt));
      const client = createWorkerClient<SlideMethods>(worker);
      engine = client;
      worker.addEventListener("error", () => fail(new PreviewError("engineStopped")));
      worker.addEventListener("messageerror", () => fail(new PreviewError("engineUnreadable")));
      const paint = async (
        index: number,
        canvas: HTMLCanvasElement,
        scale: number,
        signal: AbortSignal,
        again = false,
      ): Promise<void> => {
        const result = await client.call(
          "paint",
          { index, density: (window.devicePixelRatio || 1) * scale },
          { key: `slide:${index}`, signal },
        );
        if (signal.aborted || result.kind === "cancelled") {
          if (result.kind === "painted") result.bitmap.close();
          return;
        }
        setFailed((previous) => ({ ...previous, [index]: result.kind === "failed" }));
        if (result.kind === "failed") return;
        const context = canvas.getContext("bitmaprenderer");
        if (!context) {
          result.bitmap.close();
          throw new Error(cannotDraw());
        }
        canvas.width = result.bitmap.width;
        canvas.height = result.bitmap.height;
        context.transferFromImageBitmap(result.bitmap);
        if (again || !result.vectors.length) return;
        const bitmaps = await Promise.all(result.vectors.map(rasterize));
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
      // The worker takes a copy: the shell's bytes stay usable for a retry.
      const bytes = source.slice(0);
      const wasmUrl = previewEngineUrl(new URL(engines.urls.pptxWasm, location.href).href, attempt);
      const slides = await client.call(
        "open",
        { bytes, wasmUrl },
        { transfer: [bytes], signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      if (slides.length === 0 || slides.length > MAX_SLIDES) throw new Error(tooManySlides());
      setOpened({ slides, paint });
      onDetails(countLabel(slides.length));
    };
    open().catch(fail);
    return () => {
      controller.abort();
      engine?.close();
    };
  }, [source, onDetails, onError, attempt, countLabel, tooManySlides, cannotDraw]);
  if (!opened) return <FilePanelLoading />;
  const count = opened.slides.length;
  const select = (index: number) => {
    setPage(index);
    scroll.current?.(index);
  };
  return (
    <div tabIndex={-1} style={viewStyle} onKeyDown={selectRenderedContentOnSelectAll}>
      <View style={styles.slideBar}>
        <Button
          variant="ghost"
          size="sm"
          leftIcon={ChevronLeft}
          accessibilityLabel={t("panels.file.office.previousSlide")}
          disabled={page === 0}
          onPress={() => select(page - 1)}
          testID="presentation-previous"
        />
        <Text
          style={styles.position}
          accessibilityLiveRegion="polite"
          testID="presentation-position"
        >
          {t("panels.file.office.slidePosition", { page: page + 1, count })}
        </Text>
        <Button
          variant="ghost"
          size="sm"
          leftIcon={ChevronRight}
          accessibilityLabel={t("panels.file.office.nextSlide")}
          disabled={page + 1 === count}
          onPress={() => select(page + 1)}
          testID="presentation-next"
        />
      </View>
      <OfficePages
        pages={opened.slides}
        paint={opened.paint}
        kind="slide"
        scrollRef={scroll}
        onPageChange={setPage}
        onError={onError}
        overlay={(index) => (
          <>
            {opened.slides[index]?.hidden ? <div style={veilStyle} data-hidden-slide-veil /> : null}
            {failed[index] ? (
              <p role="status" style={failedStyle}>
                {t("panels.file.office.slideNotDrawn")}
              </p>
            ) : null}
          </>
        )}
        footer={(index) => {
          const slide = opened.slides[index];
          if (!slide?.notes && !slide?.hidden) return null;
          return (
            <View style={styles.footer}>
              {slide.hidden ? (
                <Text style={styles.footerText}>{t("panels.file.office.hiddenSlide")}</Text>
              ) : null}
              {slide.notes ? (
                <Text
                  style={[styles.footerText, notesStyle]}
                  role="note"
                  aria-label={t("panels.file.office.speakerNotes")}
                  selectable
                >
                  {slide.notes}
                </Text>
              ) : null}
            </View>
          );
        }}
      />
    </div>
  );
}

const styles = StyleSheet.create((theme) => ({
  slideBar: {
    flexDirection: "row",
    alignItems: "center",
    height: 40,
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  position: {
    flex: 1,
    textAlign: "center",
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  footer: { gap: theme.spacing[1] },
  footerText: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
}));
