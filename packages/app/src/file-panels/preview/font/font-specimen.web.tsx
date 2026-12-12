// Ported from t3code (MIT), apps/web/src/components/files/FontViewer.tsx @ 5769aab5. See ../LICENSE.t3code
import { useEffect, useMemo, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type { Theme } from "@/styles/theme";
import { FilePanelLoading } from "../../loading";
import { PreviewFailureView } from "../preview-chrome";
import { previewFailure, type PreviewFailure } from "../preview-failure";
import { fontSpecimenDocument, type FontSpecimenProps } from "./font-document";
import { FONT_DECODE_TIMEOUT_MS, loadFontDataUrl } from "./font-load";

export const FONT_SPECIMEN_SUPPORTED = true;

interface DecodeResult {
  /** The bytes this result was made from. A result of other bytes is stale. */
  readonly bytes: Uint8Array;
  readonly dataUrl?: string;
  readonly failure?: PreviewFailure;
}

const frameStyle = { flex: 1, minHeight: 0, width: "100%", border: "none" } as const;

interface SpecimenFrameProps {
  readonly dataUrl: string;
  readonly name: string;
  readonly colorScheme: "light" | "dark";
  readonly background: string;
  readonly foreground: string;
}

function SpecimenFrameBase({
  dataUrl,
  name,
  colorScheme,
  background,
  foreground,
}: SpecimenFrameProps): ReactElement {
  const { t } = useTranslation();
  const specimen = useMemo(
    () =>
      fontSpecimenDocument({
        dataUrl,
        colorScheme,
        background,
        foreground,
        heading: t("panels.file.preview.font.heading"),
        sample: t("panels.file.preview.font.sample"),
      }),
    [dataUrl, colorScheme, background, foreground, t],
  );
  // A hidden tab (up to 3 stay mounted with display:none) can get a new srcDoc in the same render
  // that shows it, and Chromium can leave a reused frame blank when it navigates at that moment.
  // A new specimen therefore gets a new frame.
  return (
    <View style={styles.container}>
      <iframe
        key={specimen}
        title={name}
        srcDoc={specimen}
        sandbox=""
        data-testid="font-file-preview"
        style={frameStyle}
      />
    </View>
  );
}

// The theme reaches the frame as props, so only this wrapper re-renders on a theme change.
const SpecimenFrame = withUnistyles(SpecimenFrameBase);
const themeMapping = (theme: Theme) => ({
  colorScheme: theme.colorScheme,
  background: theme.colors.surface0,
  foreground: theme.colors.foreground,
});

/** Checks the font in the browser, then shows it in a sandboxed frame with no script. */
export function FontSpecimen({ bytes, name, download, onRetry }: FontSpecimenProps): ReactElement {
  const [result, setResult] = useState<DecodeResult | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      setResult({ bytes, failure: { code: "timeout", message: "timeout" } });
      controller.abort();
    }, FONT_DECODE_TIMEOUT_MS);
    async function decode() {
      try {
        const dataUrl = await loadFontDataUrl(bytes, controller.signal);
        if (!controller.signal.aborted) setResult({ bytes, dataUrl });
      } catch (cause) {
        if (!controller.signal.aborted) {
          setResult({ bytes, failure: previewFailure(cause, "fontDamaged") });
        }
      } finally {
        clearTimeout(timeout);
      }
    }
    void decode();
    return () => {
      controller.abort();
      clearTimeout(timeout);
    };
  }, [bytes]);

  if (result === null || result.bytes !== bytes) return <FilePanelLoading />;
  if (result.failure) {
    // Try again only for a timeout, which can pass on a less busy browser. A damaged font gives
    // the same result for the same bytes.
    return (
      <PreviewFailureView
        failure={result.failure}
        onRetry={result.failure.code === "timeout" ? onRetry : undefined}
        testID="font-file-preview-failure"
      >
        {download}
      </PreviewFailureView>
    );
  }
  if (result.dataUrl === undefined) return <FilePanelLoading />;
  return <SpecimenFrame dataUrl={result.dataUrl} name={name} uniProps={themeMapping} />;
}

const styles = StyleSheet.create({
  container: { flex: 1, minHeight: 0 },
});
