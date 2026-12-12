// Ported from t3code (MIT), apps/web/src/components/files/DocumentPages.tsx (output and page modes) @ 5769aab5. See ../LICENSE.t3code

// A document's HTML in a frame that runs nothing. The frame has no `allow-scripts`, and its CSP
// allows only inline style and `data:` images. Output mode (a saved notebook output) adds
// `allow-same-origin` so the window can read the body height; page mode uses `sandbox=""`, so the
// page has an opaque origin and nothing in it runs, and measures nothing.
import Minus from "lucide-react-native/icons/minus";
import Plus from "lucide-react-native/icons/plus";
import RotateCcw from "lucide-react-native/icons/rotate-ccw";
import { useCallback, useEffect, useMemo, useRef, useState, type SyntheticEvent } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import type { Theme } from "@/styles/theme";
import { sanitizeDocumentHtml } from "./sanitize-document-html";

export interface FrameColors {
  colorScheme: "light" | "dark";
  background: string;
  foreground: string;
  card: string;
  border: string;
}

// The frame cannot inherit the app's palette across its sandbox boundary, so it receives the
// current one as colours. A theme change re-renders the frame's `srcDoc`.
const frameColors = (theme: Theme) => ({
  colors: {
    colorScheme: theme.colorScheme,
    background: theme.colors.surface0,
    foreground: theme.colors.foreground,
    card: theme.colors.surface1,
    border: theme.colors.border,
  },
});

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 2;
const ZOOM_STEP = 0.25;

function documentSrcDoc(input: {
  html: string;
  colors: FrameColors;
  mode: "output" | "page";
  zoom: number;
}): string {
  const { html, colors, zoom } = input;
  const output = input.mode === "output";
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><style>:root{color-scheme:${colors.colorScheme}}html{background:${colors.background};color:${colors.foreground};font:${15 * zoom}px/1.65 system-ui,sans-serif}body{box-sizing:border-box;margin:${output ? "0" : "20px auto"};padding:${output ? "16px" : "32px"};width:${output ? "100%" : "calc(100% - 40px)"};max-width:${860 * zoom}px;min-height:${output ? "0" : "calc(100vh - 40px)"};display:flow-root;background:${colors.card};overflow-wrap:anywhere}h1,h2,h3{line-height:1.25}img{max-width:100%;height:auto}table{border-collapse:collapse;min-width:100%;max-width:100%}td,th{border:1px solid ${colors.border};padding:6px 12px;text-align:left}th{background:${colors.background}}tr:nth-child(even){background:${colors.background}}pre,span[data-odf-whitespace],p[data-rtf-whitespace]{white-space:pre-wrap}[data-odf-normal-weight]{font-weight:400}[data-odf-normal-style]{font-style:normal}ul[data-odf-unmarked]>li{list-style:none}*{scrollbar-width:thin}${output ? "" : "@media(max-width:420px){body{padding:20px;width:calc(100% - 24px);margin:12px auto}}"}</style></head><body>${html}</body></html>`;
}

/** One saved output of a notebook cell, as tall as its content. */
export function DocumentOutputFrame(props: {
  html: string;
  name: string;
  estimatedHeight: number;
  colors: FrameColors;
}) {
  const { html, colors } = props;
  const [outputHeight, setOutputHeight] = useState<number>();
  const stopObserving = useRef<(() => void) | null>(null);
  useEffect(() => () => stopObserving.current?.(), []);
  const srcDoc = useMemo(
    () => documentSrcDoc({ html: sanitizeDocumentHtml(html), colors, mode: "output", zoom: 1 }),
    [html, colors],
  );
  const frameStyle = useMemo(
    () => ({
      display: "block",
      width: "100%",
      border: 0,
      height: outputHeight ?? props.estimatedHeight,
    }),
    [outputHeight, props.estimatedHeight],
  );
  const handleLoad = useCallback((event: SyntheticEvent<HTMLIFrameElement>) => {
    stopObserving.current?.();
    const doc = event.currentTarget.contentDocument;
    const view = doc?.defaultView;
    if (!doc?.body || !view) return;
    const { body, documentElement: root } = doc;
    const measure = () => {
      // A classic horizontal scrollbar belongs to the frame's viewport, outside the body.
      const scrollbar = Math.max(0, view.innerHeight - root.clientHeight);
      const height = Math.ceil(body.getBoundingClientRect().height) + scrollbar;
      if (height > 0) setOutputHeight(height);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    observer.observe(root);
    stopObserving.current = () => observer.disconnect();
    measure();
  }, []);
  return (
    <iframe
      title={props.name}
      srcDoc={srcDoc}
      sandbox="allow-same-origin"
      onLoad={handleLoad}
      style={frameStyle}
    />
  );
}

export const ThemedDocumentOutputFrame = withUnistyles(DocumentOutputFrame, frameColors);

/** One page of a paged document in a frame with no scripts and an opaque origin, under a reading-size row. */
export function DocumentPageFrame(props: {
  html: string;
  name: string;
  details: string;
  colors: FrameColors;
}) {
  const { html, colors } = props;
  const { t } = useTranslation();
  const [zoom, setZoom] = useState(1);
  const safeHtml = useMemo(() => sanitizeDocumentHtml(html), [html]);
  const srcDoc = useMemo(
    () => documentSrcDoc({ html: safeHtml, colors, mode: "page", zoom }),
    [safeHtml, colors, zoom],
  );
  const handleZoomOut = useCallback(
    () => setZoom((value) => Math.max(MIN_ZOOM, value - ZOOM_STEP)),
    [],
  );
  const handleZoomIn = useCallback(
    () => setZoom((value) => Math.min(MAX_ZOOM, value + ZOOM_STEP)),
    [],
  );
  const handleZoomReset = useCallback(() => setZoom(1), []);
  return (
    <View style={styles.container}>
      <View style={styles.zoomRow}>
        <Text role="status" style={styles.details}>
          {props.details}
        </Text>
        <Button
          variant="ghost"
          size="sm"
          leftIcon={Minus}
          accessibilityLabel={t("panels.file.preview.document.zoomOut")}
          disabled={zoom <= MIN_ZOOM}
          onPress={handleZoomOut}
        />
        <Text style={styles.zoomValue}>{Math.round(zoom * 100)}%</Text>
        <Button
          variant="ghost"
          size="sm"
          leftIcon={Plus}
          accessibilityLabel={t("panels.file.preview.document.zoomIn")}
          disabled={zoom >= MAX_ZOOM}
          onPress={handleZoomIn}
        />
        <Button
          variant="ghost"
          size="sm"
          leftIcon={RotateCcw}
          accessibilityLabel={t("panels.file.preview.document.zoomReset")}
          disabled={zoom === 1}
          onPress={handleZoomReset}
        />
      </View>
      <iframe title={props.name} srcDoc={srcDoc} sandbox="" style={frameStyle} />
    </View>
  );
}

export const ThemedDocumentPageFrame = withUnistyles(DocumentPageFrame, frameColors);

const frameStyle = { flex: 1, minHeight: 0, border: 0 } as const;

const styles = StyleSheet.create((theme) => ({
  container: { flex: 1, minHeight: 0 },
  zoomRow: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 40,
    gap: theme.spacing[1],
    paddingHorizontal: theme.spacing[3],
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  details: {
    flex: 1,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  zoomValue: {
    minWidth: 40,
    textAlign: "center",
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
