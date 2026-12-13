// Ported from t3code (MIT), apps/mobile/src/features/files/EpubFilePreview.tsx @ 5769aab5. See ../LICENSE.t3code
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ReactElement,
} from "react";
import { AppState } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { bytesToBase64 } from "@/file-panels/file/daemon-session";
import { openExternalUrl } from "@/utils/open-external-url";
import { engineFailure } from "../engine-failure";
import { PreviewError } from "../preview-failure";
import type { EpubDocumentProps } from "./epub-document-types";
import {
  allowEpubRuntimeNavigation,
  createEpubHostSession,
  type EpubHostSession,
} from "./host-session";
import { epubRuntimeHtml } from "./runtime/html.gen";
import {
  EPUB_RUNTIME_BASE_URL,
  parseEpubRuntimeEvent,
  type EpubRuntimeCommand,
} from "./runtime/messages";
import { EpubPaletteSource, useEpubLabels } from "./epub-surface";
import type { EpubSurfacePalette } from "./surface/surface-types";

const SOURCE = { html: epubRuntimeHtml, baseUrl: EPUB_RUNTIME_BASE_URL };
const ORIGIN_WHITELIST = ["*"];

/** Runs the reader inside a WebView: the file goes over in chunks and the page answers by event. */
export function EpubDocument(props: EpubDocumentProps): ReactElement {
  const { bytes, location, zoom, frameTitle } = props;
  const labels = useEpubLabels();
  // The WebView mounts once the theme has reported its colours, so `init` never holds a guess.
  const [palette, setPalette] = useState<EpubSurfacePalette | null>(null);
  const surfacePalette = useRef(palette);
  surfacePalette.current = palette;
  const paletteReady = palette !== null;
  const webView = useRef<WebView | null>(null);
  const session = useRef<EpubHostSession | null>(null);
  const onEvent = useRef(props.onEvent);
  onEvent.current = props.onEvent;
  // `init` reads the current labels and palette when the runtime is ready; a later change is sent by `update`.
  const surfaceLabels = useRef(labels);
  surfaceLabels.current = labels;
  const bookOpen = useRef(false);

  const send = useCallback((command: EpubRuntimeCommand) => {
    webView.current?.injectJavaScript(
      `window.__PASEO_EPUB_RUNTIME_RECEIVE__ && window.__PASEO_EPUB_RUNTIME_RECEIVE__(${JSON.stringify(command)}); true;`,
    );
  }, []);

  useImperativeHandle(
    props.ref,
    () => ({ unlock: (password) => session.current?.unlock(password) }),
    [],
  );

  // One session per byte array: a new file version or Try again starts a new session.
  useEffect(() => {
    const initial = surfacePalette.current;
    if (!paletteReady || !initial) return;
    bookOpen.current = false;
    const created = createEpubHostSession({
      bytes,
      encodeChunk: bytesToBase64,
      init: () => ({
        type: "init",
        labels: surfaceLabels.current,
        palette: surfacePalette.current ?? initial,
      }),
      send,
      emit: (event) => {
        if (event.type === "book") bookOpen.current = true;
        onEvent.current(event);
      },
      openExternal: (url) => void openExternalUrl(url),
    });
    session.current = created;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") created.resume();
      else created.pause();
    });
    // A session created while the app is already in the background starts paused.
    if (AppState.currentState === "background" || AppState.currentState === "inactive") {
      created.pause();
    }
    return () => {
      subscription.remove();
      created.dispose();
      session.current = null;
    };
  }, [bytes, send, paletteReady]);

  // A theme or language switch while a book is open reaches the runtime as a new `init`.
  useEffect(() => {
    if (palette) session.current?.update(labels, palette);
  }, [labels, palette]);

  // Show the chapter once the book is open, and again for a zoom, anchor or title change.
  const { index, anchor } = location;
  const bookReady = bookOpen.current;
  useEffect(() => {
    if (!bookOpen.current) return;
    session.current?.show(anchor ? { index, anchor } : { index }, zoom, frameTitle);
  }, [index, anchor, zoom, frameTitle, bookReady]);

  const handleMessage = useCallback((event: WebViewMessageEvent) => {
    let value: unknown;
    try {
      value = JSON.parse(event.nativeEvent.data);
    } catch {
      return;
    }
    const parsed = parseEpubRuntimeEvent(value);
    if (parsed) session.current?.receive(parsed);
  }, []);

  const crash = useCallback(() => {
    onEvent.current({ type: "failure", failure: engineFailure(new PreviewError("engineStopped")) });
  }, []);

  const handleShouldStartLoad = useCallback(
    (request: { url: string }) => allowEpubRuntimeNavigation(request.url),
    [],
  );

  return (
    <>
      <EpubPaletteSource onPalette={setPalette} />
      {paletteReady ? (
        <WebView
          ref={webView}
          source={SOURCE}
          originWhitelist={ORIGIN_WHITELIST}
          onMessage={handleMessage}
          onShouldStartLoadWithRequest={handleShouldStartLoad}
          onContentProcessDidTerminate={crash}
          onRenderProcessGone={crash}
          setSupportMultipleWindows={false}
          javaScriptCanOpenWindowsAutomatically={false}
          domStorageEnabled={false}
          thirdPartyCookiesEnabled={false}
          cacheEnabled={false}
          incognito
          bounces={false}
          allowsLinkPreview={false}
          allowsInlineMediaPlayback
          dataDetectorTypes="none"
          javaScriptEnabled
          accessibilityLabel={frameTitle}
          style={styles.webView}
        />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create(() => ({
  webView: { flex: 1, backgroundColor: "transparent" },
}));
